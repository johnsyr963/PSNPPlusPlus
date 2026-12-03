"""When sync failures add up to an alarm."""

from __future__ import annotations

import alarm


class Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


def test_one_device_failing_is_not_an_alarm() -> None:
    a = alarm.FailureAlarm(now=Clock())
    assert all(a.record("laptop", "Sync Failed") is None for _ in range(5))


def test_several_devices_within_the_hour_fire_once_then_cool_down() -> None:
    clock = Clock()
    a = alarm.FailureAlarm(now=clock)
    assert a.record("laptop", "Sync Failed") is None
    assert a.record("phone", "Sync Failed") is None
    rows = a.record("phone", "Request Failed")
    assert rows is not None
    fields = dict(rows)
    assert fields["Devices"] == 2 and fields["Kinds"] == "Sync Failed×2, Request Failed×1"
    assert a.record("tablet", "Sync Failed") is None, "cooling down"

    clock.now += alarm.COOLDOWN_S + 1
    assert a.record("d4", "x") is None  # the old failures aged out of the hour
    assert a.record("d5", "x") is None
    assert a.record("d6", "x") is not None


def test_failures_older_than_the_hour_do_not_count() -> None:
    clock = Clock()
    a = alarm.FailureAlarm(now=clock)
    a.record("laptop", "x")
    a.record("phone", "x")
    clock.now += alarm.WINDOW_S + 1
    assert a.record("tablet", "x") is None


def test_a_blank_device_still_counts_as_one_unknown_device() -> None:
    a = alarm.FailureAlarm(now=Clock())
    assert all(a.record("", "x") is None for _ in range(4))
