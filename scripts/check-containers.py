#!/usr/bin/env python3
"""Check the root Compose project without pulling images or starting services.

Only --refresh-vpn-clients changes anything: it recreates the VPN clients whose
Compose hash went stale when Watchtower replaced their VPN container."""
from datetime import datetime
import json
import subprocess
import sys
from pathlib import Path

PREFIX = "com.docker.compose."
WATCH = "com.centurylinklabs.watchtower.enable"
STATE = Path.home() / ".local/state/homelab-compose-check/verified.json"
JOBS = {"media-migrate", "media-session-init", "vaultwarden-init-primary"}


class CheckError(Exception):
    pass


def docker(*args, stdin=None):
    # Compose and inspect may contain secrets. Never print their raw output.
    result = subprocess.run(["docker", *args], input=stdin, capture_output=True, text=True)
    if result.returncode:
        raise CheckError(f"Docker {args[0]} {args[1]} failed")
    return result.stdout.strip()


def reference(name):
    if "@" in name or name.startswith("sha256:"):
        return name
    name = name.removeprefix("docker.io/").removeprefix("library/")
    return name if ":" in name.rsplit("/", 1)[-1] else name + ":latest"


def project_files():
    return [str(Path(f).resolve()) for f in ("compose.yml", "compose.override.yml")
            if Path(f).is_file()]


def inventory(model):
    ids = docker("compose", "ps", "-aq").splitlines()
    if not ids:
        raise CheckError("Empty Compose inventory")
    found = {}
    for c in json.loads(docker("inspect", *ids)):
        labels = c["Config"]["Labels"]
        if labels.get(PREFIX + "oneoff", "").lower() == "true":
            continue
        service = labels[PREFIX + "service"]
        if service in found or labels[PREFIX + "project"] != model["name"]:
            raise CheckError("Unexpected project or duplicate service in Compose inventory")
        if (labels.get(PREFIX + "project.working_dir") != str(Path.cwd()) or
                labels.get(PREFIX + "project.config_files") != ",".join(project_files())):
            raise CheckError(f"{service}: unexpected Compose project files")
        found[service] = c
    missing = model["services"].keys() - found.keys()
    if missing:
        raise CheckError("Missing containers: " + ", ".join(sorted(missing)))
    if found.keys() != model["services"].keys():
        raise CheckError("Unexpected containers in Compose inventory")
    return found


def plan(containers):
    result = subprocess.run(
        ["docker", "compose", "--progress", "plain", "--dry-run", "up", "-d",
         "--no-build", "--pull", "never"], capture_output=True, text=True)
    if result.returncode:
        raise CheckError("Compose dry run failed")
    seen, changes = set(), set()
    for line in (result.stdout + "\n" + result.stderr).splitlines():
        fields = line.split()
        if not fields or fields[0] != "Container":
            continue
        if len(fields) < 3:
            raise CheckError("Malformed Compose plan")
        name, action = fields[1:3]
        seen.add(name)
        if action in {"Create", "Creating", "Created", "Recreate", "Recreating", "Recreated"}:
            changes.add(name)
        elif action not in {"Running", "Waiting", "Healthy", "Starting", "Started", "Exited"}:
            raise CheckError("Unknown action in Compose plan")
    if seen != {c["Name"].lstrip("/") for c in containers.values()}:
        raise CheckError("Incomplete or unexpected Compose plan")
    return changes


def config_hashes(services, containers):
    # Compose substitutes the current parent's ID before hashing network_mode.
    overrides = {}
    for name, spec in services.items():
        mode = spec.get("network_mode", "")
        if mode.startswith("service:"):
            parent = containers[mode.split(":", 1)[1]]
            if parent["State"]["Status"] != "running":
                raise CheckError(f"{name}: network parent is not running")
            expected = "container:" + parent["Id"]
            if containers[name]["HostConfig"]["NetworkMode"] != expected:
                raise CheckError(f"{name}: wrong network parent")
            # A restart can replace the namespace without changing the container ID.
            child = containers[name]
            keys = [c.get("NetworkSettings", {}).get("SandboxKey") for c in (parent, child)]
            if all(keys):
                stale = keys[0] != keys[1]
            else:
                start, joined = [datetime.fromisoformat(c["State"]["StartedAt"].replace("Z", "+00:00"))
                                 for c in (parent, child)]
                stale = joined < start
            if stale:
                raise CheckError(f"{name}: stale network namespace")
            overrides[name] = {"network_mode": expected}

    return compose_hashes(services, overrides)


def compose_hashes(services, overrides):
    args = ["compose"]
    for path in project_files():
        args.extend(["-f", path])
    text = docker(*args, "-f", "-", "config", "--hash", "*",
                  stdin=json.dumps({"services": overrides}))
    hashes = dict(line.split() for line in text.splitlines())
    if hashes.keys() != services.keys():
        raise CheckError("Incomplete Compose service hashes")
    return hashes


def check_state(name, container, model):
    state = container["State"]
    spec = model["services"][name]
    policy = spec.get("restart", "no").split(":")[0]
    if container["HostConfig"]["RestartPolicy"]["Name"] != policy:
        return False
    if name in JOBS:
        return (state["Status"] == "exited" and state["ExitCode"] == 0
                and container["HostConfig"]["RestartPolicy"]["Name"] in ("no", "on-failure"))
    health = spec.get("healthcheck", {})
    if health and not health.get("disable") and "Health" not in state:
        return False
    if "networks" in spec:
        expected = {model["networks"][n]["name"] for n in spec["networks"]}
        if set(container["NetworkSettings"]["Networks"]) != expected:
            return False
    return state["Status"] == "running" and state.get("Health", {}).get("Status", "healthy") == "healthy"


