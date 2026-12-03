"""
PSNP++ - Sync Failure Alarm
===========================

One device failing three times is its own connection or its own browser; two
devices failing within the hour is the sidecar or the site. This watches the
fault trees the userscript posts and the server's own 5xx answers, and puts
one 🚨 tree in the log when it looks like the second, at most once every few
hours. It never pings anyone.

Author:  Trippixn
Website: trippixn.com/psnppp
Server:  discord.gg/syria
"""

from __future__ import annotations

import threading
import time
from collections import Counter, deque
from typing import Any, Callable

# =============================================================================
# Constants
# =============================================================================

WINDOW_S = 3600.0
MIN_FAILURES = 3
MIN_DEVICES = 2
COOLDOWN_S = 3 * 3600.0


# =============================================================================
# Alarm
# =============================================================================


class FailureAlarm:
    """Remembers the last hour of sync failures. ``now`` is injectable for tests."""

    def __init__(self, now: Callable[[], float] = time.monotonic) -> None:
        self._now = now
        self._lock = threading.Lock()
        self._failures: deque[tuple[float, str, str]] = deque()
        self._last_alarm: float | None = None

    def record(self, device: str, kind: str) -> list[tuple[str, Any]] | None:
        """Note one failure. Returns the alarm's rows when it should fire, else None."""
        with self._lock:
            now = self._now()
            self._failures.append((now, device or "?", kind or "?"))
            while self._failures and now - self._failures[0][0] > WINDOW_S:
                self._failures.popleft()
            if self._last_alarm is not None and now - self._last_alarm < COOLDOWN_S:
                return None
            devices = {device for _, device, _ in self._failures}
            if len(self._failures) < MIN_FAILURES or len(devices) < MIN_DEVICES:
                return None
            self._last_alarm = now
            kinds = Counter(kind for _, _, kind in self._failures)
            return [
                ("Failures", f"{len(self._failures)} in the last hour"),
                ("Devices", len(devices)),
                ("Kinds", ", ".join(f"{kind}×{count}" for kind, count in kinds.most_common())),
                ("Next Alarm", f"not before {COOLDOWN_S / 3600:.0f} h"),
            ]
