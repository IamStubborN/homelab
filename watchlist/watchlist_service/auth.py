from __future__ import annotations

import hmac
from contextvars import ContextVar
from pathlib import Path

from starlette.datastructures import Headers
from starlette.responses import PlainTextResponse
from starlette.types import ASGIApp, Receive, Scope, Send

MIN_TOKEN_LENGTH = 32

# Only for the audit log. The stdio transport has no bearer token.
actor: ContextVar[str] = ContextVar("watchlist_actor", default="local")


def load_tokens(spec: str) -> dict[str, str]:
    """Read "name=/path,name=/path" into {name: token}."""
    tokens: dict[str, str] = {}
    for entry in filter(None, spec.split(",")):
        name, separator, path = entry.strip().partition("=")
        if not separator or name in tokens:
            raise SystemExit("invalid WATCHLIST_TOKEN_FILES")
        try:
            token = Path(path).read_text(encoding="ascii").strip()
        except (OSError, UnicodeDecodeError) as exc:
            raise SystemExit(f"unreadable token file for {name}") from exc
        if len(token) < MIN_TOKEN_LENGTH or not token.isprintable() or " " in token:
            raise SystemExit(f"invalid token file for {name}")
        tokens[name] = token
    if not tokens:
        raise SystemExit("WATCHLIST_TOKEN_FILES lists no tokens")
    if len(set(tokens.values())) != len(tokens):
        raise SystemExit("watchlist API tokens must differ")
    return tokens


class BearerAuth:
    def __init__(self, app: ASGIApp, tokens: dict[str, str]) -> None:
        self.app = app
        self.tokens = tokens

    def _identify(self, scope: Scope) -> str | None:
        values = Headers(scope=scope).getlist("authorization")
        if len(values) != 1:
            return None
        scheme, _, token = values[0].partition(" ")
        if scheme.lower() != "bearer":
            return None
        found = None
        for name, expected in self.tokens.items():
            if hmac.compare_digest(token.encode("utf-8"), expected.encode("ascii")):
                found = name
        return found

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        name = self._identify(scope)
        if name is None:
            await PlainTextResponse("unauthorized", status_code=401)(scope, receive, send)
            return
        reset = actor.set(name)
        try:
            await self.app(scope, receive, send)
        finally:
            actor.reset(reset)
