from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest
from starlette.testclient import TestClient

from watchlist_service import auth, server

TOKENS = {"primary": "p" * 40, "secondary": "s" * 40}
INITIALIZE = {
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {
        "protocolVersion": "2025-11-25",
        "capabilities": {},
        "clientInfo": {"name": "test", "version": "1"},
    },
}


@pytest.fixture
def client(lists, monkeypatch):
    monkeypatch.setattr(server, "lists", lists)
    with TestClient(server.build_app(TOKENS), base_url="http://watchlist-service:8080") as http:
        yield http


def test_http_requires_a_known_token(client):
    assert client.get("/healthz").status_code == 200
    for headers in ({}, {"authorization": "Bearer wrong"}, {"authorization": f"Basic {'p' * 40}"}):
        assert client.post("/internal/mcp", json=INITIALIZE, headers=headers).status_code == 401


def test_tools_over_http(client, caplog):
    caplog.set_level("INFO", "watchlist")
    headers = {"authorization": f"Bearer {TOKENS['secondary']}", "accept": "application/json, text/event-stream"}
    session = client.post("/internal/mcp", json=INITIALIZE, headers=headers).headers["mcp-session-id"]
    headers |= {"mcp-session-id": session, "mcp-protocol-version": "2025-11-25"}
    client.post("/internal/mcp", json={"jsonrpc": "2.0", "method": "notifications/initialized"}, headers=headers)

    def request(method, params):
        body = {"jsonrpc": "2.0", "id": 2, "method": method, "params": params}
        return client.post("/internal/mcp", json=body, headers=headers).json()["result"]

    tools = {tool["name"]: tool for tool in request("tools/list", {})["tools"]}
    assert len(tools) == 10
    destructive = {name for name, tool in tools.items() if tool["annotations"].get("destructiveHint")}
    assert destructive == {"remove_item", "delete_collection"}

    item = {"media_type": "movie", "tmdb_id": 100}
    added = request("tools/call", {"name": "add_item", "arguments": {"list": "later", **item}})
    assert added["structuredContent"]["result"] == "added"
    assert "secondary add later movie/100" in caplog.text
    failed = request("tools/call", {"name": "add_item", "arguments": {"list": "watching", **item}})
    assert failed["isError"] and "Premium" in failed["content"][0]["text"]


def test_stdio_answers_only_with_protocol_messages(tmp_path):
    result = subprocess.run(
        [sys.executable, "-m", "watchlist_service.server", "--stdio"],
        check=True,
        input=json.dumps(INITIALIZE) + "\n",
        capture_output=True,
        text=True,
        timeout=30,
        cwd=Path(__file__).parents[1],
        env={**os.environ, "WATCHLIST_STATE_DIR": str(tmp_path)},
    )
    assert [json.loads(line)["id"] for line in result.stdout.splitlines()] == [1]


def test_token_files_are_validated(tmp_path):
    good, short = tmp_path / "good", tmp_path / "short"
    good.write_text("a" * 64 + "\n")
    short.write_text("abc")
    assert auth.load_tokens(f"primary={good}") == {"primary": "a" * 64}
    for spec in ("", f"primary={short}", f"a={good},b={good}", f"a={good},a={good}", "a=/missing", "a"):
        with pytest.raises(SystemExit):
            auth.load_tokens(spec)
