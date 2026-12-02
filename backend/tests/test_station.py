import math
import time

import pytest

from backend.app.main import DEMO_FENCE, InactivityRequest, Station, local_distance_m, validate_packet


def packet(seq=1, fix_seq=1, lat=42.8746, lon=74.5698, gps_valid=True):
    return {"schema_version": 1, "device_id": "TAG-01", "boot_id": "boot-a", "seq": seq, "uptime_ms": seq * 200,
            "gps": {"valid": gps_valid, "fix_seq": fix_seq if gps_valid else None,
                    "lat": lat if gps_valid else None, "lon": lon if gps_valid else None,
                    "hdop": 1.3 if gps_valid else None, "age_ms": 100 if gps_valid else None},
            "imu": {"valid": True, "accel_mps2": [0, 0, 9.81], "gyro_dps": [0, 0, 0], "roll_deg": 0, "pitch_deg": 0},
            "battery_pct": None}


def test_rejects_invalid_sensor_data():
    bad = packet()
    bad["imu"]["accel_mps2"][0] = math.nan
    with pytest.raises(ValueError):
        validate_packet(bad)
    bad = packet(lat=91)
    with pytest.raises(ValueError):
        validate_packet(bad)
    bad = packet()
    bad["gps"]["age_ms"] = -1
    with pytest.raises(ValueError):
        validate_packet(bad)


@pytest.mark.parametrize(
    ("section", "field", "value"),
    [
        ("gps", "age_ms", True),
        ("gps", "hdop", True),
        ("imu", "roll_deg", True),
        ("imu", "pitch_deg", False),
        ("imu", "accel_mps2", [0, True, 9.81]),
        ("imu", "gyro_dps", [0, 0, False]),
    ],
)
def test_rejects_boolean_values_in_numeric_sensor_fields(section, field, value):
    frame = packet()
    frame[section][field] = value
    with pytest.raises(ValueError):
        validate_packet(frame)


def test_deduplicates_http_reads_and_fixes():
    s = Station()
    assert s.ingest(packet())
    assert not s.ingest(packet())
    assert s.ingest(packet(seq=2, fix_seq=1))
    assert len(s.route) == 1
    assert s.ingest(packet(seq=3, fix_seq=2))
    assert len(s.route) == 2


def test_boundary_alert_requires_two_distinct_fixes_and_recovers():
    s = Station()
    s.gps_fence = DEMO_FENCE.copy()
    s.ingest(packet())
    outside = s.fence["lat"] + 130 / 111132
    s.ingest(packet(seq=2, fix_seq=2, lat=outside))
    assert not s.is_outside
    s.ingest(packet(seq=3, fix_seq=2, lat=outside))
    assert not s.is_outside
    s.ingest(packet(seq=4, fix_seq=3, lat=outside))
    assert s.is_outside
    assert [e["type"] for e in s.events] == ["boundary"]
    s.ingest(packet(seq=5, fix_seq=4, lat=outside))
    assert len(s.events) == 1
    s.ingest(packet(seq=6, fix_seq=5))
    assert s.is_outside
    s.ingest(packet(seq=7, fix_seq=6))
    assert not s.is_outside
    assert [e["type"] for e in s.events] == ["return", "boundary"]


def test_no_fix_does_not_change_boundary_or_last_position():
    s = Station()
    s.ingest(packet())
    last = s.last_position.copy()
    s.ingest(packet(seq=2, gps_valid=False))
    assert s.last_position == last
    assert len(s.route) == 1
    assert not s.is_outside


def test_mode_change_isolates_sessions_and_offline_age():
    s = Station()
    s.ingest(packet())
    s.last_at = time.monotonic() - 6
    assert s.status() == "offline"
    old_session = s.session_id
    s.reset("simulation")
    assert s.session_id != old_session
    assert s.status() == "disconnected"
    assert s.latest is None and not s.route and not s.events


def test_gps_is_not_reported_fresh_when_link_is_offline():
    s = Station()
    s.ingest(packet())
    assert s.state()["gps_status"] == "fix"
    s.last_at = time.monotonic() - 6
    assert s.state()["gps_status"] == "stale"


