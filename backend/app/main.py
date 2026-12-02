"""Local-first JAYLOO GUARD control station. No cloud or fabricated live data."""
from __future__ import annotations

import asyncio
import json
import math
import ipaddress
import os
import sqlite3
import subprocess
import time
import uuid
from collections import deque
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from typing import Literal

import httpx
import serial
from serial.tools import list_ports
from fastapi import FastAPI, HTTPException, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import AwareDatetime, BaseModel, Field
from .telegram_alerts import TelegramAlerts
from .vision import Calibration, Vision, detect_frame, marker_png

ROOT = Path(__file__).resolve().parents[2]
DB_PATH = Path(os.environ.get("JAYLOO_DB", ROOT / "data" / "jayloo.sqlite3"))
FRONTEND = ROOT / "frontend" / "dist"
PRIVATE_NETWORKS = tuple(ipaddress.IPv4Network(cidr) for cidr in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))


def configured_tag_url():
    address = ipaddress.IPv4Address(os.environ.get("KOICHUGUARD_TAG_ADDRESS", "192.168.4.1"))
    if not any(address in network for network in PRIVATE_NETWORKS):
        raise ValueError("KOICHUGUARD_TAG_ADDRESS must be the tag's private IPv4 address")
    return f"http://{address}/api/telemetry"


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def local_distance_m(lat: float, lon: float, center_lat: float, center_lon: float) -> float:
    north = (lat - center_lat) * 111_132.0
    delta_lon = (lon - center_lon + 180) % 360 - 180
    east = delta_lon * 111_320.0 * math.cos(math.radians(center_lat))
    return math.hypot(north, east)


def validate_packet(packet: Any) -> dict[str, Any]:
    if not isinstance(packet, dict) or packet.get("schema_version") != 1:
        raise ValueError("Unsupported telemetry schema")
    for name in ("device_id", "boot_id"):
        if not isinstance(packet.get(name), str) or not packet[name] or len(packet[name]) > 80:
            raise ValueError(f"Invalid {name}")
    for name in ("seq", "uptime_ms"):
        if not isinstance(packet.get(name), int) or isinstance(packet[name], bool) or packet[name] < 0:
            raise ValueError(f"Invalid {name}")
    gps, imu = packet.get("gps"), packet.get("imu")
    if not isinstance(gps, dict) or not isinstance(imu, dict):
        raise ValueError("Missing sensor objects")
    if not isinstance(gps.get("valid"), bool) or not isinstance(imu.get("valid"), bool):
        raise ValueError("Invalid sensor flags")
    if gps["valid"]:
        lat, lon = gps.get("lat"), gps.get("lon")
        if not all(isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x) for x in (lat, lon)):
            raise ValueError("Invalid coordinates")
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            raise ValueError("Coordinates out of range")
        if not isinstance(gps.get("fix_seq"), int) or isinstance(gps["fix_seq"], bool) or gps["fix_seq"] < 0:
            raise ValueError("Missing fix_seq")
        age = gps.get("age_ms")
        if not isinstance(age, (int, float)) or isinstance(age, bool) or not math.isfinite(age) or age < 0:
            raise ValueError("Invalid GPS age")
        hdop = gps.get("hdop")
        if hdop is not None and (not isinstance(hdop, (int, float)) or isinstance(hdop, bool) or not math.isfinite(hdop) or hdop < 0):
            raise ValueError("Invalid HDOP")
    if imu["valid"]:
        for key in ("accel_mps2", "gyro_dps"):
            values = imu.get(key)
            if not isinstance(values, list) or len(values) != 3 or not all(isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x) for x in values):
                raise ValueError(f"Invalid {key}")
        for key in ("roll_deg", "pitch_deg"):
            value = imu.get(key)
            if not isinstance(value, (int, float)) or isinstance(value, bool) or not math.isfinite(value):
                raise ValueError(f"Invalid {key}")
    json.dumps(packet, allow_nan=False)
    return packet


class SourceRequest(BaseModel):
    mode: str
    url: str | None = None
    port: str | None = None


