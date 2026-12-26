from __future__ import annotations

from pathlib import Path
from typing import Any

from watchlist_service import WatchlistError
from watchlist_service.http import NetworkError, request_json

IMAGES = "https://image.tmdb.org/t/p/w300"
# What CUB stores for a bookmark; Lampa draws the card from it without asking TMDB.
CARD_FIELDS = [
    "poster_path",
    "overview",
    "release_date",
    "id",
    "original_title",
    "original_language",
    "title",
    "backdrop_path",
    "popularity",
    "vote_count",
    "vote_average",
    "imdb_id",
    "original_name",
    "name",
    "first_air_date",
    "origin_country",
    "status",
    "number_of_seasons",
    "number_of_episodes",
    "next_episode_to_air",
]


class Tmdb:
    def __init__(self, base: str, key_file: Path | str) -> None:
        self.base = base.rstrip("/")
        self.key_file = Path(key_file)

    def _get(self, path: str, **query: Any) -> dict[str, Any]:
        key = self.key_file.read_text(encoding="ascii").strip()
        try:
            status, payload = request_json(f"{self.base}/{path}", query={"api_key": key, "language": "ru-RU", **query})
        except NetworkError as exc:
            raise WatchlistError(f"TMDB did not answer ({exc})") from None
        if status == 404:
            raise WatchlistError("TMDB has no such title")
        if status != 200:
            raise WatchlistError(f"TMDB error {status}")
        return payload

    def card(self, media_type: str, tmdb_id: int) -> dict[str, Any]:
        details = self._get(f"{media_type}/{tmdb_id}")
        card = {field: details[field] for field in CARD_FIELDS if details.get(field) is not None}
        if card.get("id") != tmdb_id or not (card.get("title") or card.get("name")):
            raise WatchlistError("TMDB returned an unexpected title")
        card["genre_ids"] = [genre["id"] for genre in details.get("genres") or []]
        card["source"] = "tmdb"
        if card.get("poster_path"):
            card["img"] = IMAGES + card["poster_path"]
        return card

    def search(self, query: str, media_type: str | None, year: int | None) -> list[dict[str, Any]]:
        found: list[dict[str, Any]] = []
        for kind in (media_type,) if media_type else ("movie", "tv"):
            when = {"year" if kind == "movie" else "first_air_date_year": year} if year else {}
            for row in self._get(f"search/{kind}", query=query, **when).get("results") or []:
                found.append({**row, "media_type": kind})
        # Each half is already sorted by relevance; popularity only merges them.
        return sorted(found, key=lambda row: row.get("popularity") or 0, reverse=True)[:10]