def test_projection_is_in_metres():
    assert local_distance_m(42.8746 + 100 / 111132, 74.5698, 42.8746, 74.5698) == pytest.approx(100, abs=.02)


def test_activity_alert_is_debounced_and_explainable():
    s = Station()
    for i in range(1, 8):
        p = packet(seq=i, fix_seq=i)
        p["imu"]["accel_mps2"] = [0, 0, 14.2]
        s.ingest(p)
    assert s.high_activity
    assert [e["type"] for e in s.events] == ["activity"]
    assert "Индекс движения" in s.events[0]["reason"]
    for i in range(8, 19):
        s.ingest(packet(seq=i, fix_seq=i))
    assert not s.high_activity
    assert len(s.events) == 1


@pytest.mark.parametrize("interruption", ["invalid", "poor", "no_quality", "aged", "link"])
def test_geofence_breaks_on_invalid_or_stale_measurement(interruption):
    station = Station()
    station.gps_fence = DEMO_FENCE.copy()
    lat = DEMO_FENCE["lat"] + 150 / 111132
    station.ingest(packet(lat=lat))
    if interruption == "link":
        station.last_at -= 2.5
        assert station.state()["gps_status"] == "stale"
    else:
        bad = packet(seq=2, fix_seq=2, lat=lat, gps_valid=interruption != "invalid")
        if interruption in {"poor", "no_quality"}:
            bad["gps"]["hdop"] = 6.0 if interruption == "poor" else None
        if interruption == "aged":
            bad["gps"]["age_ms"] = 5500
        station.ingest(bad)
        expected = {"invalid": "no_fix", "poor": "poor", "no_quality": "no_quality", "aged": "stale"}[interruption]
        assert station.state()["gps_status"] == expected
        assert len(station.route) == 1
    station.ingest(packet(seq=3, fix_seq=3, lat=lat))
    assert not station.is_outside
    station.ingest(packet(seq=4, fix_seq=4, lat=lat))
    assert station.is_outside


def test_replayed_fix_ages_even_if_firmware_keeps_reporting_zero_age(monkeypatch):
    now = 10.0
    monkeypatch.setattr(time, "monotonic", lambda: now)
    station = Station()
    for i in range(1, 8):
        now += 1
        frame = packet(seq=i, fix_seq=1)
        frame["gps"]["age_ms"] = 0
        station.ingest(frame)
    assert station.status() == "live"
    assert station.state()["gps_status"] == "stale"
    assert len(station.route) == 1


def test_watchdog_emits_one_loss_and_recovers_on_new_boot(monkeypatch):
    now = 10.0
    monkeypatch.setattr(time, "monotonic", lambda: now)
    station = Station()
    station.ingest(packet(seq=42))
    now += 6
    station.state()
    station.state()
    assert [e["type"] for e in station.events] == ["offline"]
    assert not station.ingest(packet(seq=42))
    new = packet(seq=1)
    new["boot_id"] = "boot-b"
    assert station.ingest(new)
    assert [e["type"] for e in station.events] == ["recovered", "offline"]
    assert station.events[0]["evidence"]["gap_ms"] == 6000
    assert station.status() == "live"


def test_demo_inactivity_preserves_field_threshold(monkeypatch):
    now = 10.0
    monkeypatch.setattr(time, "monotonic", lambda: now)
    station = Station()
    station.inactivity = InactivityRequest(field_seconds=900, motion_threshold=.22, demo=True)
    for i in range(10):
        now += 1
        station.ingest(packet(seq=i+1, fix_seq=i+1))
    assert station.inactivity.field_seconds == 900
    event = station.events[0]
    assert event["type"] == "inactivity" and event["evidence"]["limit_s"] == 8
    assert event["evidence"]["demo"]
    moving = packet(seq=11, fix_seq=11)
    moving["imu"]["accel_mps2"] = [0, 0, 13]
    station.ingest(moving)
    assert station.events[0]["type"] == "motion_recovered"


def test_hardware_and_simulation_have_independent_fences():
    station = Station()
    assert station.fence is None
    station.gps_fence = {"lat": 42, "lon": 74, "radius_m": 50}
    station.reset("simulation")
    assert station.fence == DEMO_FENCE
    station.reset("wifi")
    assert station.fence["radius_m"] == 50