class FenceRequest(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    radius_m: float = Field(ge=20, le=10000)


class LaptopFix(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    accuracy_m: float = Field(gt=0, le=1_000_000)
    time: AwareDatetime


class ScenarioRequest(BaseModel):
    scenario: str


class IndoorFenceRequest(BaseModel):
    x_m: float = Field(ge=0, le=30)
    y_m: float = Field(ge=0, le=30)
    radius_m: float = Field(ge=0.08, le=30)


class InactivityRequest(BaseModel):
    field_seconds: float = Field(ge=60, le=86400)
    motion_threshold: float = Field(gt=0, le=2)
    demo: bool = False


class HardwareDiagnostics(BaseModel):
    bytes: int = Field(ge=0)
    passed: int = Field(ge=0)
    failed: int = Field(ge=0)
    baud: int = Field(gt=0)
    byte_age_ms: int | None = Field(default=None, ge=0)
    sentence_age_ms: int | None = Field(default=None, ge=0)
    satellites_used: int | None = Field(default=None, ge=0)
    imu_address: int = Field(ge=0, le=127)
    oled_address: int = Field(ge=0, le=127)
    display_enabled: bool
    lines: list[str] = Field(max_length=8)


DEMO_ORIGIN = {"lat": 42.8746, "lon": 74.5698}
DEMO_FENCE = {**DEMO_ORIGIN, "radius_m": 80.0}


class Boundary:
    def __init__(self, buffer_m: float, confirmations: int, dwell_s: float = 0):
        self.buffer_m = buffer_m
        self.confirmations = confirmations
        self.dwell_s = dwell_s
        self.outside = False
        self.interrupt()

    def interrupt(self):
        self.count = 0
        self.direction = None
        self.since = None

    def observe(self, distance: float, radius: float, now: float):
        direction = True if distance > radius + self.buffer_m else False if distance < radius - self.buffer_m else None
        if direction is None or direction == self.outside:
            self.interrupt()
            return None
        if self.direction != direction:
            self.interrupt()
            self.direction, self.since = direction, now
        self.count += 1
        if self.count < self.confirmations or now - self.since < self.dwell_s:
            return None
        self.outside = direction
        result = "boundary" if direction else "return"
        self.interrupt()
        return result


class Station:
    def __init__(self) -> None:
        self.mode = "wifi"
        self.session_id = uuid.uuid4().hex[:12]
        self.url = configured_tag_url()
        self.serial_port = "COM3"
        self.latest: dict[str, Any] | None = None
        self.last_at: float | None = None
        self.last_key: tuple[str, str, int] | None = None
        self.last_fix: tuple[str, str, int] | None = None
        self.last_position: dict[str, Any] | None = None
        self.laptop_location = os.name == "nt" and os.environ.get("KOICHUGUARD_LAPTOP_LOCATION") == "1"
        self.laptop_fix: LaptopFix | None = None
        self.position_at = None
        self.gps_fence = None
        self.sim_fence = DEMO_FENCE.copy()
        self.indoor_fence = None
        self.gps_boundary = Boundary(8, 2)
        self.indoor_boundary = Boundary(0.04, 3, 0.4)
        self.vision = Vision()
        self.indoor_route = deque(maxlen=180)
        self.fix_at = None
        self.fix_confirmed = False
        self.connection_lost = False
        self.inactivity = InactivityRequest(field_seconds=900, motion_threshold=0.22)
        self.still_since = None
        self.inactivity_active = False
        self.activity_count = 0
        self.activity_clear_count = 0
        self.high_activity = False
        self.events: deque[dict[str, Any]] = deque(maxlen=100)
        self.route: deque[dict[str, float]] = deque(maxlen=180)
        self.trace: deque[dict[str, Any]] = deque(maxlen=90)
        self.scenario = "roam"
        self.sim_start = time.monotonic()
        self.boot_id = uuid.uuid4().hex[:10]
        self.sim_seq = 0
        self.sim_fix = 0
        self.last_sim_fix_time = -1
        self.error: str | None = None
        self.generation = 0
        self.serial_diagnostics = None
        self.diagnostics_at = None
        self.task: asyncio.Task | None = None
        self.db: sqlite3.Connection | None = None
        self.telegram: TelegramAlerts | None = None

    @property
    def fence(self):
        return self.sim_fence if self.mode == "simulation" else self.gps_fence

    @property
    def is_outside(self):
        return self.gps_boundary.outside

    def init_db(self) -> None:
        DB_PATH.parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(DB_PATH, check_same_thread=False)
        self.db.execute("CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, session_id TEXT, time TEXT, type TEXT, source TEXT, reason TEXT, ack INTEGER, evidence TEXT)")
        columns = {row[1] for row in self.db.execute("PRAGMA table_info(events)")}
        if "evidence" not in columns:
            self.db.execute("ALTER TABLE events ADD COLUMN evidence TEXT")
        self.db.execute("CREATE TABLE IF NOT EXISTS samples (session_id TEXT, time TEXT, source TEXT, packet TEXT)")
        self.db.execute("CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, body TEXT)")
        values = dict(self.db.execute("SELECT name, body FROM settings"))
        if "gps_fence" in values:
            self.gps_fence = FenceRequest.model_validate_json(values["gps_fence"]).model_dump()
        if "inactivity" in values:
            self.inactivity = InactivityRequest.model_validate_json(values["inactivity"])
        self.db.commit()

    def save_setting(self, name, value):
        if self.db:
            self.db.execute("INSERT OR REPLACE INTO settings VALUES (?,?)", (name, json.dumps(value)))
            self.db.commit()

    def add_event(self, event_type: str, reason: str, *, source=None, **details) -> None:
        gps = self.latest.get("gps", {}) if self.latest else {}
        is_camera = source == "camera"
        event = {"id": uuid.uuid4().hex[:12], "time": utc_now(), "type": event_type, "source": source or self.mode, "reason": reason, "ack": False, "session_id": self.session_id,
                 "evidence": {"device_id": "ArUco 0" if is_camera else self.latest.get("device_id") if self.latest else None,
                              "seq": self.latest.get("seq") if self.latest else None,
                              "fix_seq": gps.get("fix_seq"), "hdop": gps.get("hdop"),
                              "satellites": gps.get("satellites"), "position": self.position(),
                              "motion": self.trace[-1]["motion"] if self.trace else None}}
        if is_camera:
            event["evidence"] = {"device_id": "ArUco 0"}
        else:
            event["evidence"]["trace"] = list(self.trace)[-75:]
        event["evidence"].update(details)
        self.events.appendleft(event)
        if self.db:
            self.db.execute("INSERT INTO events VALUES (?,?,?,?,?,?,?,?)", (event["id"], event["session_id"], event["time"], event_type, event["source"], reason, 0, json.dumps(event["evidence"], ensure_ascii=False)))
            self.db.commit()
        if self.telegram:
            self.telegram.enqueue(event)

    def reset(self, mode: str, url: str | None = None, port: str | None = None) -> None:
        self.generation += 1
        self.serial_diagnostics = self.diagnostics_at = None
        self.mode = mode
        self.session_id = uuid.uuid4().hex[:12]
        if url:
            self.url = url
        if port:
            self.serial_port = port
        self.latest = None
        self.last_at = None
        self.last_key = None
        self.last_fix = None
        self.last_position = None
        self.position_at = None
        self.route.clear()
        self.trace.clear()
        self.events = deque((event for event in self.events if event["source"] == "camera"), maxlen=100)
        self.gps_boundary = Boundary(8, 2)
        self.fix_at = None
        self.fix_confirmed = False
        self.connection_lost = False
        self.still_since = None
        self.inactivity_active = False
        self.activity_count = self.activity_clear_count = 0
        self.high_activity = False
        self.error = None
        self.scenario = "roam"
        self.sim_start = time.monotonic()
        self.boot_id = uuid.uuid4().hex[:10]
        self.sim_seq = self.sim_fix = 0
        self.last_sim_fix_time = -1

    def ingest(self, raw: Any, mode: str | None = None) -> bool:
        packet = validate_packet(raw)
        source = mode or self.mode
        if source != self.mode:
            return False
        key = (packet["device_id"], packet["boot_id"], packet["seq"])
        if self.last_key and key[:2] == self.last_key[:2] and key[2] <= self.last_key[2]:
            return False
        now = time.monotonic()
        self.tick(now)
        gap_ms = round((now - self.last_at)*1000) if self.last_at is not None else None
        if self.last_key and key[:2] != self.last_key[:2]:
            self.gps_boundary.interrupt()
            self.reset_motion_window()
        self.last_key = key
        self.latest = packet
        self.last_at = now
        self.error = None
        if self.connection_lost:
            self.connection_lost = False
            self.add_event("recovered", "Получен новый пакет после потери связи", gap_ms=gap_ms, boot_id=key[1])
        if not self.uses_laptop_location():
            self.update_gps(packet, key, now)
        imu = packet["imu"]
        if imu["valid"]:
            self.update_motion(imu, now)
        else:
            self.reset_motion_window()
        if self.db and packet["seq"] % 5 == 0:
            self.db.execute("INSERT INTO samples VALUES (?,?,?,?)", (self.session_id, utc_now(), source, json.dumps(packet, ensure_ascii=False)))
            self.db.commit()
        return True

    def reset_motion_window(self):
        self.activity_count = self.activity_clear_count = 0
        self.still_since = None

    def update_motion(self, imu, now):
        accel, gyro = imu["accel_mps2"], imu["gyro_dps"]
        motion = abs(math.hypot(*accel) - 9.80665) + 0.018 * math.hypot(*gyro)
        self.trace.append({"time": utc_now(), "motion": round(motion, 2), "roll": imu["roll_deg"],
                           "pitch": imu["pitch_deg"], "accel": accel, "gyro": gyro})
        if motion > 2.2:
            self.activity_count += 1
            self.activity_clear_count = 0
            if self.activity_count >= 5 and not self.high_activity:
                self.high_activity = True
                self.add_event("activity", "Индекс движения выше порога на пяти пакетах подряд", threshold=2.2, observations=5)
        else:
            self.activity_clear_count += 1
            self.activity_count = 0
            if self.activity_clear_count >= 10:
                self.high_activity = False
        if motion >= self.inactivity.motion_threshold:
            if self.inactivity_active:
                self.add_event("motion_recovered", "Движение возобновилось", threshold=self.inactivity.motion_threshold)
            self.still_since = None
            self.inactivity_active = False
            return
        if self.still_since is None:
            self.still_since = now
        limit = 8 if self.inactivity.demo else self.inactivity.field_seconds
        if now - self.still_since >= limit and not self.inactivity_active:
            self.inactivity_active = True
            self.add_event("inactivity", "Движение держится ниже заданного порога",
                           duration_s=round(now - self.still_since, 1), threshold=self.inactivity.motion_threshold,
                           limit_s=limit, demo=self.inactivity.demo)

    def uses_laptop_location(self):
        return self.laptop_location and self.mode != "simulation"

    def laptop_fix_age(self):
        if self.laptop_fix is None:
            return None
        return (datetime.now(timezone.utc) - self.laptop_fix.time).total_seconds()

    def position(self):
        if not self.uses_laptop_location():
            return self.last_position
        age = self.laptop_fix_age()
        if age is None or not -5 <= age < 45:
            return None
        return {**self.laptop_fix.model_dump(mode="json"), "source": "laptop"}

    def ingest_laptop_fix(self, fix: LaptopFix):
        if self.laptop_fix is not None and fix.time <= self.laptop_fix.time:
            return
        self.laptop_fix = fix
        if not self.uses_laptop_location() or self.gps_status() != "fix":
            return
        self.route.append({"lat": fix.lat, "lon": fix.lon})
        if self.fence:
            distance = local_distance_m(fix.lat, fix.lon, self.fence["lat"], self.fence["lon"])
            if abs(distance - self.fence["radius_m"]) > fix.accuracy_m + self.gps_boundary.buffer_m:
                self.observe_fence(self.gps_boundary, distance, self.fence, time.monotonic(), self.mode)
            else:
                self.gps_boundary.interrupt()

    def gps_status(self, now=None):
        if self.uses_laptop_location():
            fix = self.position()
            if fix is None:
                return "stale" if self.laptop_fix else "no_fix"
            return "fix" if fix["accuracy_m"] <= 20 else "poor"
        now = time.monotonic() if now is None else now
        gps = self.latest["gps"] if self.latest else None
        if not gps or not gps["valid"]:
            return "no_fix"
        if not self.last_fix or gps["fix_seq"] != self.last_fix[2]:
            return "stale"
        if self.last_at is None or now - self.last_at >= 2 or self.fix_at is None or now - self.fix_at >= 5:
            return "stale"
        if gps.get("hdop") is None:
            return "no_quality"
        if not 0 < gps["hdop"] <= 5:
            return "poor"
        return "fix" if self.fix_confirmed else "stale"

    def update_gps(self, packet, key, now):
        gps = packet["gps"]
        fix_key = (*key[:2], gps.get("fix_seq"))
        distinct = gps["valid"] and (not self.last_fix or fix_key[:2] != self.last_fix[:2] or fix_key[2] > self.last_fix[2])
        if distinct:
            self.last_fix = fix_key
            self.fix_at = now - gps["age_ms"] / 1000
        elif gps["valid"] and fix_key == self.last_fix and self.fix_at is not None:
            self.fix_at = min(self.fix_at, now - gps["age_ms"] / 1000)
        if distinct or not gps["valid"] or not 0 < (gps.get("hdop") or 0) <= 5:
            self.fix_confirmed = bool(distinct and 0 < (gps.get("hdop") or 0) <= 5)
        if self.gps_status(now) != "fix":
            self.gps_boundary.interrupt()
            return
        if not distinct:
            return
        lat, lon = gps["lat"], gps["lon"]
        self.last_position = {"lat": lat, "lon": lon, "time": utc_now(), "source": self.mode}
        self.position_at = self.fix_at
        self.route.append({"lat": lat, "lon": lon})
        if self.fence:
            distance = local_distance_m(lat, lon, self.fence["lat"], self.fence["lon"])
            self.observe_fence(self.gps_boundary, distance, self.fence, now, self.mode)

    def observe_fence(self, boundary, distance, fence, now, source, **details):
        result = boundary.observe(distance, fence["radius_m"], now)
        if result:
            label = "Выход за границу" if result == "boundary" else "Возврат в зону"
            self.add_event(result, f"{label}. Расстояние от центра {distance:.2f} м", source=source,
                           distance_m=round(distance, 2), radius_m=fence["radius_m"],
                           buffer_m=boundary.buffer_m, observations=boundary.confirmations,
                           dwell_s=boundary.dwell_s, **details)

    def observe_camera(self, measurement):
        if self.vision.last_at is not None and time.monotonic() - self.vision.last_at >= 1:
            self.indoor_boundary.interrupt()
        point = self.vision.observe(measurement)
        if point is None:
            self.indoor_boundary.interrupt()
            return
        self.indoor_route.append(point)
        if self.indoor_fence:
            fence = self.indoor_fence
            distance = math.hypot(point["x_m"] - fence["x_m"], point["y_m"] - fence["y_m"])
            self.observe_fence(self.indoor_boundary, distance, fence, time.monotonic(), "camera",
                               position=point, seq=self.vision.seq, size_px=self.vision.size)

    def tick(self, now=None):
        now = time.monotonic() if now is None else now
        if self.gps_status(now) != "fix":
            self.gps_boundary.interrupt()
        if self.vision.last_at is not None and now - self.vision.last_at >= 1:
            self.indoor_boundary.interrupt()
        if self.last_at is None:
            return
        age = now - self.last_at
        if age >= 2:
            self.reset_motion_window()
        if age >= 5 and not self.connection_lost:
            self.connection_lost = True
            self.add_event("offline", "За последние пять секунд нет новых пакетов", gap_ms=round(age * 1000))

    def status(self) -> str:
        if self.last_at is None:
            return "disconnected"
        age = time.monotonic() - self.last_at
        return "live" if age < 2 else "stale" if age < 5 else "offline"

    def state(self) -> dict[str, Any]:
        self.tick()
        age = None if self.last_at is None else int((time.monotonic() - self.last_at) * 1000)
        fix_age_ms = round((time.monotonic() - self.position_at)*1000) if self.position_at is not None else None
        if self.uses_laptop_location():
            fix_age = self.laptop_fix_age()
            fix_age_ms = round(max(0, fix_age)*1000) if fix_age is not None else None
        return {"mode": self.mode, "session_id": self.session_id, "status": self.status(), "age_ms": age, "packet": self.latest,
                "position": self.position(), "gps_status": self.gps_status(),
                "position_source": "laptop" if self.uses_laptop_location() else "tag", "fix_age_ms": fix_age_ms,
                "vision": {**self.vision.state(), "fence": self.indoor_fence, "route": list(self.indoor_route), "outside": self.indoor_boundary.outside},
                "inactivity": {**self.inactivity.model_dump(), "active": self.inactivity_active, "demo_seconds": 8},
                "fence": self.fence, "outside": self.is_outside, "high_activity": self.high_activity,
                "events": [{key: value for key, value in event.items() if key != "evidence"} for event in self.events],
                "route": list(self.route), "trace": list(self.trace), "scenario": self.scenario,
                "error": self.error, "url": self.url, "serial_port": self.serial_port, "server_time": utc_now()}

    def make_sim_packet(self) -> dict[str, Any]:
        self.sim_seq += 1
        t = time.monotonic() - self.sim_start
        fix_tick = int(t)
        if fix_tick != self.last_sim_fix_time:
            self.sim_fix += 1
            self.last_sim_fix_time = fix_tick
        if self.scenario == "breach":
            distance = min(self.sim_fence["radius_m"] + 60, 12.0 + t * 52.0)
            motion = 2.5
        elif self.scenario == "return":
            distance = max(4.0, self.sim_fence["radius_m"] + 60 - t * 60.0)
            motion = 1.2
        elif self.scenario == "activity":
            distance = 20.0
            motion = 4.2
        elif self.scenario == "still":
            distance, motion = 16.0, 0.0
        else:
            distance = 18.0 + 8.0 * math.sin(t * 0.22)
            motion = 0.35
        angle = 0.6 if self.scenario == "still" else 0.6 + t * 0.035
        north, east = distance * math.cos(angle), distance * math.sin(angle)
        lat = DEMO_ORIGIN["lat"] + north / 111_132.0
        lon = DEMO_ORIGIN["lon"] + east / (111_320.0 * math.cos(math.radians(DEMO_ORIGIN["lat"])))
        return {"schema_version": 1, "device_id": "DEMO-01", "boot_id": self.boot_id, "seq": self.sim_seq, "uptime_ms": int(t*1000),
                "gps": {"valid": True, "fix_seq": self.sim_fix, "lat": lat, "lon": lon, "speed_mps": motion, "satellites": 9, "hdop": 1.2, "age_ms": 0},
                "imu": {"valid": True, "accel_mps2": [motion * math.sin(t*5), motion * math.cos(t*3), 14.2 if self.scenario == "activity" else 9.81], "gyro_dps": [5*math.sin(t*2), 3*math.cos(t), 2],
                        "roll_deg": 11*math.sin(t*0.9), "pitch_deg": 7*math.cos(t*0.7), "yaw_relative_deg": None}, "battery_pct": None}


station = Station()


async def producer() -> None:
    serial_conn: serial.Serial | None = None
    serial_generation = -1
    async with httpx.AsyncClient(timeout=0.8, trust_env=False) as client:
        while True:
            try:
                station.tick()
                if station.mode != "serial" and serial_conn:
                    serial_conn.close()
                    serial_conn = None
                    serial_generation = -1
                if station.mode == "simulation":
                    station.ingest(station.make_sim_packet(), "simulation")
                    await asyncio.sleep(0.2)
                elif station.mode == "wifi":
                    generation = station.generation
                    try:
                        response = await client.get(station.url, headers={"Cache-Control": "no-cache"})
                        response.raise_for_status()
                        if generation == station.generation:
                            station.ingest(response.json(), "wifi")
                        await asyncio.sleep(0.2)
                    except (httpx.HTTPError, ValueError) as exc:
                        if generation == station.generation:
                            station.error = f"Нет ответа тега: {type(exc).__name__}"
                            if isinstance(exc, ValueError):
                                station.gps_boundary.interrupt()
                                station.reset_motion_window()
                        await asyncio.sleep(0.7)
                elif station.mode == "serial":
                    try:
                        if serial_conn is None or serial_generation != station.generation:
                            if serial_conn:
                                serial_conn.close()
                            serial_conn = serial.Serial(station.serial_port, 115200, timeout=0.5)
                            serial_generation = station.generation
                        line = await asyncio.to_thread(serial_conn.read_until, b"\n", 4096)
                        if serial_generation != station.generation:
                            continue
                        if line.startswith(b"#DIAG "):
                            try:
                                station.serial_diagnostics = HardwareDiagnostics.model_validate_json(line[6:])
                                station.diagnostics_at = time.monotonic()
                            except ValueError:
                                pass  # A damaged optional report must not disconnect telemetry.
                        elif line.startswith(b"{"):
                            station.ingest(json.loads(line), "serial")
                    except (serial.SerialException, UnicodeError, ValueError) as exc:
                        station.error = f"USB Serial: {type(exc).__name__}"
                        if serial_conn:
                            serial_conn.close()
                            serial_conn = None
                        await asyncio.sleep(0.7)
                else:
                    await asyncio.sleep(0.2)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                station.error = f"Ошибка источника: {type(exc).__name__}"
                await asyncio.sleep(0.7)


async def poll_laptop_location():
    script = ROOT / "scripts" / "laptop_location.ps1"
    while True:
        try:
            worker = await asyncio.create_subprocess_exec(
                "powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", str(script),
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
            try:
                async for line in worker.stdout:
                    try:
                        station.ingest_laptop_fix(LaptopFix.model_validate_json(line))
                    except ValueError:
                        continue
            finally:
                if worker.returncode is None:
                    worker.kill()
                await worker.wait()
        except OSError:
            pass
        await asyncio.sleep(4)


@asynccontextmanager
async def lifespan(_: FastAPI):
    station.init_db()
    station.telegram = TelegramAlerts.configured()
    notifier = asyncio.create_task(station.telegram.run()) if station.telegram else None
    location_task = asyncio.create_task(poll_laptop_location()) if station.laptop_location else None
    station.task = asyncio.create_task(producer())
    try:
        yield
    finally:
        tasks = [task for task in (station.task, notifier, location_task) if task]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        if station.db:
            station.db.close()
            station.db = None


app = FastAPI(title="KoichuGuard", lifespan=lifespan)
DEV_ORIGINS = {"http://localhost:5173", "http://127.0.0.1:5173"}
app.add_middleware(CORSMiddleware, allow_origins=list(DEV_ORIGINS), allow_methods=["*"], allow_headers=["*"])
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost", "[::1]"])


def local_origin(headers):
    origin = headers.get("origin")
    host = headers.get("host")
    return origin is None or origin in DEV_ORIGINS or origin in {f"http://{host}", f"https://{host}"}


@app.middleware("http")
async def check_origin(request: Request, call_next):
    if request.url.path.startswith("/api/") and not local_origin(request.headers):
        return Response(status_code=403)
    return await call_next(request)


@app.get("/api/health")
async def health():
    return {"ok": True, "mode": station.mode, "status": station.status(), "age_ms": station.state()["age_ms"],
            "telegram": station.telegram.last_result if station.telegram else "disabled"}


@app.get("/api/state")
async def state():
    return station.state()


@app.get("/api/diagnostics")
async def diagnostics():
    generation = station.generation
    session = station.session_id
    source = station.mode
    report = None
    age_ms = None
    if source == "serial" and station.diagnostics_at is not None:
        age_ms = int((time.monotonic() - station.diagnostics_at) * 1000)
        if age_ms < 5000:
            report = station.serial_diagnostics
    elif source == "wifi":
        try:
            async with httpx.AsyncClient(timeout=1, trust_env=False) as client:
                response = await client.get(httpx.URL(station.url).copy_with(path="/api/diagnostics", query=None))
                response.raise_for_status()
                report = HardwareDiagnostics.model_validate_json(response.content)
                age_ms = 0
        except (httpx.HTTPError, ValueError):
            pass  # Older firmware still provides schema v1 telemetry.
    if generation != station.generation:
        raise HTTPException(409, "Источник изменился")
    return {"session_id": session, "source": source, "age_ms": age_ms, "report": report}


@app.post("/api/source")
async def source(body: SourceRequest):
    if body.mode not in {"wifi", "serial", "simulation"}:
        raise HTTPException(422, "Available sources: wifi, serial, simulation")
    if body.mode == "wifi" and body.url and body.url not in {
        configured_tag_url(), "http://192.168.4.1/api/telemetry",
    }:
        raise HTTPException(422, "Use the tag address configured on the station")
    if body.mode == "serial" and (not body.port or not body.port.upper().startswith("COM") or not body.port[3:].isdigit()):
        raise HTTPException(422, "Serial port must look like COM3")
    station.reset(body.mode, body.url, body.port.upper() if body.port else None)
    return station.state()


@app.get("/api/ports")
def ports():
    return [{"port": p.device, "description": p.description} for p in list_ports.comports()]


@app.post("/api/scenario")
async def scenario(body: ScenarioRequest):
    if station.mode != "simulation":
        raise HTTPException(409, "Scenario controls require simulation mode")
    if body.scenario not in {"roam", "breach", "return", "activity", "still"}:
        raise HTTPException(422, "Unknown scenario")
    station.scenario = body.scenario
    station.sim_start = time.monotonic()
    return station.state()


@app.put("/api/fence")
async def fence(body: FenceRequest):
    if station.mode == "simulation":
        station.sim_fence = body.model_dump()
    else:
        station.gps_fence = body.model_dump()
        station.save_setting("gps_fence", station.gps_fence)
    station.gps_boundary = Boundary(8, 2)
    return station.state()


@app.put("/api/inactivity")
async def inactivity(body: InactivityRequest):
    station.inactivity = body
    station.still_since = None
    station.inactivity_active = False
    station.save_setting("inactivity", {**body.model_dump(), "demo": False})
    return station.state()


@app.get("/api/vision/marker")
async def printable_marker():
    return Response(marker_png(), media_type="image/png")


@app.delete("/api/vision/calibration")
async def clear_calibration():
    station.vision.clear()
    station.indoor_route.clear()
    station.indoor_fence = None
    station.indoor_boundary = Boundary(0.04, 3, 0.4)
    return station.state()


@app.put("/api/vision/calibration")
async def calibrate(body: Calibration):
    try:
        station.vision.calibrate(body)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    station.indoor_route.clear()
    station.indoor_fence = None
    station.indoor_boundary = Boundary(0.04, 3, 0.4)
    return station.state()


@app.get("/api/vision/check")
async def check_reference(reference: Literal["center", "quarter"]):
    try:
        return station.vision.check_reference(reference)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.post("/api/vision/frame")
async def camera_frame(request: Request):
    if request.headers.get("content-type") != "image/jpeg":
        raise HTTPException(415, "Ожидается image/jpeg")
    data = bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data) > 350_000:
            raise HTTPException(413, "Кадр должен быть до 350 КБ")
    try:
        generation = station.vision.generation
        observed = await asyncio.to_thread(detect_frame, data)
        if generation == station.vision.generation:
            station.observe_camera(observed)
    except ValueError as exc:
        station.indoor_boundary.interrupt()
        if not station.vision.calibration:
            station.indoor_route.clear()
            station.indoor_fence = None
            station.indoor_boundary = Boundary(0.04, 3, 0.4)
        raise HTTPException(422, str(exc)) from exc
    return station.vision.state()


@app.put("/api/vision/fence")
async def indoor_fence(body: IndoorFenceRequest):
    calibration = station.vision.calibration
    if not calibration or body.x_m > calibration.width_m or body.y_m > calibration.height_m:
        raise HTTPException(422, "Центр зоны должен лежать внутри калиброванной поверхности")
    station.indoor_fence = body.model_dump()
    station.indoor_boundary = Boundary(0.04, 3, 0.4)
    return station.state()


@app.post("/api/events/{event_id}/ack")
async def ack(event_id: str):
    for event in station.events:
        if event["id"] == event_id:
            event["ack"] = True
            if station.db:
                station.db.execute("UPDATE events SET ack=1 WHERE id=?", (event_id,))
                station.db.commit()
            return event
    raise HTTPException(404, "Event not found in active session")


@app.get("/api/events/{event_id}")
async def event_detail(event_id: str):
    for event in station.events:
        if event["id"] == event_id:
            return event
    raise HTTPException(404, "Event not found in active session")


@app.get("/api/events")
async def events(limit: int = 100, archived: bool = False):
    limit = max(1, min(limit, 100))
    if not archived or station.db is None:
        return list(station.events)[:limit]
    rows = station.db.execute("SELECT id, session_id, time, type, source, reason, ack, evidence FROM events ORDER BY rowid DESC LIMIT ?", (limit,))
    keys = ("id", "session_id", "time", "type", "source", "reason", "ack")
    return [{**dict(zip(keys, row)), "ack": bool(row[6]), "evidence": json.loads(row[7]) if row[7] else {}} for row in rows]


@app.get("/api/history")
async def history(limit: int = 100):
    if not station.db:
        return []
    rows = station.db.execute("SELECT time,source,packet FROM samples ORDER BY rowid DESC LIMIT ?", (max(1, min(limit, 500)),)).fetchall()
    return [{"time": row[0], "source": row[1], "packet": json.loads(row[2])} for row in rows]


@app.websocket("/ws")
async def ws(websocket: WebSocket):
    if not local_origin(websocket.headers):
        await websocket.close(code=1008)
        return
    await websocket.accept()
    try:
        while True:
            await websocket.send_json(station.state())
            await asyncio.sleep(0.2)
    except (WebSocketDisconnect, RuntimeError):
        pass


if FRONTEND.exists():
    app.mount("/assets", StaticFiles(directory=FRONTEND / "assets"), name="assets")


@app.get("/{path:path}")
def spa(path: str):
    if path.startswith("api/"):
        raise HTTPException(404)
    asset = FRONTEND / path
    if path and asset.is_file() and FRONTEND in asset.resolve().parents:
        return FileResponse(asset)
    if (FRONTEND / "index.html").exists():
        return FileResponse(FRONTEND / "index.html")
    raise HTTPException(404, "Build frontend first: npm run build")
