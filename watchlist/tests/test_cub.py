from __future__ import annotations

import http.client
import stat
import time
from concurrent.futures import ThreadPoolExecutor

import pytest

from watchlist_service import WatchlistError, cli
from watchlist_service.cub import Cub


def expire(cub: Cub) -> None:
    cub.save({**cub.load(), "expires_at": 0})


def test_state_is_private(lists):
    assert stat.S_IMODE(lists.cub.state_file.stat().st_mode) == 0o600


def test_concurrent_calls_spend_the_refresh_token_once(lists, fake):
    expire(lists.cub)
    # Separate clients stand for the HTTP server and stdio processes sharing the volume.
    clients = [Cub(lists.cub.base, lists.cub.state_dir) for _ in range(8)]
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(lambda client: client.call("bookmarks/dump"), clients))
    assert fake.refreshes == 1
    assert not fake.revoked


def test_rejected_access_token_is_renewed_and_the_call_repeated(lists, fake):
    fake.access = "changed-on-the-server"
    assert lists.cub.call("bookmarks/dump")["bookmarks"] == []
    assert fake.refreshes == 1


def test_revoked_grant_asks_for_a_new_sign_in(lists, fake):
    fake.revoked = True
    with pytest.raises(WatchlistError, match="login command"):
        lists.cub.call("bookmarks/dump")


def test_renewal_keeps_the_profile(lists):
    expire(lists.cub)
    assert lists.cub.access()["profile_id"] == 70


def test_failed_refresh_leaves_the_stored_state(lists):
    expire(lists.cub)
    before = lists.cub.load()
    lists.cub.base = "http://127.0.0.1:1"
    with pytest.raises(WatchlistError, match="unreachable"):
        lists.cub.access()
    assert lists.cub.load() == before


@pytest.mark.parametrize(
    ("answer", "message"),
    [
        ({"error": True, "code": 710}, "permission"),
        ({"error": True, "code": 429}, "rate limit"),
        ({"error": True, "code": 300, "text": "Ошибка"}, "CUB error 300: Ошибка"),
        ({"secuses": False}, "CUB error"),
    ],
)
def test_api_errors_are_readable(lists, fake, answer, message):
    fake.fail["bookmarks/dump"] = answer
    with pytest.raises(WatchlistError, match=message):
        lists.cub.call("bookmarks/dump")


def test_login_polls_until_approved_and_prints_no_token(lists, fake, monkeypatch, capsys):
    waits: list[int] = []
    monkeypatch.setattr(cli.time, "sleep", waits.append)
    fake.device_answers = [{"error": "authorization_pending"}, {"error": "slow_down"}, {}]
    cli.login(lists.cub, "app")
    cli.choose_profile(lists.cub, "общий")
    output = capsys.readouterr().out
    assert waits == [5, 5, 10]
    assert "AAAA-BBBB" in output
    assert fake.access not in output and fake.refresh not in output
    state = lists.cub.load()
    assert (state["profile_id"], state["account_id"]) == (70, 7)
    assert "history" not in next(data["scope"] for path, data, _ in fake.requests if path == "oauth/device/code")


def test_login_stops_when_declined(lists, fake, monkeypatch):
    monkeypatch.setattr(cli.time, "sleep", lambda _seconds: None)
    fake.device_answers = [{"error": "access_denied"}]
    with pytest.raises(WatchlistError, match="access_denied"):
        cli.login(lists.cub, "app")


def test_several_profiles_need_a_choice(lists):
    with pytest.raises(WatchlistError, match="Личный, Общий"):
        cli.choose_profile(lists.cub, None)


def test_full_disk_does_not_spend_the_refresh_token(lists, fake, monkeypatch):
    expire(lists.cub)

    def full(_descriptor):
        raise OSError("no space left")

    with monkeypatch.context() as patch:
        patch.setattr("watchlist_service.cub.os.fsync", full)
        with pytest.raises(OSError, match="no space"):
            lists.cub.access()
    assert fake.refreshes == 0
    lists.cub.access()
    assert not fake.revoked


def test_failed_renewal_keeps_using_a_token_that_is_still_valid(lists):
    lists.cub.save({**lists.cub.load(), "expires_at": time.time() + 600})
    lists.cub.base = "http://127.0.0.1:1"
    assert lists.cub.access()["access_token"] == "at-0"


def test_cut_off_answer_is_reported_as_an_unknown_result(lists, monkeypatch):
    def cut(*_args, **_kwargs):
        raise http.client.IncompleteRead(b"")

    monkeypatch.setattr("watchlist_service.http._opener.open", cut)
    with pytest.raises(WatchlistError, match="may have been applied"):
        lists.cub.call("bookmarks/add", form={"type": "book"})
