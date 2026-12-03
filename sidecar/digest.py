"""
PSNP++ - Daily Digest
=====================

One tree a day, at midnight Eastern: where the store stands, what the day did,
and how big it has grown. A quiet "still alive" for a service whose other
lines only appear when something happens.

The day's counts are saved to a small JSON file (PSNPPP_STATE_FILE) after
every change, so a restart keeps the day, and a day that ended while the
service was down is posted as soon as it is back (2026-12-03). Unset means
memory only, as the tests run, and the digest then carries the uptime, which
says what a restart cost. Eastern because that is the day the userscript's own daily backup keeps
(backup.mjs, easternDay), so the two calendars agree.

Author: Trippixn
Server: discord.gg/syria
"""

from __future__ import annotations

import json
import os
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Callable
from zoneinfo import ZoneInfo

DIGEST_ZONE = ZoneInfo("America/New_York")

# What the day is counted in. A name outside this set is ignored by `bump`
# rather than raised: the counters are touched from request handlers, and a
# typo there must not turn a sync into a 500.
COUNTED = ("pushes", "pulls", "conflicts", "logs", "rejected")


def today_eastern() -> str:
    return datetime.now(DIGEST_ZONE).date().isoformat()


class Counters:
    """Thread-safe tallies of the day's work, saved to disk. `take` returns them and resets."""

    def __init__(self, path: str | None = None, today: Callable[[], str] = today_eastern) -> None:
        self._lock = threading.Lock()
        self._path = os.getenv("PSNPPP_STATE_FILE", "") if path is None else path
        self._today = today
        self._counts: dict[str, int] = dict.fromkeys(COUNTED, 0)
        self._day = today()
        self._load()

    @property
    def day(self) -> str:
        """The Eastern day the tallies belong to; older than today after a restart that skipped midnight."""
        return self._day

    def is_stale(self) -> bool:
        """Is the saved day over, with its digest still unposted?"""
        return self._day < self._today()

    def bump(self, name: str) -> None:
        if name not in self._counts:
            return
        with self._lock:
            self._counts[name] += 1
            self._save()

    def peek(self) -> dict[str, int]:
        with self._lock:
            return dict(self._counts)

    def take(self) -> dict[str, int]:
        with self._lock:
            snapshot = dict(self._counts)
            for name in self._counts:
                self._counts[name] = 0
            self._day = self._today()
            self._save()
        return snapshot

    def _load(self) -> None:
        if not self._path or not os.path.exists(self._path):
            return
        try:
            with open(self._path, encoding="utf-8") as handle:
                saved = json.load(handle)
            self._day = str(saved["day"])
            for name in self._counts:
                self._counts[name] = int(saved["counts"].get(name, 0))
        except Exception as error:
            print(f"[digest] state file unreadable, starting fresh: {error!r}", flush=True)

    def _save(self) -> None:
        """Called under the lock. A failed write costs the restart-proofing, never the request."""
        if not self._path:
            return
        try:
            temp = f"{self._path}.tmp"
            with open(temp, "w", encoding="utf-8") as handle:
                json.dump({"day": self._day, "counts": self._counts}, handle, separators=(",", ":"))
            os.chmod(temp, 0o600)
            os.replace(temp, self._path)
        except Exception as error:
            print(f"[digest] state save failed: {error!r}", flush=True)


def next_midnight(now: datetime, zone: ZoneInfo = DIGEST_ZONE) -> datetime:
    """The next local midnight strictly after `now`.

    Built from tomorrow's DATE rather than by adding 24 hours, so the digest
    lands at 00:00 on the day the clocks change too, instead of at 23:00 or
    01:00.
    """
    local = now.astimezone(zone)
    tomorrow = local.date() + timedelta(days=1)
    return datetime(tomorrow.year, tomorrow.month, tomorrow.day, tzinfo=zone)


