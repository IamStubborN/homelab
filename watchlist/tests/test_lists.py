from __future__ import annotations

import json

import pytest
from conftest import TITLES

from watchlist_service import WatchlistError


def own(lists, title: str = "Семейное") -> str:
    return lists.create_collection(title)["list"]


def test_add_is_idempotent_and_stores_a_lampa_card(lists, fake):
    assert lists.add("later", "movie", 100)["result"] == "added"
    assert lists.add("later", "movie", 100)["result"] == "already_there"
    assert fake.types(100) == ["wath"]
    card = json.loads(fake.bookmarks[0]["data"])
    assert card["genre_ids"] == [18]
    assert card["img"].endswith("/p.jpg")
    # Lampa takes a card with a series field for a series.
    assert not {"name", "original_name", "first_air_date", "homepage", "genres"} & set(card)


def test_items_are_newest_first_and_paged(lists):
    lists.add("bookmarks", "movie", 100)
    lists.add("bookmarks", "tv", 200)
    first = lists.items("bookmarks", 0, 1)
    assert (first["total"], first["next_offset"]) == (2, 1)
    assert first["items"][0] == {
        "media_type": "tv",
        "tmdb_id": 200,
        "title": "Сериал",
        "original_title": "Series",
        "year": "2024",
    }
    assert lists.items("bookmarks", 1, 1)["next_offset"] is None


def test_same_number_of_a_film_and_a_series_is_refused(lists, fake):
    lists.add("later", "movie", 100)
    for operation in (lists.add, lists.remove):
        with pytest.raises(WatchlistError, match="same id"):
            operation("later", "tv", 100)
    assert fake.types(100) == ["wath"]


def test_remove_touches_only_one_list(lists, fake):
    lists.add("later", "movie", 100)
    lists.add("liked", "movie", 100)
    assert lists.remove("later", "movie", 100)["result"] == "removed"
    assert lists.remove("later", "movie", 100)["result"] == "was_not_there"
    assert fake.types(100) == ["like"]


def test_move_adds_before_removing(lists, fake):
    lists.add("later", "movie", 100)
    assert lists.move("later", "bookmarks", "movie", 100)["result"] == "moved"
    assert fake.types(100) == ["book"]
    changes = [path for path, _, _ in fake.requests if path in ("bookmarks/add", "bookmarks/remove")]
    assert changes == ["bookmarks/add", "bookmarks/add", "bookmarks/remove"]


def test_failed_move_never_loses_the_title(lists, fake):
    lists.add("later", "movie", 100)
    fake.fail["bookmarks/remove"] = {"error": True, "code": 300, "text": "no"}
    with pytest.raises(WatchlistError, match="added to bookmarks, but still in later"):
        lists.move("later", "bookmarks", "movie", 100)
    assert fake.types(100) == ["wath", "book"]
    with pytest.raises(WatchlistError, match="Premium"):
        lists.move("later", "watched", "movie", 100)
    assert "wath" in fake.types(100)


def test_moving_an_absent_title_adds_nothing(lists, fake):
    with pytest.raises(WatchlistError, match="not in later"):
        lists.move("later", "bookmarks", "movie", 100)
    assert fake.bookmarks == []


def test_status_lists_replace_each_other(lists, fake):
    fake.fail["premium"] = {"on": True}
    lists.add("later", "tv", 200)
    lists.add("watching", "tv", 200)
    lists.add("watched", "tv", 200)
    assert fake.types(200) == ["wath", "viewed"]


def test_collection_life_cycle(lists, fake):
    name = own(lists)
    for media_type, tmdb_id in TITLES:
        lists.add(name, media_type, tmdb_id)
    assert lists.add(name, "tv", 200)["result"] == "already_there"
    assert lists.items(name, 0, 100)["total"] == 3
    lists.remove(name, "tv", 100)
    assert [item["media_type"] for item in lists.items(name, 0, 100)["items"]] == ["movie", "tv"]
    number = int(name.partition(":")[2])
    lists.rename_collection(number, "Кино")
    with pytest.raises(WatchlistError, match="'Кино'"):
        lists.delete_collection(number, "Семейное")
    lists.delete_collection(number, "Кино")
    assert [row["title"] for row in fake.collections] == ["Чужая"]


