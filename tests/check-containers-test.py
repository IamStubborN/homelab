#!/usr/bin/env python3
"""Exercise the deployment check with synthetic Docker output, without a daemon."""
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

source = Path(__file__).resolve().parents[1] / "scripts/check-containers.py"
spec = importlib.util.spec_from_file_location("audit", source)
audit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)


class TestAudit(unittest.TestCase):
    def setUp(self):
        self.model = {"name": "example", "services": {}}
        self.containers = {}
        self.hashes = {}
        self.tags = {}
        self.actions = {}
        self.fail_cmd = None
        self.add("web")
        mock = patch.object(audit.subprocess, "run", side_effect=self.run_command)
        mock.start()
        self.addCleanup(mock.stop)

    def add(self, name, image="img:latest", watch=True):
        labels = {audit.WATCH: str(watch).lower()}
        self.model["services"][name] = {"image": image, "labels": labels}
        self.hashes[name] = "config"
        self.tags[image] = "new"
        self.actions[name] = "Running"
        c = self.containers[name] = {
            "Name": "/" + name, "Id": name + "-id", "Image": "new",
            "Config": {"Image": image, "Labels": {
                **labels, audit.PREFIX + "project": "example",
                audit.PREFIX + "service": name, audit.PREFIX + "config-hash": "config",
                audit.PREFIX + "image": "new",
                audit.PREFIX + "project.working_dir": str(Path.cwd()),
                audit.PREFIX + "project.config_files": ",".join(audit.project_files())}},
            "State": {"Status": "running", "StartedAt": "2026-01-02T00:00:00Z", "ExitCode": 0, "Health": {"Status": "healthy"}},
            "HostConfig": {"NetworkMode": "bridge", "RestartPolicy": {"Name": "no"}}}
        return c

    def run_command(self, cmd, **kwargs):
        args = cmd[1:]
        if args[:2] == self.fail_cmd:
            return subprocess.CompletedProcess(cmd, 1, "", "sensitive diagnostic")
        if args == ["compose", "config", "--format", "json"]:
            out = json.dumps(self.model)
        elif args == ["compose", "ps", "-aq"]:
            out = "\n".join(self.containers)
        elif args[0] == "inspect":
            out = json.dumps(list(self.containers.values()))
        elif "--dry-run" in args:
            out = "\n".join(f" Container {n} {a}" for n, a in self.actions.items())
        elif "--hash" in args:
            self.overlay = json.loads(kwargs["input"])
            out = "\n".join(f"{n} {h}" for n, h in self.hashes.items())
        elif args[:2] == ["image", "inspect"]:
            out = "\n".join(self.tags[r] for r in args[4:])
        else:
            self.fail(f"unexpected command {cmd}")
        return subprocess.CompletedProcess(cmd, 0, out, "")

    def test_clean(self):
        audit.check(self.model)

    def test_failed_inventory_or_plan(self):
        for command in [["compose", "ps"], ["compose", "--progress"], ["image", "inspect"]]:
            self.fail_cmd = command
            with self.assertRaisesRegex(audit.CheckError, "failed"):
                audit.check(self.model)

    def test_empty_and_partial_inventory(self):
        self.add("second")
        self.containers.pop("second")
        with self.assertRaisesRegex(audit.CheckError, "Missing containers"):
            audit.check(self.model)
        self.containers.clear()
        with self.assertRaisesRegex(audit.CheckError, "Empty"):
            audit.check(self.model)

    def test_unknown_or_missing_plan(self):
        for action in ["Recreate", "Recreating", "Recreated", "Create", "Creating", "Surprise"]:
            self.actions["web"] = action
            with self.assertRaises(audit.CheckError):
                audit.check(self.model)
        self.actions.clear()
        with self.assertRaisesRegex(audit.CheckError, "Incomplete"):
            audit.check(self.model)

    def test_partial_update_even_without_plan_change(self):
        c = self.add("sibling")
        c["Image"] = c["Config"]["Labels"][audit.PREFIX + "image"] = "old"
        with self.assertRaisesRegex(audit.CheckError, "sibling: image differs"):
            audit.check(self.model)

    def stale(self):
        self.actions["web"] = "Recreating"
        self.containers["web"]["Config"]["Labels"][audit.PREFIX + "image"] = "old"

    def test_stale_label_requires_opt_in_and_matching_hash(self):
        self.stale()
        with contextlib.redirect_stdout(io.StringIO()) as out:
            audit.check(self.model)
        self.assertIn("Warning: Watchtower", out.getvalue())
        for labels in [self.model["services"]["web"]["labels"],
                       self.containers["web"]["Config"]["Labels"]]:
            labels[audit.WATCH] = "false"
            with self.assertRaisesRegex(audit.CheckError, "Watchtower policy changed"):
                audit.check(self.model)
            labels[audit.WATCH] = "true"
        self.hashes["web"] = "changed"
        with self.assertRaisesRegex(audit.CheckError, "configuration changed"):
            audit.check(self.model)

    def test_network_parent_and_config(self):
        self.stale()
        parent = self.add("vpn", "vpn:stable")
        self.model["services"]["web"]["network_mode"] = "service:vpn"
        host = self.containers["web"]["HostConfig"]
        host["NetworkMode"] = "container:other-id"
        with self.assertRaisesRegex(audit.CheckError, "wrong network parent"):
            audit.check(self.model)
        host["NetworkMode"] = "container:vpn-id"
        with contextlib.redirect_stdout(io.StringIO()):
            audit.check(self.model)
        self.assertEqual(self.overlay["services"]["web"]["network_mode"], "container:vpn-id")
        parent["State"]["StartedAt"] = "2026-01-03T00:00:00Z"
        with self.assertRaisesRegex(audit.CheckError, "stale network namespace"):
            audit.check(self.model)
        parent["NetworkSettings"] = {"SandboxKey": "new"}
        self.containers["web"]["NetworkSettings"] = {"SandboxKey": "stale"}
        with self.assertRaisesRegex(audit.CheckError, "stale network namespace"):
            audit.check(self.model)
        self.containers["web"]["NetworkSettings"]["SandboxKey"] = "new"
        self.hashes["web"] = "changed"
        with self.assertRaisesRegex(audit.CheckError, "configuration changed"):
            audit.check(self.model)
        parent["State"]["Status"] = "exited"
        with self.assertRaisesRegex(audit.CheckError, "parent is not running"):
            audit.check(self.model)

    def test_only_named_successful_jobs_may_exit(self):
        for name in audit.JOBS:
            job = self.add(name, "release:v1", watch=False)
            job["State"]["Status"] = "exited"
            job["State"]["Health"]["Status"] = "unhealthy"
            audit.check(self.model)
            job["State"]["ExitCode"] = 1
            with self.assertRaisesRegex(audit.CheckError, name):
                audit.check(self.model)
            job["State"]["ExitCode"] = 0
        self.add("download-runner", "runner:v1", watch=False)["State"]["Status"] = "exited"
        with self.assertRaisesRegex(audit.CheckError, "download-runner"):
            audit.check(self.model)

    def test_unhealthy(self):
        self.containers["web"]["State"]["Health"]["Status"] = "unhealthy"
        with self.assertRaisesRegex(audit.CheckError, "unexpected state"):
            audit.check(self.model)

    def test_manual_update_excludes_protected_services(self):
        for name in ["download-runner", "media-migrate", "disabled"]:
            self.add(name, "local:v1", watch=False)
        with patch.object(audit.sys, "argv", ["audit", "--list-managed"]), \
                contextlib.redirect_stdout(io.StringIO()) as out:
            audit.main()
        self.assertEqual(out.getvalue(), "web\n")

    def test_manual_update_rejects_split_group_and_stopped_vpn_client(self):
        c = self.add("paused")
        c["State"]["Status"] = "exited"
        with self.assertRaises(audit.CheckError):
            audit.managed_services(self.model, self.containers)
        self.add("paused", watch=False)
        with self.assertRaisesRegex(audit.CheckError, "inconsistent update policies"):
            audit.check(self.model)
        with self.assertRaises(audit.CheckError):
            audit.managed_services(self.model, self.containers)
        c = self.add("paused", "other:latest", watch=False)
        c["State"]["Status"] = "exited"
        self.model["services"]["paused"]["network_mode"] = "service:web"
        with self.assertRaises(audit.CheckError):
            audit.managed_services(self.model, self.containers)

    def test_restart_health_and_network_drift_with_stale_label(self):
        self.stale()
        c = self.containers["web"]
        s = self.model["services"]["web"]
        s["restart"] = "always"
        with self.assertRaises(audit.CheckError):
            audit.check(self.model)
        c["HostConfig"]["RestartPolicy"]["Name"] = "always"
        s["healthcheck"] = {"test": ["CMD", "true"]}
        del c["State"]["Health"]
        with self.assertRaises(audit.CheckError):
            audit.check(self.model)
        c["State"]["Health"] = {"Status": "healthy"}
        self.model["networks"] = {"net": {"name": "example_net"}}
        s["networks"] = {"net": {}}
        c["NetworkSettings"] = {"Networks": {}}
        with self.assertRaises(audit.CheckError):
            audit.check(self.model)


if __name__ == "__main__":
    unittest.main()