def format_bytes(count: int) -> str:
    """'812 B', '143.4 KB', '2.4 MB'."""
    count = max(0, int(count))
    if count < 1024:
        return f"{count} B"
    if count < 1024 ** 2:
        return f"{count / 1024:.1f} KB"
    return f"{count / 1024 ** 2:.1f} MB"


def format_duration(seconds: float) -> str:
    """'3d 4h', '5h 20m', '42m' — the shape the site's uptimes use."""
    total = max(0, int(seconds))
    days, rest = divmod(total, 86_400)
    hours, rest = divmod(rest, 3_600)
    minutes = rest // 60
    if days:
        return f"{days}d {hours}h"
    if hours:
        return f"{hours}h {minutes}m"
    return f"{minutes}m"


def render_digest(
    day: str, counts: dict[str, int], snapshot: dict[str, Any], uptime_s: float
) -> tuple[str, list[tuple[str, Any]], str]:
    """The digest as (title, rows, emoji), in the order a reader wants them."""
    items: list[tuple[str, Any]] = [
        ("Day", day),
        ("Revision", snapshot.get("revision", 0)),
        ("Pushes", counts.get("pushes", 0)),
        ("Pulls", counts.get("pulls", 0)),
        ("Conflicts", counts.get("conflicts", 0)),
        ("Log Lines", counts.get("logs", 0)),
        ("Keys Rejected", counts.get("rejected", 0)),
        ("Revisions Held", snapshot.get("history", 0)),
        ("Database", format_bytes(snapshot.get("db_bytes", 0))),
        ("Uptime", format_duration(uptime_s)),
    ]
    return "Daily Digest", items, "📊"


class DailyDigest:
    """Fires one digest at each local midnight, on a daemon thread.

    `now` is injected so the schedule is testable without a clock, and `fire`
    is public so one digest can be produced on demand.
    """

    def __init__(
        self,
        log: Callable[..., None],
        snapshot: Callable[[], dict[str, Any]],
        counters: Counters,
        *,
        started_at: float | None = None,
        now: Callable[[], datetime] | None = None,
        zone: ZoneInfo = DIGEST_ZONE,
    ) -> None:
        self._log = log
        self._snapshot = snapshot
        self._counters = counters
        self._started_at = time.time() if started_at is None else started_at
        self._now = now or (lambda: datetime.now(timezone.utc))
        self._zone = zone
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def fire(self, at: datetime, day: str | None = None) -> None:
        """One digest for the day that ended at `at`, a local midnight.

        `day` names the day outright, for a catch-up whose midnight is long gone.

        Never raises: this runs on its own thread, where an exception would
        end the schedule silently rather than surface anywhere.
        """
        day = day or (at.astimezone(self._zone) - timedelta(days=1)).date().isoformat()
        counts = self._counters.take()
        try:
            snapshot = self._snapshot()
        except Exception as error:
            snapshot = {"error": repr(error)}
        title, items, emoji = render_digest(day, counts, snapshot, time.time() - self._started_at)
        if "error" in snapshot:
            items.append(("Store", f"unreadable: {snapshot['error']}"))
        try:
            self._log(title, items, emoji)
        except Exception:
            pass

    def catch_up(self) -> None:
        """Post a saved day that ended while the service was down. Never raises."""
        try:
            if self._counters.is_stale():
                self.fire(self._now(), day=self._counters.day)
        except Exception as error:
            print(f"[digest] catch-up failed: {error!r}", flush=True)

    def start(self) -> None:
        if self._thread is not None and self._thread.is_alive():
            return
        self.catch_up()
        # daemon: the digest must never hold up interpreter shutdown.
        self._thread = threading.Thread(target=self._run, name="psnppp-digest", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()

    def _run(self) -> None:
        while not self._stop.is_set():
            target = next_midnight(self._now(), self._zone)
            seconds = (target - self._now()).total_seconds()
            if self._stop.wait(timeout=max(1.0, seconds)):
                return
            self.fire(target)