def test_move_between_a_list_and_a_collection(lists, fake):
    name = own(lists)
    lists.add("later", "tv", 200)
    lists.move("later", name, "tv", 200)
    assert fake.types(200) == []
    assert lists.items(name, 0, 10)["total"] == 1


def test_other_peoples_collections_are_out_of_reach(lists):
    assert lists.overview()["collections"] == []
    for attempt in (
        lambda: lists.items("collection:900", 0, 10),
        lambda: lists.add("collection:900", "tv", 200),
        lambda: lists.delete_collection(900, "Чужая"),
    ):
        with pytest.raises(WatchlistError, match="no own collection"):
            attempt()


def test_duplicate_collection_title_is_refused(lists):
    own(lists)
    with pytest.raises(WatchlistError, match="already exists"):
        lists.create_collection("семейное")


@pytest.mark.parametrize("name", ["позже", "collection:", "collection:x", "collection:-1", "wath"])
def test_unknown_lists_are_refused(lists, name):
    with pytest.raises(WatchlistError, match="unknown list"):
        lists.items(name, 0, 10)


def test_overview_counts_every_list(lists):
    lists.add("later", "movie", 100)
    counts = {row["list"]: row["count"] for row in lists.overview()["lists"]}
    assert counts["later"] == 1
    assert sum(counts.values()) == 1


def test_search_shows_where_a_title_already_is(lists):
    lists.add("later", "movie", 100)
    found = {(row["media_type"], row["tmdb_id"]): row["in_lists"] for row in lists.find("x", None, None)["results"]}
    assert found == {("movie", 100): ["later"], ("tv", 100): [], ("tv", 200): []}


def test_calendar(lists):
    row = lists.calendar("2026-12-01", "2026-12-31", "tv")["items"][0]
    assert (row["media_type"], row["season"], row["episodes"], row["badge"]) == ("tv", 3, [1, 2], "season_premiere")
    assert len(lists.calendar(None, None, None)["items"]) == 1
    for start, end in (("2026-12-01", "2027-02-01"), ("2026-12-02", "2026-12-01"), ("tomorrow", None)):
        with pytest.raises(WatchlistError):
            lists.calendar(start, end, None)


def test_status_clash_is_found_before_any_change(lists, fake):
    fake.fail["premium"] = {"on": True}
    lists.add("watched", "movie", 100)
    with pytest.raises(WatchlistError, match="same id"):
        lists.add("watching", "tv", 100)
    assert fake.types(100) == ["viewed"]


def test_repeating_finishes_a_half_done_status_change(lists, fake):
    fake.fail["premium"] = {"on": True}
    lists.add("watching", "tv", 200)
    fake.fail["bookmarks/remove"] = {"error": True, "code": 300}
    with pytest.raises(WatchlistError, match="previous status remains"):
        lists.add("watched", "tv", 200)
    del fake.fail["bookmarks/remove"]
    assert lists.add("watched", "tv", 200)["result"] == "already_there"
    assert fake.types(200) == ["viewed"]


def test_unconfirmed_add_keeps_the_source(lists, fake):
    lists.add("later", "movie", 100)
    fake.fail["silent"] = {"on": True}
    with pytest.raises(WatchlistError, match="did not confirm"):
        lists.move("later", "bookmarks", "movie", 100)
    assert fake.types(100) == ["wath"]


def test_card_from_another_catalogue_does_not_break_the_lists(lists, fake):
    fake.put("wath", {"id": "kp_12", "title": "Чужой каталог"})
    lists.add("later", "movie", 100)
    assert [item["tmdb_id"] for item in lists.items("later", 0, 10)["items"]] == [100, "kp_12"]


def test_rename_refuses_to_guess_publicity(lists, fake):
    name = own(lists)
    del fake.collections[-1]["public"]
    with pytest.raises(WatchlistError, match="public"):
        lists.rename_collection(int(name.partition(":")[2]), "Кино")
