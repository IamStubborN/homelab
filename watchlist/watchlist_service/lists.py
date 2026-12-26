"""Operations on Lampa's built-in lists (CUB bookmarks) and the owner's collections."""

from __future__ import annotations

import json
import logging
from datetime import date, timedelta
from typing import Any

from watchlist_service import WatchlistError
from watchlist_service.auth import actor
from watchlist_service.cub import Cub
from watchlist_service.tmdb import Tmdb

log = logging.getLogger("watchlist")

# Our names -> CUB bookmark types ("wath" is CUB's spelling).
BUILTIN = {
    "later": "wath",
    "bookmarks": "book",
    "liked": "like",
    "history": "history",
    "watching": "look",
    "watched": "viewed",
    "planned": "scheduled",
    "to_be_continued": "continued",
    "dropped": "thrown",
}
TITLES = {
    "later": "Позже",
    "bookmarks": "Закладки",
    "liked": "Нравится",
    "history": "История просмотров",
    "watching": "Смотрю",
    "watched": "Просмотрено",
    "planned": "Запланировано",
    "to_be_continued": "Продолжение следует",
    "dropped": "Брошено",
}
# Lampa keeps a card in at most one of these.
STATUSES = ("watching", "watched", "planned", "to_be_continued", "dropped")
MAX_COLLECTION_PAGES = 100
CALENDAR_DAYS = 42


def media_type_of(card: dict[str, Any]) -> str:
    explicit = card.get("media_type") or card.get("type") or card.get("card_type")
    if explicit in ("movie", "tv"):
        return explicit
    return "tv" if card.get("name") or card.get("original_name") or card.get("first_air_date") else "movie"


def brief(card: dict[str, Any]) -> dict[str, Any]:
    released = card.get("release_date") or card.get("first_air_date") or ""
    return {
        "media_type": media_type_of(card),
        "tmdb_id": card.get("id"),
        "title": card.get("title") or card.get("name") or "",
        "original_title": card.get("original_title") or card.get("original_name") or "",
        "year": str(released)[:4],
    }


