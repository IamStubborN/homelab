from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import sys
from collections.abc import AsyncIterator, Callable
from typing import Annotated, Any, Literal

from mcp.server import MCPServer
from mcp.server.transport_security import TransportSecuritySettings
from mcp_types import CallToolResult, TextContent, ToolAnnotations
from pydantic import Field
from starlette.applications import Starlette
from starlette.middleware import Middleware
from starlette.requests import Request
from starlette.responses import PlainTextResponse
from starlette.routing import Mount, Route

from watchlist_service import WatchlistError
from watchlist_service.auth import BearerAuth, load_tokens
from watchlist_service.cub import Cub
from watchlist_service.lists import Lists
from watchlist_service.tmdb import Tmdb

log = logging.getLogger("watchlist")

MediaType = Literal["movie", "tv"]
ListName = Annotated[
    str,
    Field(
        description="later, bookmarks, liked, history, watching, watched, planned, to_be_continued, dropped, "
        "or collection:<id> from list_overview"
    ),
]
TmdbId = Annotated[int, Field(ge=1, description="TMDB id from find_title or list_items")]
CollectionId = Annotated[int, Field(ge=1)]
Title = Annotated[str, Field(min_length=1, max_length=100, pattern=r"\S")]

READ = ToolAnnotations(read_only_hint=True)
CHANGE = ToolAnnotations(read_only_hint=False, destructive_hint=False)
DELETE = ToolAnnotations(read_only_hint=False, destructive_hint=True)

mcp = MCPServer("watchlist")


def from_env() -> Lists:
    return Lists(
        Cub(os.environ.get("CUB_BASE", "https://cub.best/api"), os.environ.get("WATCHLIST_STATE_DIR", "/data")),
        Tmdb(
            os.environ.get("TMDB_BASE", "http://lampa:9118/tmdb/api/3"),
            os.environ.get("TMDB_API_KEY_FILE", "/run/secrets/tmdb_api_key"),
        ),
    )


lists = from_env()


async def _run(operation: Callable[..., dict[str, Any]], *args: Any) -> CallToolResult:
    try:
        payload = await asyncio.to_thread(operation, *args)
    except WatchlistError as exc:
        return CallToolResult(content=[TextContent(type="text", text=str(exc))], is_error=True)
    except Exception:
        log.exception("%s failed", operation.__name__)
        return CallToolResult(
            content=[TextContent(type="text", text="internal error, see the service log")], is_error=True
        )
    return CallToolResult(
        content=[TextContent(type="text", text=json.dumps(payload, ensure_ascii=False))], structured_content=payload
    )


@mcp.tool(annotations=READ, description="All Lampa lists and own collections with their sizes.")
async def list_overview() -> CallToolResult:
    return await _run(lists.overview)


@mcp.tool(
    annotations=READ, description="Titles in one list, newest first. Follow next_offset until it is null to read all."
)
async def list_items(
    list: ListName,
    offset: Annotated[int, Field(ge=0)] = 0,
    limit: Annotated[int, Field(ge=1, le=200)] = 100,
) -> CallToolResult:
    return await _run(lists.items, list, offset, limit)


@mcp.tool(
    annotations=READ,
    description="Find films and series on TMDB and see which lists already hold them. "
    "If several results fit the request, ask the user which one.",
)
async def find_title(
    query: Title, media_type: MediaType | None = None, year: Annotated[int, Field(ge=1870, le=2100)] | None = None
) -> CallToolResult:
    return await _run(lists.find, query, media_type, year)


@mcp.tool(
    annotations=READ,
    description="Upcoming episodes and film premieres for titles in the built-in lists, except history and dropped; "
    "titles that are only in a collection are not covered. At most 42 days; by default from today.",
)
async def release_calendar(
    date_from: str | None = None, date_to: str | None = None, media_type: MediaType | None = None
) -> CallToolResult:
    return await _run(lists.calendar, date_from, date_to, media_type)


@mcp.tool(
    annotations=CHANGE,
    description="Add a title to a list. Adding to history also records a viewing. "
    "watching, watched, planned, to_be_continued and dropped need CUB Premium and replace each other.",
)
async def add_item(list: ListName, media_type: MediaType, tmdb_id: TmdbId) -> CallToolResult:
    return await _run(lists.add, list, media_type, tmdb_id)


@mcp.tool(annotations=DELETE, description="Remove one title from a list.")
async def remove_item(list: ListName, media_type: MediaType, tmdb_id: TmdbId) -> CallToolResult:
    return await _run(lists.remove, list, media_type, tmdb_id)


@mcp.tool(annotations=CHANGE, description="Move one title from one list to another.")
async def move_item(from_list: ListName, to_list: ListName, media_type: MediaType, tmdb_id: TmdbId) -> CallToolResult:
    return await _run(lists.move, from_list, to_list, media_type, tmdb_id)


@mcp.tool(annotations=CHANGE, description="Create an own, empty collection.")
async def create_collection(title: Title) -> CallToolResult:
    return await _run(lists.create_collection, title.strip())


@mcp.tool(annotations=CHANGE, description="Rename an own collection.")
async def rename_collection(collection_id: CollectionId, title: Title) -> CallToolResult:
    return await _run(lists.rename_collection, collection_id, title.strip())


@mcp.tool(
    annotations=DELETE,
    description="Permanently delete an own collection with everything in it. "
    "Call only after the user confirmed this deletion; title must be its exact current title.",
)
async def delete_collection(collection_id: CollectionId, title: str) -> CallToolResult:
    return await _run(lists.delete_collection, collection_id, title)


async def healthz(_request: Request) -> PlainTextResponse:
    return PlainTextResponse("ok")


async def _keep_signed_in() -> None:
    """An unused refresh token expires after 90 days, so renew even when nobody calls."""
    while True:
        try:
            await asyncio.to_thread(lists.cub.access)
        except WatchlistError as exc:
            log.warning("sign-in check: %s", exc)
        except Exception:
            log.exception("sign-in check failed")
        await asyncio.sleep(12 * 3600)


def build_app(tokens: dict[str, str]) -> Starlette:
    hosts = ("watchlist-service", "localhost", "127.0.0.1")
    mcp_app = mcp.streamable_http_app(
        streamable_http_path="/mcp",
        json_response=True,
        transport_security=TransportSecuritySettings(
            allowed_hosts=[value for host in hosts for value in (host, f"{host}:*")]
        ),
        host="0.0.0.0",
    )

    @contextlib.asynccontextmanager
    async def lifespan(_app: Starlette) -> AsyncIterator[None]:
        renewal = asyncio.create_task(_keep_signed_in())
        try:
            async with mcp.session_manager.run():
                yield
        finally:
            renewal.cancel()

    return Starlette(
        routes=[
            Route("/healthz", healthz),
            Mount("/internal", app=mcp_app, middleware=[Middleware(BearerAuth, tokens=tokens)]),
        ],
        lifespan=lifespan,
    )


def main() -> None:
    # stdout belongs to the protocol in stdio mode.
    logging.basicConfig(level=logging.INFO, stream=sys.stderr, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    if "--stdio" in sys.argv[1:]:
        mcp.run("stdio")
        return
    import uvicorn

    uvicorn.run(build_app(load_tokens(os.environ.get("WATCHLIST_TOKEN_FILES", ""))), host="0.0.0.0", port=8080)


if __name__ == "__main__":
    main()
