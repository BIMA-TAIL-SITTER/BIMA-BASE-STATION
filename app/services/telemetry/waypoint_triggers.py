"""Fixed-wing waypoint triggers (SENDER2 contract) arriving on a UAV's JSON port.

The Pi resends the same event_id until it gets an ACK, so the ACK goes out only after the
event is committed, and a resend gets the same ACK. SENDER2 always reports uav_id "UAV1",
so events are keyed by the slot whose JSON port received them, not by uav_id alone.
"""

from __future__ import annotations

import json
import logging
import sqlite3
import threading
import time
from pathlib import Path
from typing import Literal, Optional
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

logger = logging.getLogger(__name__)

MAX_DATAGRAM_BYTES = 1200


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class TriggerWaypoint(_Strict):
    waypoint_id: str = Field(pattern=r"^WP[0-9]{1,3}$")
    latitude_deg: float = Field(ge=-90, le=90)
    longitude_deg: float = Field(ge=-180, le=180)


class TriggerPosition(_Strict):
    latitude_deg: float = Field(ge=-90, le=90)
    longitude_deg: float = Field(ge=-180, le=180)
    position_timestamp_unix_s: float = Field(gt=0)
    fix_type: int = Field(ge=3, le=8)
    simulation: bool = False


class WaypointTrigger(_Strict):
    schema_version: Literal[1]
    type: Literal["waypoint_trigger"]
    event_id: UUID
    mission_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,32}$")
    uav_id: str = Field(pattern=r"^UAV[0-9]{1,2}$")
    waypoint: TriggerWaypoint
    distance_m: float = Field(ge=0)
    radius_m: float = Field(gt=0, le=1000)
    triggered_at_unix_s: float = Field(gt=0)
    position: TriggerPosition
    simulation: bool

    @model_validator(mode="after")
    def check(self):
        if self.distance_m > self.radius_m:
            raise ValueError("distance_m exceeds radius_m")
        if self.simulation != self.position.simulation:
            raise ValueError("inconsistent simulation flag")
        return self


class WaypointTriggerStore:
    def __init__(self, path: str, allow_simulation: bool = False) -> None:
        self.allow_simulation = allow_simulation
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._db = sqlite3.connect(path, check_same_thread=False)
        with self._db:
            self._db.execute(
                "CREATE TABLE IF NOT EXISTS triggers (slot INTEGER NOT NULL, event_id TEXT NOT NULL, "
                "payload TEXT NOT NULL, received_at REAL NOT NULL, receipts INTEGER NOT NULL DEFAULT 1, "
                "PRIMARY KEY (slot, event_id))")
            # Fixed-wing JSON ports registered by the GCS, reopened after a backend restart.
            self._db.execute("CREATE TABLE IF NOT EXISTS json_listeners (slot INTEGER PRIMARY KEY, port INTEGER NOT NULL)")
            columns = {row[1] for row in self._db.execute("PRAGMA table_info(triggers)")}
            # Copter relay progress: PENDING -> RELAYED | REJECTED | EXPIRED.
            if "relay_status" not in columns:
                self._db.execute("ALTER TABLE triggers ADD COLUMN relay_status TEXT NOT NULL DEFAULT 'PENDING'")
                self._db.execute("ALTER TABLE triggers ADD COLUMN relay_detail TEXT NOT NULL DEFAULT ''")

    def handle(self, slot: Optional[int], data: bytes) -> bytes:
        """Validate and persist one datagram; return the ACK to send back. Raises ValueError."""
        if slot is None:
            raise ValueError("JSON port is not assigned to a fixed-wing slot")
        if len(data) > MAX_DATAGRAM_BYTES:
            raise ValueError("oversized waypoint datagram")
        event = WaypointTrigger.model_validate_json(data)
        if event.simulation and not self.allow_simulation:
            raise ValueError("simulation trigger rejected")
        event_id = str(event.event_id)
        payload = event.model_dump(mode="json")
        with self._lock, self._db:
            row = self._db.execute("SELECT payload FROM triggers WHERE slot=? AND event_id=?",
                                   (slot, event_id)).fetchone()
            if row is None:
                self._db.execute("INSERT INTO triggers (slot, event_id, payload, received_at) VALUES (?,?,?,?)",
                                 (slot, event_id, json.dumps(payload), time.time()))
            elif json.loads(row[0]) != payload:
                raise ValueError("conflicting payload for existing event_id")
            else:
                self._db.execute("UPDATE triggers SET receipts = receipts + 1 WHERE slot=? AND event_id=?",
                                 (slot, event_id))
        logger.info("Waypoint trigger slot=%d mission=%s %s lat=%.7f lon=%.7f duplicate=%s", slot,
                    event.mission_id, event.waypoint.waypoint_id, event.waypoint.latitude_deg,
                    event.waypoint.longitude_deg, row is not None)
        return json.dumps({"type": "waypoint_ack", "event_id": event_id, "accepted": True}).encode()

    def events(self, slot: Optional[int] = None) -> list[dict]:
        return self._select("WHERE slot=?" if slot is not None else "", () if slot is None else (slot,))

    def pending_relay(self) -> list[dict]:
        # REJECTED is rechecked: the geofence or altitude limits may have been fixed since.
        return self._select("WHERE relay_status IN ('PENDING', 'REJECTED')", ())

    def mark_relay(self, slot: int, event_id: str, status: str, detail: str = "") -> None:
        with self._lock, self._db:
            self._db.execute("UPDATE triggers SET relay_status=?, relay_detail=? WHERE slot=? AND event_id=?",
                             (status, detail, slot, event_id))

    def save_json_listener(self, slot: int, port: Optional[int]) -> None:
        with self._lock, self._db:
            if port:
                self._db.execute("INSERT OR REPLACE INTO json_listeners VALUES (?,?)", (slot, port))
            else:
                self._db.execute("DELETE FROM json_listeners WHERE slot=?", (slot,))

    def json_listeners(self) -> dict[int, int]:
        with self._lock:
            return dict(self._db.execute("SELECT slot, port FROM json_listeners ORDER BY slot").fetchall())

    def _select(self, where: str, args: tuple) -> list[dict]:
        query = f"SELECT slot, payload, received_at, receipts, relay_status, relay_detail FROM triggers {where}"
        with self._lock:
            rows = self._db.execute(query + " ORDER BY received_at", args).fetchall()
        return [{"slot": s, "received_at": at, "receipts": n, "relay_status": status, "relay_detail": detail,
                 **json.loads(p)} for s, p, at, n, status, detail in rows]

    def close(self) -> None:
        with self._lock:
            self._db.close()
