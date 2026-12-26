"""Operator commands: sign in to CUB and choose the profile. Never prints a token."""

from __future__ import annotations

import argparse
import sys
import time
from typing import Any

from watchlist_service import WatchlistError
from watchlist_service.cub import DEVICE_GRANT, SCOPES, Cub
from watchlist_service.server import from_env


def login(cub: Cub, client_id: str) -> None:
    code = cub.oauth("device/code", client_id=client_id, scope=SCOPES)
    if "device_code" not in code:
        raise WatchlistError(f"CUB refused: {code.get('error')} {code.get('error_description', '')}")
    print(f"Open {code.get('verification_uri_complete') or code['verification_uri']}")
    print(f"Check that the page shows the code {code['user_code']}, then allow access.", flush=True)
    interval = int(code.get("interval") or 5)
    deadline = time.monotonic() + int(code.get("expires_in") or 600)
    while time.monotonic() < deadline:
        time.sleep(interval)
        granted = cub.oauth("token", grant_type=DEVICE_GRANT, client_id=client_id, device_code=code["device_code"])
        if "access_token" in granted:
            with cub.lock("token"):
                cub.save(cub.with_tokens({"client_id": client_id}, granted))
            print("Signed in.", flush=True)
            return
        if granted.get("error") == "slow_down":
            interval += 5
        elif granted.get("error") != "authorization_pending":
            raise WatchlistError(f"sign-in failed: {granted.get('error')}")
    raise WatchlistError("the code expired, start again")


def choose_profile(cub: Cub, name: str | None) -> None:
    profiles: list[dict[str, Any]] = cub.call("profiles/all", need_profile=False).get("profiles") or []
    if name is None:
        chosen = profiles if len(profiles) == 1 else []
    else:
        chosen = [row for row in profiles if str(row.get("name")).casefold() == name.casefold()]
    if len(chosen) != 1:
        names = ", ".join(str(row.get("name")) for row in profiles)
        raise WatchlistError(f"choose one profile with: profile NAME. Available: {names}")
    user = cub.call("users/get", need_profile=False).get("user") or {}
    account_id = user.get("id") or chosen[0].get("cid")
    if not account_id:
        raise WatchlistError("CUB did not return the account id")
    with cub.lock("token"):
        cub.save(
            {
                **cub.load(),
                "profile_id": chosen[0]["id"],
                "profile_name": chosen[0].get("name"),
                "account_id": account_id,
            }
        )
    print(f"Profile: {chosen[0].get('name')}")


def main() -> int:
    parser = argparse.ArgumentParser(prog="python -m watchlist_service.cli")
    commands = parser.add_subparsers(dest="command", required=True)
    sign_in = commands.add_parser("login")
    sign_in.add_argument("--client-id", required=True)
    sign_in.add_argument("--profile")
    commands.add_parser("profile").add_argument("name")
    commands.add_parser("status")
    options = parser.parse_args()
    lists = from_env()
    try:
        if options.command == "login":
            login(lists.cub, options.client_id)
            choose_profile(lists.cub, options.profile)
        elif options.command == "profile":
            choose_profile(lists.cub, options.name)
        else:
            overview = lists.overview()
            print(f"Profile: {overview['profile']}")
            for row in overview["lists"] + overview["collections"]:
                print(f"{row['title']}: {row['count']}")
    except WatchlistError as exc:
        print(exc, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