def update_policy(model, containers):
    services = model["services"]
    selected = {n for n, s in services.items() if s.get("labels", {}).get(WATCH) == "true"}
    refs = {reference(services[n]["image"]) for n in selected}
    for name, spec in services.items():
        shared = spec.get("image") and reference(spec["image"]) in refs
        if shared and name not in selected:
            raise CheckError(f"{name}: shared tag has inconsistent update policies")
        enabled = containers[name]["Config"]["Labels"].get(WATCH) == "true"
        if enabled != (name in selected):
            raise CheckError(f"{name}: Watchtower policy changed")
        if enabled and (name in JOBS or name == "download-runner"):
            raise CheckError(f"{name}: protected service enrolled in Watchtower")
    return selected


def managed_services(model, containers):
    selected = update_policy(model, containers)
    for name, spec in model["services"].items():
        client = spec.get("network_mode", "").removeprefix("service:") in selected
        if name in selected or client:
            c = containers[name]
            if not check_state(name, c, model):
                raise CheckError(f"{name}: unsafe manual update")
    return sorted(selected)


def check(model):
    services = model["services"]
    containers = inventory(model)
    update_policy(model, containers)
    changes = plan(containers)
    hashes = config_hashes(services, containers)
    refs = {s: spec.get("image") or f"{model['name']}-{s}" for s, spec in services.items()}
    unique = sorted(set(refs.values()))
    ids = docker("image", "inspect", "--format", "{{.Id}}", *unique).splitlines()
    if len(ids) != len(unique) or not all(ids):
        raise CheckError("Incomplete Docker image inventory")
    images = dict(zip(unique, ids))
    errors, warnings = [], []
    for name, spec in services.items():
        c = containers[name]
        labels = c["Config"]["Labels"]
        if not check_state(name, c, model):
            errors.append(f"{name}: unexpected state or health")
        expected = images[refs[name]]
        if c["Image"] != expected or reference(c["Config"]["Image"]) != reference(refs[name]):
            errors.append(f"{name}: image differs from the configured reference")
        elif labels.get(PREFIX + "config-hash") != hashes[name]:
            errors.append(f"{name}: configuration changed")
        elif labels.get(PREFIX + "image") != expected:
            if (labels.get(PREFIX + "image") and labels.get(WATCH) == "true"
                    and spec.get("labels", {}).get(WATCH) == "true"):
                warnings.append(name)
            else:
                errors.append(f"{name}: unexpected Compose image label")
        elif c["Name"].lstrip("/") in changes:
            errors.append(f"{name}: Compose would recreate the container")
    if errors:
        raise CheckError("\n".join(errors))
    if warnings:
        print("Warning: Watchtower updated images with stale Compose labels: " + ", ".join(sorted(warnings)))


def client_hashes(services):
    """Hashes of the VPN clients that do not depend on the parent container's ID."""
    clients = [n for n, s in services.items() if s.get("network_mode", "").startswith("service:")]
    if not clients:
        return {}
    hashes = compose_hashes(services, {n: {"network_mode": "none"} for n in clients})
    return {n: hashes[n] for n in clients}


def save_verified(services):
    STATE.parent.mkdir(parents=True, exist_ok=True)
    temporary = STATE.with_suffix(".tmp")
    temporary.write_text(json.dumps(client_hashes(services)))
    temporary.replace(STATE)


def stale_vpn_clients(model, containers):
    """Clients whose hash went stale because Watchtower replaced their VPN container.

    Watchtower copies the client's labels, but Compose hashes the parent's ID. The
    configuration must still equal the one of the last successful check: a real
    change is left for the check to report, not deployed at night.
    """
    services = model["services"]
    verified = json.loads(STATE.read_text()) if STATE.is_file() else {}
    current = client_hashes(services)
    selected = update_policy(model, containers)
    hashes = config_hashes(services, containers)
    names = []
    for name, spec in services.items():
        parent = spec.get("network_mode", "").removeprefix("service:")
        if (parent in selected and name not in JOBS and name != "download-runner"
                and containers[name]["Config"]["Labels"].get(PREFIX + "config-hash") != hashes[name]):
            if verified.get(name) != current[name]:
                continue
            # Never start a stopped client or touch one that is already in trouble.
            if not all(check_state(n, containers[n], model) for n in (parent, name)):
                raise CheckError(f"{name}: unsafe to recreate")
            names.append(name)
    return sorted(names)


def refresh_vpn_clients(model):
    names = stale_vpn_clients(model, inventory(model))
    if not names:
        return
    docker("compose", "up", "-d", "--no-deps", "--no-build", "--pull", "never",
           "--wait", "--wait-timeout", "180", *names)
    print("Recreated after a VPN update: " + ", ".join(names))


def main():
    model = json.loads(docker("compose", "config", "--format", "json"))
    if sys.argv[1:] == ["--list-managed"]:
        # Root-wide up bypasses the download runner's lifecycle gate. Manual
        # updates follow the same opt-in as Watchtower and never start jobs.
        containers = inventory(model)
        for name in managed_services(model, containers):
            print(name)
        return
    if sys.argv[1:] == ["--refresh-vpn-clients"]:
        return refresh_vpn_clients(model)
    if sys.argv[1:]:
        raise CheckError("Unexpected arguments")
    check(model)
    save_verified(model["services"])
    print(f"Checked {len(model['services'])} Compose services")


if __name__ == "__main__":
    try:
        main()
    except CheckError as error:
        sys.exit(str(error))
    except (OSError, KeyError, ValueError, TypeError, AttributeError):
        sys.exit("Unable to read Docker or Compose data")