class Lists:
    def __init__(self, cub: Cub, tmdb: Tmdb) -> None:
        self.cub = cub
        self.tmdb = tmdb

    # Reading

    def _bookmarks(self) -> list[dict[str, Any]]:
        rows = self.cub.call("bookmarks/dump").get("bookmarks")
        if not isinstance(rows, list):
            raise WatchlistError("CUB returned an unexpected list format")
        result = []
        for row in rows:
            card = row.get("data")
            if isinstance(card, str):
                try:
                    card = json.loads(card)
                except ValueError:
                    card = {}
            card = card if isinstance(card, dict) else {}
            number = str(row.get("card_id"))
            # Cards from other catalogues may have ids like "kp_12"; show them, no tool can change them.
            card_id = int(number) if number.isascii() and number.isdigit() else number
            result.append({**row, "card_id": card_id, "data": {**card, "id": card_id}})
        # Newest first, as Lampa shows them.
        return sorted(result, key=lambda row: int(row.get("time") or 0), reverse=True)

    def _collections(self) -> list[dict[str, Any]]:
        """Only the owner's: the endpoint falls back to public collections of other people."""
        owner = self.cub.load().get("account_id")
        if not owner:
            raise WatchlistError("the CUB account id is unknown; sign in again")
        rows = self.cub.call("collections/roll", query={"cid": owner}, need_profile=False).get("results") or []
        return [row for row in rows if str(row.get("cid")) == str(owner)]

    def _collection(self, collection_id: int) -> dict[str, Any]:
        for row in self._collections():
            if int(row["id"]) == collection_id:
                return row
        raise WatchlistError(f"no own collection with id {collection_id}")

    def _collection_cards(self, collection_id: int) -> list[dict[str, Any]]:
        cards: list[dict[str, Any]] = []
        for page in range(1, MAX_COLLECTION_PAGES + 1):
            answer = self.cub.call(f"collections/view/{collection_id}", query={"page": page}, need_profile=False)
            cards.extend(answer.get("results") or [])
            if page >= int(answer.get("total_pages") or 1):
                return cards
        raise WatchlistError("the collection is too large to read")

    @staticmethod
    def _parse(name: str) -> int | None:
        """None for a built-in list, the id for "collection:<id>"."""
        if name in BUILTIN:
            return None
        prefix, _, number = name.partition(":")
        if prefix == "collection" and number.isascii() and number.isdigit():
            return int(number)
        raise WatchlistError(f"unknown list {name!r}; use one of {', '.join(BUILTIN)} or collection:<id>")

    def overview(self) -> dict[str, Any]:
        rows = self._bookmarks()
        return {
            "profile": self.cub.load().get("profile_name"),
            "lists": [
                {"list": name, "title": TITLES[name], "count": sum(row.get("type") == kind for row in rows)}
                for name, kind in BUILTIN.items()
            ],
            "collections": [
                {
                    "list": f"collection:{row['id']}",
                    "title": row.get("title"),
                    "count": row.get("items_count"),
                    "public": bool(row.get("public")),
                }
                for row in self._collections()
            ],
        }

    def items(self, name: str, offset: int, limit: int) -> dict[str, Any]:
        collection_id = self._parse(name)
        if collection_id is None:
            cards = [row["data"] for row in self._bookmarks() if row.get("type") == BUILTIN[name]]
        else:
            self._collection(collection_id)
            cards = self._collection_cards(collection_id)
        page = [brief(card) for card in cards[offset : offset + limit]]
        following = offset + len(page)
        return {
            "list": name,
            "total": len(cards),
            "items": page,
            "next_offset": following if following < len(cards) else None,
        }

    def find(self, query: str, media_type: str | None, year: int | None) -> dict[str, Any]:
        found = self.tmdb.search(query, media_type, year)
        rows = self._bookmarks() if found else []
        names = {kind: name for name, kind in BUILTIN.items()}
        results = []
        for card in found:
            item = brief(card)
            item["overview"] = str(card.get("overview") or "")[:200]
            item["in_lists"] = [
                names[row["type"]]
                for row in rows
                if row.get("type") in names
                and row["card_id"] == item["tmdb_id"]
                and media_type_of(row["data"]) == item["media_type"]
            ]
            results.append(item)
        return {"results": results}

    def calendar(self, start: str | None, end: str | None, media_type: str | None) -> dict[str, Any]:
        try:
            first = date.fromisoformat(start) if start else date.today()
            last = date.fromisoformat(end) if end else first + timedelta(days=CALENDAR_DAYS - 1)
        except ValueError:
            raise WatchlistError("dates must look like 2026-12-31") from None
        if not 0 <= (last - first).days < CALENDAR_DAYS:
            raise WatchlistError(f"the period must be 1 to {CALENDAR_DAYS} days")
        query = {"from": first.isoformat(), "to": last.isoformat()}
        if media_type:
            query["type"] = media_type
        rows = self.cub.call("calendar/list", query=query).get("items") or []
        return {
            **{key: query[key] for key in ("from", "to")},
            "items": [
                {
                    "date": row.get("date"),
                    **{key: value for key, value in brief(row.get("card") or {}).items() if key != "year"},
                    "season": row.get("season") or None,
                    "episodes": [episode.get("episode") for episode in row.get("episodes") or []],
                    "badge": row.get("badge") or None,
                }
                for row in rows
            ],
        }

    # Changing. One lock for all processes: concurrent requests must not add a card twice.

    def _in_builtin(self, rows: list[dict[str, Any]], name: str, media_type: str, tmdb_id: int) -> list[dict[str, Any]]:
        matches = [row for row in rows if row.get("type") == BUILTIN[name] and row["card_id"] == tmdb_id]
        if any(media_type_of(row["data"]) != media_type for row in matches):
            # CUB and Lampa key bookmarks by the number alone, and TMDB numbers films and series separately.
            raise WatchlistError(
                f"{name} already holds another title with the same id {tmdb_id}; Lampa cannot keep both"
            )
        return matches

    def _in_collection(self, collection_id: int, media_type: str, tmdb_id: int) -> bool:
        return any(
            str(card.get("id")) == str(tmdb_id) and media_type_of(card) == media_type
            for card in self._collection_cards(collection_id)
        )

    def _contains(self, name: str, media_type: str, tmdb_id: int) -> bool:
        collection_id = self._parse(name)
        if collection_id is None:
            return bool(self._in_builtin(self._bookmarks(), name, media_type, tmdb_id))
        self._collection(collection_id)
        return self._in_collection(collection_id, media_type, tmdb_id)

    def _add(self, name: str, media_type: str, tmdb_id: int) -> dict[str, Any]:
        collection_id = self._parse(name)
        if collection_id is not None:
            already = self._contains(name, media_type, tmdb_id)
            card = self.tmdb.card(media_type, tmdb_id)
            if not already:
                self.cub.call(
                    "collections/add",
                    form={"id": collection_id, "card_id": tmdb_id, "card_type": media_type},
                    need_profile=False,
                )
        else:
            # Every check comes before the first change.
            rows = self._bookmarks()
            already = bool(self._in_builtin(rows, name, media_type, tmdb_id))
            replaced = [
                row
                for other in (STATUSES if name in STATUSES else ())
                if other != name
                for row in self._in_builtin(rows, other, media_type, tmdb_id)
            ]
            card = self.tmdb.card(media_type, tmdb_id)
            if not already:
                self.cub.call(
                    "bookmarks/add", form={"type": BUILTIN[name], "data": json.dumps(card, ensure_ascii=False)}
                )
            try:
                self._delete(replaced)
            except WatchlistError as exc:
                raise WatchlistError(
                    f"it is in {name}, but its previous status remains, repeat to fix: {exc}"
                ) from None
        return {"list": name, "item": brief(card), "result": "already_there" if already else "added"}

    def _delete(self, rows: list[dict[str, Any]]) -> None:
        for row in rows:
            self.cub.call("bookmarks/remove", form={"id": row["id"]})

    def _remove(self, name: str, media_type: str, tmdb_id: int) -> bool:
        collection_id = self._parse(name)
        if collection_id is not None:
            self._collection(collection_id)
            if not self._in_collection(collection_id, media_type, tmdb_id):
                return False
            self.cub.call(
                "collections/remove-card",
                form={"id": collection_id, "card_id": tmdb_id, "card_type": media_type},
                need_profile=False,
            )
            return True
        rows = self._in_builtin(self._bookmarks(), name, media_type, tmdb_id)
        self._delete(rows)
        return bool(rows)

    def add(self, name: str, media_type: str, tmdb_id: int) -> dict[str, Any]:
        with self.cub.lock("changes"):
            result = self._add(name, media_type, tmdb_id)
        log.info("%s add %s %s/%s: %s", actor.get(), name, media_type, tmdb_id, result["result"])
        return result

    def remove(self, name: str, media_type: str, tmdb_id: int) -> dict[str, Any]:
        with self.cub.lock("changes"):
            removed = self._remove(name, media_type, tmdb_id)
        log.info("%s remove %s %s/%s: %s", actor.get(), name, media_type, tmdb_id, removed)
        return {"list": name, "result": "removed" if removed else "was_not_there"}

    def move(self, source: str, target: str, media_type: str, tmdb_id: int) -> dict[str, Any]:
        if source == target:
            raise WatchlistError("source and target are the same list")
        with self.cub.lock("changes"):
            if not self._contains(source, media_type, tmdb_id):
                raise WatchlistError(f"the title is not in {source}")
            # Add first: a failure in between leaves the title in both lists, never in none.
            result = self._add(target, media_type, tmdb_id)
            try:
                self._remove(source, media_type, tmdb_id)
            except WatchlistError as exc:
                raise WatchlistError(f"added to {target}, but still in {source}: {exc}") from None
        log.info("%s move %s -> %s %s/%s", actor.get(), source, target, media_type, tmdb_id)
        return {"from": source, "to": target, "item": result["item"], "result": "moved"}

    def create_collection(self, title: str) -> dict[str, Any]:
        with self.cub.lock("changes"):
            if any(str(row.get("title")).casefold() == title.casefold() for row in self._collections()):
                raise WatchlistError("a collection with this title already exists")
            row = self.cub.call("collections/create", form={"name": title}, need_profile=False).get("collection") or {}
        log.info("%s create collection:%s", actor.get(), row.get("id"))
        return {"list": f"collection:{row['id']}", "title": row.get("title") or title, "result": "created"}

    def rename_collection(self, collection_id: int, title: str) -> dict[str, Any]:
        with self.cub.lock("changes"):
            row = self._collection(collection_id)
            if row.get("public") is None:
                raise WatchlistError("CUB did not say whether the collection is public, and renaming would change that")
            self.cub.call(
                "collections/change",
                form={"id": collection_id, "title": title, "public": int(bool(row["public"]))},
                need_profile=False,
            )
        log.info("%s rename collection:%s", actor.get(), collection_id)
        return {"list": f"collection:{collection_id}", "title": title, "result": "renamed"}

    def delete_collection(self, collection_id: int, title: str) -> dict[str, Any]:
        with self.cub.lock("changes"):
            row = self._collection(collection_id)
            if row.get("title") != title:
                raise WatchlistError(f"the title does not match: this collection is called {row.get('title')!r}")
            self.cub.call("collections/remove", form={"id": collection_id}, need_profile=False)
        log.info("%s delete collection:%s", actor.get(), collection_id)
        return {"list": f"collection:{collection_id}", "result": "deleted"}
