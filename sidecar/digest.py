"""
PSNP++ - Daily Digest
=====================

One tree a day, at midnight Eastern: which devices synced (new or returning),
what the day did against yesterday, where the store stands and how big it has
grown. A quiet "still alive" for a service whose other
lines only appear when something happens.

The day's counts are saved to a small JSON file (PSNPPP_STATE_FILE) after
every change, so a restart keeps the day, and a day that ended while the
service was down is posted as soon as it is back (2026-12-03). Unset means
memory only, as the tests run, and the digest then carries the uptime, which
says what a restart cost. Eastern because that is the day the userscript's own daily backup keeps
(backup.mjs, easternDay), so the two calendars agree.

Author:  Trippixn
Website: trippixn.com/psnppp
Server:  discord.gg/syria
"""

from __future__ import annotations

import hashlib
import json
import os
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Callable
from zoneinfo import ZoneInfo

# =============================================================================
# Constants
# =============================================================================

DIGEST_ZONE = ZoneInfo("America/New_York")

# What the day is counted in. A name outside this set is ignored by `bump`
# rather than raised: the counters are touched from request handlers, and a
# typo there must not turn a sync into a 500.
COUNTED = ("pushes", "pulls", "conflicts", "logs", "rejected", "faults", "errors")


# =============================================================================
# Helpers
# =============================================================================


def _hash(text: str) -> str:
    """A device label is never kept as itself: the state file holds this."""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def today_eastern() -> str:
    return datetime.now(DIGEST_ZONE).date().isoformat()


# =============================================================================
# Counters
# =============================================================================


class Counters:
    """Thread-safe tallies of the day's work, saved to disk. `take` returns them and resets.

    Besides the plain counts it knows which devices synced today and which it
    has met before (by hashed label), and keeps the last finished day's totals
    for the digest's change-vs-yesterday.
    """

    def __init__(self, path: str | None = None, today: Callable[[], str] = today_eastern) -> None:
        self._lock = threading.Lock()
        self._path = os.getenv("PSNPPP_STATE_FILE", "") if path is None else path
        self._today = today
        self._counts: dict[str, int] = dict.fromkeys(COUNTED, 0)
        self._day = today()
        self._devices: list[str] = []
        self._new_devices = 0
        self._seen: dict[str, dict[str, Any]] = {}
        self._yesterday: dict[str, int] = {}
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

    def see_device(self, label: str) -> str:
        """Note that a device synced today; 'new', 'returning, seen N days' or '' for no label."""
        label = str(label).strip()
        if not label:
            return ""
        key = _hash(label)
        with self._lock:
            seen = self._seen.get(key)
            if seen is None:
                seen = self._seen[key] = {"first": self._day, "last": self._day, "days": 1}
                self._new_devices += 1
            elif seen["last"] != self._day:
                seen["last"] = self._day
                seen["days"] += 1
            if key not in self._devices:
                self._devices.append(key)
            self._save()
            return "new" if seen["first"] == self._day else f"returning, seen {seen['days']} days"

    def yesterday(self) -> dict[str, int]:
        with self._lock:
            return dict(self._yesterday)

    def _totals(self) -> dict[str, int]:
        devices = len(self._devices)
        return {
            **self._counts,
            "devices": devices,
            "new_devices": self._new_devices,
            "returning_devices": devices - self._new_devices,
        }

    def peek(self) -> dict[str, int]:
        with self._lock:
            return self._totals()

    def take(self) -> dict[str, int]:
        """The day's totals, which become 'yesterday'; the next day starts empty."""
        with self._lock:
            snapshot = self._totals()
            self._yesterday = snapshot
            for name in self._counts:
                self._counts[name] = 0
            self._devices = []
            self._new_devices = 0
            self._day = self._today()
            self._save()
        return dict(snapshot)

    def _load(self) -> None:
        if not self._path or not os.path.exists(self._path):
            return
        try:
            with open(self._path, encoding="utf-8") as handle:
                saved = json.load(handle)
            day = str(saved["day"])
            counts = {name: int(saved["counts"].get(name, 0)) for name in self._counts}
            devices = [str(item) for item in saved.get("devices", [])]
            new_devices = int(saved.get("new_devices", 0))
            seen = {str(k): dict(v) for k, v in saved.get("seen", {}).items()}
            yesterday = {str(k): int(v) for k, v in saved.get("yesterday", {}).items()}
        except Exception as error:
            print(f"[digest] state file unreadable, starting fresh: {error!r}", flush=True)
            return
        self._day, self._counts, self._devices = day, counts, devices
        self._new_devices, self._seen, self._yesterday = new_devices, seen, yesterday

    def _save(self) -> None:
        """Called under the lock. A failed write costs the restart-proofing, never the request."""
        if not self._path:
            return
        state = {
            "day": self._day,
            "counts": self._counts,
            "devices": self._devices,
            "new_devices": self._new_devices,
            "seen": self._seen,
            "yesterday": self._yesterday,
        }
        try:
            temp = f"{self._path}.tmp"
            with open(temp, "w", encoding="utf-8") as handle:
                json.dump(state, handle, separators=(",", ":"))
            os.chmod(temp, 0o600)
            os.replace(temp, self._path)
        except Exception as error:
            print(f"[digest] state save failed: {error!r}", flush=True)


# =============================================================================
# Formatting
# =============================================================================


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
    if count < 1024**2:
        return f"{count / 1024:.1f} KB"
    return f"{count / 1024**2:.1f} MB"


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


def with_change(now: int, before: int | None) -> str:
    """'12 (+3)' against yesterday; the bare number when there is no yesterday."""
    if before is None:
        return str(now)
    change = now - before
    return f"{now} ({'+' if change >= 0 else ''}{change})"


def render_digest(
    day: str,
    counts: dict[str, int],
    snapshot: dict[str, Any],
    uptime_s: float,
    before: dict[str, int] | None = None,
) -> tuple[str, list[tuple[str, Any]], str]:
    """The digest as (title, rows, emoji), in the order a reader wants them.

    `before` is yesterday's totals; the main counts show their change against it.
    """
    before = before or {}

    def row(label: str, key: str) -> tuple[str, str]:
        return label, with_change(counts.get(key, 0), before.get(key))

    items: list[tuple[str, Any]] = [
        ("Day", day),
        row("Devices", "devices"),
        ("New Devices", counts.get("new_devices", 0)),
        ("Returning Devices", counts.get("returning_devices", 0)),
        row("Pushes", "pushes"),
        row("Pulls", "pulls"),
        row("Conflicts", "conflicts"),
        row("Faults", "faults"),
        row("Errors", "errors"),
        ("Keys Rejected", counts.get("rejected", 0)),
        ("Revision", snapshot.get("revision", 0)),
        ("Revisions Held", snapshot.get("history", 0)),
        ("Database", format_bytes(snapshot.get("db_bytes", 0))),
        ("Uptime", format_duration(uptime_s)),
    ]
    return "Daily Digest", items, "📊"


# =============================================================================
# Digest
# =============================================================================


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
        before = self._counters.yesterday()
        counts = self._counters.take()
        try:
            snapshot = self._snapshot()
        except Exception as error:
            snapshot = {"error": repr(error)}
        title, items, emoji = render_digest(day, counts, snapshot, time.time() - self._started_at, before)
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
