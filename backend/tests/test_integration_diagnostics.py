import asyncio
import json
import queue
import time

import pytest
from fastapi.testclient import TestClient

from backend.app import main
from test_station import packet

REPORT = {"bytes":1510, "passed":14, "failed":1, "baud":9600, "byte_age_ms":6,
          "sentence_age_ms":8, "satellites_used":0, "imu_address":104,
          "oled_address":60, "display_enabled":True, "lines":["$GNGGA,,,,,,0,00,,,,,,,,*78"]}


def test_serial_optional_reports_do_not_interrupt_telemetry(monkeypatch, tmp_path):
    feed = queue.Queue()

    class Port:
        def __init__(self, name, baud, timeout):
            assert name == "COM77" and baud == 115200

        def read_until(self, delimiter, size):
            try:
                return feed.get(timeout=.05)
            except queue.Empty:
                return b""

        def close(self):
            pass

    tracker = main.Station()
    tracker.reset("serial", port="COM77")
    monkeypatch.setattr(main, "station", tracker)
    monkeypatch.setattr(main, "DB_PATH", tmp_path/"serial.sqlite")
    monkeypatch.setattr(main.serial, "Serial", Port)
    feed.put(b"#DIAG broken\n")
    feed.put(b"#DIAG " + json.dumps(REPORT).encode() + b"\n")
    feed.put(json.dumps(packet()).encode()+b"\n")
    with TestClient(main.app, base_url="http://localhost") as client:
        deadline = time.monotonic()+3
        while tracker.latest is None and time.monotonic()<deadline:
            time.sleep(.02)
        assert client.get("/api/state").json()["status"] == "live"
        assert client.get("/api/diagnostics").json()["report"]["lines"] == REPORT["lines"]
        assert "#DIAG" not in client.get("/api/history").text
        tracker.diagnostics_at -= 6
        assert client.get("/api/diagnostics").json()["report"] is None
        client.post("/api/source",json={"mode":"simulation"})
        assert client.get("/api/diagnostics").json()["report"] is None


@pytest.mark.parametrize("supports", [True,False])
def test_wifi_diagnostics_does_not_change_telemetry(monkeypatch, supports):
    import httpx
    tracker = main.Station()
    tracker.ingest(packet(),"wifi")
    monkeypatch.setattr(main,"station",tracker)
    original_client = httpx.AsyncClient
    def respond(request):
        assert request.url.path == "/api/diagnostics"
        return httpx.Response(200,json=REPORT) if supports else httpx.Response(404)
    monkeypatch.setattr(main.httpx,"AsyncClient",lambda **kwargs:original_client(transport=httpx.MockTransport(respond),**kwargs))
    result = asyncio.run(main.diagnostics())
    assert (result["report"] is not None) == supports
    assert tracker.status() == "live"

