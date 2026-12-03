"""The daily digest: its schedule, its words, and its counters."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import digest


def test_next_midnight_is_the_next_eastern_midnight_in_utc_terms() -> None:
    # 15:00 UTC on a January day is 10:00 EST; the next midnight EST is 05:00 UTC.
    now = datetime(2026, 1, 10, 15, 0, tzinfo=timezone.utc)
    target = digest.next_midnight(now)
    assert target.hour == 0 and target.minute == 0
    assert target.astimezone(timezone.utc) == datetime(2026, 1, 11, 5, 0, tzinfo=timezone.utc)


def test_next_midnight_lands_on_midnight_across_the_clock_change() -> None:
    # EDT begins 2026-03-08. From just before, the next midnight is 23 hours
    # away in real time and must still be 00:00 local, not 01:00.
    before = datetime(2026, 3, 7, 5, 0, tzinfo=timezone.utc)  # 00:00 EST on the 7th
    first = digest.next_midnight(before)
    assert first.hour == 0
    assert first.utcoffset() == timedelta(hours=-5)
    second = digest.next_midnight(first)
    assert second.hour == 0
    assert second.utcoffset() == timedelta(hours=-4), "the day after the change is EDT"
    # Compared in UTC: aware datetimes sharing one tzinfo subtract by wall
    # clock, which would say 24 hours about a day that only had 23.
    elapsed = second.astimezone(timezone.utc) - first.astimezone(timezone.utc)
    assert elapsed == timedelta(hours=23), "and that day is 23 hours long"


def test_next_midnight_is_strictly_after_a_midnight_now() -> None:
    at = datetime(2026, 6, 1, 0, 0, tzinfo=digest.DIGEST_ZONE)
    assert digest.next_midnight(at) == datetime(2026, 6, 2, 0, 0, tzinfo=digest.DIGEST_ZONE)


def test_bytes_and_durations_read_the_way_the_site_says_them() -> None:
    assert digest.format_bytes(812) == "812 B"
    assert digest.format_bytes(143_360) == "140.0 KB"
    assert digest.format_bytes(2_539_520) == "2.4 MB"
    assert digest.format_duration(42 * 60) == "42m"
    assert digest.format_duration(5 * 3600 + 20 * 60) == "5h 20m"
    assert digest.format_duration(3 * 86_400 + 4 * 3600) == "3d 4h"
    assert digest.format_duration(-5) == "0m"


def test_counters_count_and_take_resets_them() -> None:
    counters = digest.Counters()
    counters.bump("pushes")
    counters.bump("pushes")
    counters.bump("pulls")
    counters.bump("not-a-counter")  # ignored, never raised: this runs in request handlers
    assert counters.peek()["pushes"] == 2
    taken = counters.take()
    assert taken["pushes"] == 2 and taken["pulls"] == 1 and taken["rejected"] == 0
    assert counters.peek()["pushes"] == 0, "take resets"


def test_the_digest_rows_are_in_reading_order() -> None:
    title, items, emoji = digest.render_digest(
        "2026-09-05",
        {
            "pushes": 12,
            "pulls": 40,
            "conflicts": 1,
            "faults": 2,
            "errors": 0,
            "rejected": 2,
            "devices": 2,
            "new_devices": 1,
            "returning_devices": 1,
        },
        {"revision": 1503, "history": 100, "db_bytes": 143_360},
        3 * 86_400 + 4 * 3600,
    )
    assert title == "Daily Digest" and emoji == "📊"
    assert [key for key, _ in items] == [
        "Day",
        "Devices",
        "New Devices",
        "Returning Devices",
        "Pushes",
        "Pulls",
        "Conflicts",
        "Faults",
        "Errors",
        "Keys Rejected",
        "Revision",
        "Revisions Held",
        "Database",
        "Uptime",
    ]
    assert dict(items)["Database"] == "140.0 KB"
    assert dict(items)["Uptime"] == "3d 4h"
    assert dict(items)["Pushes"] == "12", "no yesterday, so no change shown"


def test_the_main_counts_show_the_change_against_yesterday() -> None:
    _, items, _ = digest.render_digest(
        "2026-09-05",
        {
            "pushes": 12,
            "pulls": 40,
            "conflicts": 0,
            "faults": 1,
            "errors": 0,
            "rejected": 2,
            "devices": 2,
            "new_devices": 0,
            "returning_devices": 2,
        },
        {"revision": 1, "history": 1, "db_bytes": 0},
        0,
        before={"pushes": 9, "pulls": 40, "conflicts": 2, "faults": 0, "errors": 0, "devices": 1},
    )
    rows = dict(items)
    assert rows["Pushes"] == "12 (+3)"
    assert rows["Pulls"] == "40 (+0)"
    assert rows["Conflicts"] == "0 (-2)"
    assert rows["Devices"] == "2 (+1)"
    assert rows["Faults"] == "1 (+1)"


def test_devices_are_new_once_then_returning_and_counted_once_a_day() -> None:
    counters = digest.Counters(today=lambda: "2026-12-03")
    assert counters.see_device("Chrome on macOS") == "new"
    assert counters.see_device("Chrome on macOS") == "new", "still new the day it first appears"
    counters.see_device("Safari on iPhone")
    totals = counters.peek()
    assert totals["devices"] == 2 and totals["new_devices"] == 2 and totals["returning_devices"] == 0


def test_a_device_seen_on_an_earlier_day_is_returning(tmp_path) -> None:
    path = str(tmp_path / "digest.json")
    day = {"v": "2026-12-03"}
    counters = digest.Counters(path=path, today=lambda: day["v"])
    counters.see_device("Chrome on macOS")
    day["v"] = "2026-12-04"
    counters.take()  # midnight
    counters = digest.Counters(path=path, today=lambda: day["v"])
    assert counters.see_device("Chrome on macOS") == "returning, seen 2 days"
    assert counters.peek()["returning_devices"] == 1 and counters.peek()["new_devices"] == 0


def test_take_keeps_the_totals_as_yesterday_and_restarts_the_day(tmp_path) -> None:
    path = str(tmp_path / "digest.json")
    counters = digest.Counters(path=path, today=lambda: "2026-12-03")
    counters.bump("pushes")
    counters.see_device("Chrome on macOS")
    assert counters.yesterday() == {}
    counters.take()
    assert counters.yesterday()["pushes"] == 1 and counters.yesterday()["devices"] == 1
    assert counters.peek()["devices"] == 0
    reloaded = digest.Counters(path=path, today=lambda: "2026-12-03")
    assert reloaded.yesterday()["pushes"] == 1, "yesterday survives a restart"


def test_the_state_file_holds_a_hash_never_the_label(tmp_path) -> None:
    path = tmp_path / "digest.json"
    digest.Counters(path=str(path), today=lambda: "2026-12-03").see_device("Chrome on macOS")
    text = path.read_text()
    assert "Chrome" not in text and "macOS" not in text


def test_a_blank_device_is_not_a_device() -> None:
    counters = digest.Counters(today=lambda: "2026-12-03")
    assert counters.see_device("") == "" and counters.see_device("  ") == ""
    assert counters.peek()["devices"] == 0


def test_the_digest_post_compares_with_the_stored_yesterday() -> None:
    trees: list = []
    counters = digest.Counters(today=lambda: "2026-09-06")
    counters.bump("pushes")
    counters.take()
    counters.bump("pushes")
    counters.bump("pushes")
    daily = digest.DailyDigest(log=lambda *a: trees.append(a), snapshot=dict, counters=counters, started_at=0.0)
    daily.fire(datetime(2026, 9, 7, 0, 0, tzinfo=digest.DIGEST_ZONE))
    assert dict(trees[0][1])["Pushes"] == "2 (+1)"


def test_fire_logs_one_digest_for_the_day_that_ended_and_resets_the_counts() -> None:
    trees: list[tuple[str, list, str]] = []
    counters = digest.Counters()
    counters.bump("pushes")
    daily = digest.DailyDigest(
        log=lambda title, items, emoji: trees.append((title, items, emoji)),
        snapshot=lambda: {"revision": 7, "history": 7, "db_bytes": 1024},
        counters=counters,
        started_at=0.0,
    )
    daily.fire(datetime(2026, 9, 6, 0, 0, tzinfo=digest.DIGEST_ZONE))
    assert len(trees) == 1
    title, items, _ = trees[0]
    assert title == "Daily Digest"
    assert dict(items)["Day"] == "2026-09-05", "the day that just ended, not the one starting"
    assert dict(items)["Pushes"] == "1"
    assert counters.peek()["pushes"] == 0


def test_fire_survives_a_store_that_cannot_be_read() -> None:
    trees: list = []

    def broken() -> dict:
        raise RuntimeError("locked")

    daily = digest.DailyDigest(log=lambda *args: trees.append(args), snapshot=broken, counters=digest.Counters())
    daily.fire(datetime(2026, 9, 6, 0, 0, tzinfo=digest.DIGEST_ZONE))
    assert len(trees) == 1
    assert any(key == "Store" and "locked" in str(value) for key, value in trees[0][1])


def test_fire_never_raises_when_the_log_itself_does() -> None:
    def boom(*args) -> None:
        raise RuntimeError("webhook gone")

    daily = digest.DailyDigest(log=boom, snapshot=dict, counters=digest.Counters())
    daily.fire(datetime(2026, 9, 6, 0, 0, tzinfo=digest.DIGEST_ZONE))


# --- the day survives a restart ---------------------------------------------------


def test_counts_are_saved_and_a_new_process_picks_the_day_back_up(tmp_path) -> None:
    path = str(tmp_path / "digest.json")
    first = digest.Counters(path=path, today=lambda: "2026-12-03")
    first.bump("pushes")
    first.bump("pushes")
    first.bump("conflicts")
    second = digest.Counters(path=path, today=lambda: "2026-12-03")
    assert second.day == "2026-12-03"
    assert second.peek()["pushes"] == 2 and second.peek()["conflicts"] == 1


def test_take_saves_the_empty_day_so_a_restart_does_not_repost_it(tmp_path) -> None:
    path = str(tmp_path / "digest.json")
    first = digest.Counters(path=path, today=lambda: "2026-12-04")
    first.bump("pulls")
    first.take()
    again = digest.Counters(path=path, today=lambda: "2026-12-04")
    assert again.peek()["pulls"] == 0 and again.day == "2026-12-04"


def test_an_unreadable_state_file_starts_fresh_instead_of_failing(tmp_path) -> None:
    path = tmp_path / "digest.json"
    path.write_text("{not json")
    counters = digest.Counters(path=str(path), today=lambda: "2026-12-03")
    assert counters.peek()["pushes"] == 0
    counters.bump("pushes")  # and it can write again
    assert json.loads(path.read_text())["counts"]["pushes"] == 1


def test_no_state_file_means_memory_only(tmp_path, monkeypatch) -> None:
    monkeypatch.delenv("PSNPPP_STATE_FILE", raising=False)
    counters = digest.Counters(today=lambda: "2026-12-03")
    counters.bump("pushes")
    assert list(tmp_path.iterdir()) == []


def test_the_state_file_is_private(tmp_path) -> None:
    path = tmp_path / "digest.json"
    digest.Counters(path=str(path), today=lambda: "2026-12-03").bump("pushes")
    assert (path.stat().st_mode & 0o777) == 0o600


def test_a_day_missed_while_down_is_posted_on_start(tmp_path) -> None:
    path = str(tmp_path / "digest.json")
    old = digest.Counters(path=path, today=lambda: "2026-12-01")
    old.bump("pushes")
    trees: list = []
    counters = digest.Counters(path=path, today=lambda: "2026-12-03")
    daily = digest.DailyDigest(log=lambda *args: trees.append(args), snapshot=dict, counters=counters, started_at=0.0)
    daily.catch_up()
    assert len(trees) == 1
    assert dict(trees[0][1])["Day"] == "2026-12-01" and dict(trees[0][1])["Pushes"] == "1"
    assert counters.day == "2026-12-03" and counters.peek()["pushes"] == 0
    daily.catch_up()
    assert len(trees) == 1, "posted once"


def test_catching_up_on_the_same_day_posts_nothing(tmp_path) -> None:
    path = str(tmp_path / "digest.json")
    digest.Counters(path=path, today=lambda: "2026-12-03").bump("pushes")
    trees: list = []
    daily = digest.DailyDigest(
        log=lambda *args: trees.append(args),
        snapshot=dict,
        counters=digest.Counters(path=path, today=lambda: "2026-12-03"),
    )
    daily.catch_up()
    assert trees == []
