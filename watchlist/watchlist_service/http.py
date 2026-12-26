from __future__ import annotations

import http.client
import json
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

MAX_RESPONSE_BYTES = 32 * 1024 * 1024


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect could carry the bearer token to another host."""

    def redirect_request(self, *_args: Any, **_kwargs: Any) -> None:
        return None


_opener = urllib.request.build_opener(_NoRedirect)


class NetworkError(Exception):
    pass


def request_json(
    url: str,
    query: dict[str, Any] | None = None,
    form: dict[str, Any] | None = None,
    headers: dict[str, str] | None = None,
) -> tuple[int, dict[str, Any]]:
    """Return (status, JSON object). Error text never includes the URL: it can hold a key."""
    if query:
        url += "?" + urllib.parse.urlencode(query)
    body = urllib.parse.urlencode(form).encode() if form is not None else None
    request = urllib.request.Request(url, data=body, headers={"User-Agent": "watchlist-service/1.0", **(headers or {})})
    try:
        try:
            response = _opener.open(request, timeout=15)
        except urllib.error.HTTPError as exc:
            response = exc
        with response:
            status = response.status
            raw = response.read(MAX_RESPONSE_BYTES + 1)
    except (OSError, http.client.HTTPException) as exc:
        raise NetworkError(type(exc).__name__) from None
    if len(raw) > MAX_RESPONSE_BYTES:
        raise NetworkError("response too large")
    try:
        payload = json.loads(raw)
    except ValueError:
        raise NetworkError(f"HTTP {status} without JSON") from None
    if not isinstance(payload, dict):
        raise NetworkError(f"HTTP {status} with unexpected JSON")
    return status, payload
