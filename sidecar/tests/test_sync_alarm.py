"""The sync-failure alarm as the app wires it: fault trees and 5xx answers in, one plain tree out."""

from __future__ import annotations

import pytest

import alarm
import app as application
from conftest import AUTH, BASE


class Recorder:
    enabled = False

    def __init__(self) -> None:
        self.trees: list[tuple[str, list, str]] = []

    def log(self, title, items, emoji="📦") -> None:
        self.trees.append((title, list(items), emoji))


@pytest.fixture()
def recorder(monkeypatch):
    rec = Recorder()
    monkeypatch.setattr(application, "TREE_LOG", rec)
    monkeypatch.setattr(application, "SYNC_ALARM", alarm.FailureAlarm())
    return rec


def _fault(client, device: str, title: str = "Sync Failed") -> None:
    client.post(f"{BASE}/log", json={"title": title, "emoji": "❌", "items": [["Device", device]]}, headers=AUTH)


def _alarms(recorder) -> list:
    return [tree for tree in recorder.trees if tree[0].startswith("Syncs Failing")]


def test_faults_from_several_devices_put_one_plain_alarm_tree_in_the_log(client, recorder) -> None:
    for device in ("laptop", "phone", "phone", "tablet"):
        _fault(client, device)
    alarms = _alarms(recorder)
    assert len(alarms) == 1 and alarms[0][2] == "🚨"
    assert dict(alarms[0][1])["Devices"] == 2


def test_one_device_failing_again_and_again_raises_no_alarm(client, recorder) -> None:
    for _ in range(6):
        _fault(client, "laptop")
    assert _alarms(recorder) == []


def test_a_routine_tree_is_not_a_failure(client, recorder) -> None:
    for device in ("laptop", "phone", "tablet"):
        client.post(
            f"{BASE}/log", json={"title": "Game Added", "emoji": "➕", "items": [["Device", device]]}, headers=AUTH
        )
    assert _alarms(recorder) == []


def test_server_errors_from_different_clients_count_as_failures(client, recorder, monkeypatch) -> None:
    def boom(*args, **kwargs):
        raise RuntimeError("db gone")

    monkeypatch.setattr(application, "_read_document", boom)
    for address in ("10.0.0.1", "10.0.0.2", "10.0.0.2"):
        client.get(f"{BASE}/state", headers={**AUTH, "X-Real-IP": address})
    assert len(_alarms(recorder)) == 1


def test_an_alarm_that_breaks_never_fails_the_log_request(client, recorder, monkeypatch) -> None:
    class Broken:
        def record(self, *args):
            raise RuntimeError("alarm bug")

    monkeypatch.setattr(application, "SYNC_ALARM", Broken())
    response = client.post(f"{BASE}/log", json={"title": "X", "emoji": "❌", "items": []}, headers=AUTH)
    assert response.status_code == 200
