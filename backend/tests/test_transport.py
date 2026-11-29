import json
import threading
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from fastapi.testclient import TestClient

from backend.app import main
from test_station import packet


def test_shared_hotspot_tag_address(monkeypatch):
    monkeypatch.setenv("KOICHUGUARD_TAG_ADDRESS", "172.20.10.7")
    assert main.Station().url == "http://172.20.10.7/api/telemetry"
    monkeypatch.setenv("KOICHUGUARD_TAG_ADDRESS", "8.8.8.8")
    with pytest.raises(ValueError):
        main.Station()


def test_laptop_location_keeps_real_tag_imu_and_reports_uncertainty():
    tracker = main.Station()
    tracker.laptop_location = True
    tracker.ingest(packet(seq=1))
    tracker.ingest_laptop_fix(main.LaptopFix(
        lat=42.85, lon=74.61, accuracy_m=10000, time=datetime.now(timezone.utc),
    ))
    state = tracker.state()
    assert state["packet"]["imu"]["valid"]
    assert state["position"]["source"] == "laptop"
    assert state["position"]["lat"] == 42.85
    assert state["gps_status"] == "poor"
    assert not state["route"]
    tracker.add_event("activity", "test")
    assert tracker.events[0]["evidence"]["position"]["accuracy_m"] == 10000


def test_wifi_poller_and_websocket_device_loss_recovery(monkeypatch, tmp_path):
    tracker = main.Station()
    feed = {"online": True, "seq": 0, "boot": "mock-a"}

    class TagHandler(BaseHTTPRequestHandler):
        def do_GET(self):
            if not feed["online"]:
                self.send_error(503)
                return
            feed["seq"] += 1
            frame = packet(seq=feed["seq"], fix_seq=feed["seq"])
            frame["boot_id"] = feed["boot"]
            body = json.dumps(frame).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_args):
            pass

    tag = ThreadingHTTPServer(("127.0.0.1", 0), TagHandler)
    worker = threading.Thread(target=tag.serve_forever, daemon=True)
    worker.start()
    tracker.url = f"http://127.0.0.1:{tag.server_port}/api/telemetry"
    monkeypatch.setattr(main, "station", tracker)
    monkeypatch.setattr(main, "DB_PATH", tmp_path / "station.sqlite3")

    def until(wire, expected, timeout):
        for _ in range(round(timeout / .2)):
            state = wire.receive_json()
            if state["status"] == expected:
                return state
        raise AssertionError(f"Did not receive {expected} within {timeout}s")

    try:
        with TestClient(main.app, base_url="http://127.0.0.1") as client, client.websocket_connect("ws://127.0.0.1/ws") as wire:
            connected = until(wire, "live", 4)
            assert connected["mode"] == "wifi"
            assert connected["gps_status"] == "fix"
            assert connected["fence"] is None
            feed["online"] = False
            stale = until(wire, "stale", 4)
            assert stale["gps_status"] == "stale"
            lost = until(wire, "offline", 5)
            assert [event["type"] for event in lost["events"]] == ["offline"]
            feed.update(online=True, seq=0, boot="mock-b")
            recovered = until(wire, "live", 4)
            assert [event["type"] for event in recovered["events"]] == ["recovered", "offline"]
            event = client.get(f"/api/events/{recovered['events'][0]['id']}").json()
            assert event["evidence"]["boot_id"] == "mock-b"
    finally:
        tag.shutdown()
        tag.server_close()
        worker.join(timeout=1)
