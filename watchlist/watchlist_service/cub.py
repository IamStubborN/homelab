"""CUB REST client: OAuth token pair, profile header and error mapping.

API reference: https://cub.best/developer/
"""

from __future__ import annotations

import fcntl
import json
import os
import tempfile
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from watchlist_service import WatchlistError
from watchlist_service.http import NetworkError, request_json

SCOPES = "profile bookmarks:read bookmarks:write collections:read collections:write"
DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code"
LOGIN_HINT = "CUB sign-in is missing or no longer valid; the owner must run the login command from watchlist/README.md"
REFRESH_MARGIN = 3600


class Cub:
    def __init__(self, base: str, state_dir: Path | str) -> None:
        self.base = base.rstrip("/")
        self.state_dir = Path(state_dir)
        self.state_file = self.state_dir / "cub.json"

    # State. Refresh tokens are single-use and reusing one revokes the grant, so
    # every process (HTTP server, stdio session, login CLI) refreshes under one lock.

    @contextmanager
    def lock(self, name: str) -> Iterator[None]:
        with open(self.state_dir / f"{name}.lock", "a", encoding="ascii") as handle:
            fcntl.flock(handle, fcntl.LOCK_EX)
            yield

    def load(self) -> dict[str, Any]:
        try:
            return json.loads(self.state_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            raise WatchlistError(LOGIN_HINT) from None

    def save(self, state: dict[str, Any]) -> None:
        descriptor, temporary = tempfile.mkstemp(dir=self.state_dir, prefix=".cub-")
        try:
            with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
                json.dump(state, handle)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary, self.state_file)
            directory = os.open(self.state_dir, os.O_RDONLY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
        except BaseException:
            Path(temporary).unlink(missing_ok=True)
            raise

    # OAuth

    def oauth(self, method: str, **form: str) -> dict[str, Any]:
        try:
            _status, payload = request_json(f"{self.base}/oauth/{method}", form=form)
        except NetworkError as exc:
            raise WatchlistError(f"CUB is unreachable ({exc})") from None
        return payload

    @staticmethod
    def with_tokens(state: dict[str, Any], granted: dict[str, Any]) -> dict[str, Any]:
        return {
            **state,
            "access_token": granted["access_token"],
            "refresh_token": granted["refresh_token"],
            "expires_at": time.time() + int(granted.get("expires_in") or 86400),
        }

    def access(self, rejected: str | None = None) -> dict[str, Any]:
        """Return a state with a live access token. `rejected` is one CUB just refused."""
        with self.lock("token"):
            state = self.load()
            fresh = state["expires_at"] - time.time() > REFRESH_MARGIN
            if fresh and state["access_token"] != rejected:
                return state
            # Spending the token and then failing to store its successor loses the sign-in,
            # so prove that the volume is writable first.
            self.save(state)
            usable = state["expires_at"] > time.time() and state["access_token"] != rejected
            try:
                granted = self.oauth(
                    "token",
                    grant_type="refresh_token",
                    client_id=state["client_id"],
                    refresh_token=state["refresh_token"],
                )
            except WatchlistError:
                if usable:
                    return state
                raise
            if "access_token" not in granted or "refresh_token" not in granted:
                if usable:
                    return state
                if granted.get("error") == "invalid_grant":
                    raise WatchlistError(LOGIN_HINT)
                raise WatchlistError(f"CUB refused to renew the sign-in: {granted.get('error', 'unknown error')}")
            state = self.with_tokens(state, granted)
            self.save(state)
            return state

    # API

    def call(
        self,
        path: str,
        query: dict[str, Any] | None = None,
        form: dict[str, Any] | None = None,
        need_profile: bool = True,
    ) -> dict[str, Any]:
        state = self.access()
        payload = self._send(state, path, query, form, need_profile)
        if payload.get("code") == 700:
            state = self.access(rejected=state["access_token"])
            payload = self._send(state, path, query, form, need_profile)
        if payload.get("error") or payload.get("secuses") is False:
            raise self._error(payload)
        if form is not None and payload.get("secuses") is not True:
            raise WatchlistError("CUB did not confirm the change; check the list before repeating")
        return payload

    def _send(
        self,
        state: dict[str, Any],
        path: str,
        query: dict[str, Any] | None,
        form: dict[str, Any] | None,
        need_profile: bool,
    ) -> dict[str, Any]:
        headers = {"Authorization": f"Bearer {state['access_token']}"}
        if need_profile:
            if not state.get("profile_id"):
                raise WatchlistError("no CUB profile is selected; see watchlist/README.md")
            headers["profile"] = str(state["profile_id"])
        try:
            status, payload = request_json(f"{self.base}/{path}", query=query, form=form, headers=headers)
        except NetworkError as exc:
            unknown = "; the change may have been applied, check the list before repeating" if form is not None else ""
            raise WatchlistError(f"CUB did not answer ({exc}){unknown}") from None
        if status >= 400 and not payload.get("error"):
            payload = {**payload, "error": True, "code": payload.get("code", status)}
        return payload

    @staticmethod
    def _error(payload: dict[str, Any]) -> WatchlistError:
        code = payload.get("code")
        known = {
            700: LOGIN_HINT,
            710: "the CUB application lacks a permission this needs; see watchlist/README.md",
            555: "this list needs CUB Premium",
            429: "CUB rate limit reached, try again in a minute",
        }
        return WatchlistError(known.get(code) or f"CUB error {code}: {str(payload.get('text') or 'no details')[:200]}")
