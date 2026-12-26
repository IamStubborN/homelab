from __future__ import annotations

import itertools
import json
import threading
import time
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qsl, urlsplit

import pytest

from watchlist_service.cub import Cub
from watchlist_service.lists import Lists
from watchlist_service.tmdb import Tmdb

OWNER = 7
PROFILE = 70
TITLES = {
    ("movie", 100): {"id": 100, "title": "Ночь", "original_title": "Night", "release_date": "2026-01-02"},
    ("tv", 100): {"id": 100, "name": "Другое", "original_name": "Other", "first_air_date": "2020-05-01"},
    ("tv", 200): {"id": 200, "name": "Сериал", "original_name": "Series", "first_air_date": "2024-05-01"},
}


class FakeCub:
    """The documented CUB behaviour that the service relies on, plus a TMDB stand-in."""

    def __init__(self) -> None:
        self.ids = itertools.count(1)
        self.access = "at-0"
        self.refresh = "rt-0"
        self.revoked = False
        self.refreshes = 0
        self.device_answers: list[dict[str, Any]] = []
        self.bookmarks: list[dict[str, Any]] = []
        self.collections = [{"id": 900, "cid": 1, "title": "Чужая", "items_count": 1, "public": 1}]
        self.cards: dict[int, list[dict[str, Any]]] = {900: []}
        self.page_size = 2
        self.fail: dict[str, dict[str, Any]] = {}
        self.requests: list[tuple[str, dict[str, str], str | None]] = []

    def grant(self) -> dict[str, Any]:
        number = next(self.ids)
        self.access, self.refresh = f"at-{number}", f"rt-{number}"
        return {"access_token": self.access, "refresh_token": self.refresh, "expires_in": 86400}

    def oauth(self, method: str, data: dict[str, str]) -> tuple[int, dict[str, Any]]:
        if method == "device/code":
            return 200, {
                "device_code": "dc",
                "user_code": "AAAA-BBBB",
                "verification_uri": "https://cub.example/activate",
                "expires_in": 600,
                "interval": 5,
            }
        if data["grant_type"] == "refresh_token":
            if self.revoked or data["refresh_token"] != self.refresh:
                self.revoked = True
                return 400, {"error": "invalid_grant"}
            self.refreshes += 1
            return 200, self.grant()
        answer = self.device_answers.pop(0)
        return (400, answer) if "error" in answer else (200, self.grant())

    def api(self, path: str, data: dict[str, str], token: str, profile: str | None) -> dict[str, Any]:
        if self.revoked or token != self.access:
            return {"error": True, "code": 700, "text": "Вход не выполнен"}
        if path in self.fail:
            return self.fail[path]
        if path.startswith(("bookmarks/", "calendar/")) and profile != str(PROFILE):
            return {"error": True, "code": 300, "text": "wrong profile"}
        ok: dict[str, Any] = {"secuses": True}
        if path == "bookmarks/add" and self.fail.get("silent"):
            return {}
        if path == "profiles/all":
            return {
                **ok,
                "profiles": [{"id": 69, "cid": OWNER, "name": "Личный"}, {"id": 70, "cid": 7, "name": "Общий"}],
            }
        if path == "users/get":
            return {**ok, "user": {"id": OWNER}}
        if path == "bookmarks/dump":
            return {**ok, "bookmarks": self.bookmarks, "version": 1}
        if path == "bookmarks/add":
            if data["type"] in ("look", "viewed", "scheduled", "continued", "thrown") and not self.fail.get("premium"):
                return {"error": True, "code": 555, "text": "premium"}
            self.put(data["type"], json.loads(data["data"]))
            return ok
        if path == "bookmarks/remove":
            self.bookmarks = [row for row in self.bookmarks if row["id"] != int(data["id"])]
            return ok
        if path == "calendar/list":
            card = {"id": 200, "type": "tv", "name": "Сериал", "original_name": "Series"}
            episodes = [{"episode": 1}, {"episode": 2}]
            row = {"date": data["from"], "card": card, "season": 3, "episodes": episodes, "badge": "season_premiere"}
            return {**ok, "items": [row]}
        if path == "collections/roll":
            return {**ok, "results": self.collections}
        if path == "collections/create":
            row = {"id": next(self.ids) + 1000, "cid": OWNER, "title": data["name"], "items_count": 0, "public": 0}
            self.collections.append(row)
            self.cards[row["id"]] = []
            return {**ok, "collection": row}
        if path.startswith("collections/view/"):
            cards, page = self.cards[int(path.rsplit("/", 1)[1])], int(data["page"])
            pages = max(1, -(-len(cards) // self.page_size))
            return {**ok, "results": cards[(page - 1) * self.page_size : page * self.page_size], "total_pages": pages}
        collection_id = int(data["id"])
        if path == "collections/add":
            self.cards[collection_id].append(TITLES[data["card_type"], int(data["card_id"])])
        elif path == "collections/remove-card":
            gone = TITLES[data["card_type"], int(data["card_id"])]
            self.cards[collection_id] = [card for card in self.cards[collection_id] if card != gone]
        elif path == "collections/change":
            next(row for row in self.collections if row["id"] == collection_id)["title"] = data["title"]
        elif path == "collections/remove":
            self.collections = [row for row in self.collections if row["id"] != collection_id]
        else:
            raise AssertionError(f"unexpected call {path}")
        return ok

    def put(self, kind: str, card: dict[str, Any]) -> None:
        number = next(self.ids)
        data = json.dumps(card, ensure_ascii=False)
        self.bookmarks.append({"id": number, "type": kind, "card_id": card["id"], "data": data, "time": number})

    @staticmethod
    def tmdb(path: str, data: dict[str, str]) -> tuple[int, dict[str, Any]]:
        assert data["api_key"] == "tmdb-key"
        kind, _, rest = path.partition("/")
        if kind == "search":
            return 200, {"results": [card for (media, _), card in TITLES.items() if media == rest]}
        card = TITLES.get((kind, int(rest)))
        if card is None:
            return 404, {"success": False}
        return 200, {**card, "genres": [{"id": 18, "name": "drama"}], "poster_path": "/p.jpg", "homepage": "x"}

    def types(self, tmdb_id: int) -> list[str]:
        return [row["type"] for row in self.bookmarks if row["card_id"] == tmdb_id]


@pytest.fixture
def server() -> Iterator[tuple[FakeCub, str]]:
    fake = FakeCub()

    class Handler(BaseHTTPRequestHandler):
        def handle_any(self) -> None:
            url = urlsplit(self.path)
            body = self.rfile.read(int(self.headers.get("content-length") or 0)).decode()
            data = dict(parse_qsl(url.query) + parse_qsl(body))
            status = 200
            if url.path.startswith("/tmdb/"):
                status, answer = fake.tmdb(url.path.removeprefix("/tmdb/"), data)
            else:
                path = url.path.removeprefix("/api/")
                fake.requests.append((path, data, self.headers.get("profile")))
                if path.startswith("oauth/"):
                    status, answer = fake.oauth(path.removeprefix("oauth/"), data)
                else:
                    token = (self.headers.get("authorization") or "").removeprefix("Bearer ")
                    answer = fake.api(path, data, token, self.headers.get("profile"))
                    status = 500 if answer.get("error") else 200
            raw = json.dumps(answer).encode()
            self.send_response(status)
            self.send_header("content-length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        do_GET = do_POST = handle_any

        def log_message(self, *_args: Any) -> None:
            pass

    httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=httpd.serve_forever, args=(0.01,), daemon=True).start()
    yield fake, f"http://127.0.0.1:{httpd.server_port}"
    httpd.shutdown()
    httpd.server_close()


@pytest.fixture
def fake(server: tuple[FakeCub, str]) -> FakeCub:
    return server[0]


@pytest.fixture
def lists(server: tuple[FakeCub, str], tmp_path: Path) -> Lists:
    key = tmp_path / "tmdb"
    key.write_text("tmdb-key\n")
    state = tmp_path / "state"
    state.mkdir()
    cub = Cub(f"{server[1]}/api", state)
    cub.save(
        {
            "client_id": "app",
            "access_token": "at-0",
            "refresh_token": "rt-0",
            "expires_at": time.time() + 80000,
            "profile_id": PROFILE,
            "profile_name": "Общий",
            "account_id": OWNER,
        }
    )
    return Lists(cub, Tmdb(f"{server[1]}/tmdb", key))
