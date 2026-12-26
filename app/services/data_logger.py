"""
DataLoggingService
──────────────────
Records all available telemetry data at a configurable interval, persists
each session to a JSONL file, and maintains a sessions manifest for the UI.

Storage layout:
    data/logging/sessions.json   — array of session metadata objects
    data/logging/<session_id>.jsonl — one JSON object per line per sample
"""

from __future__ import annotations

import asyncio
import csv
import io
import json
import logging
import os
import re
import time
import uuid
import zipfile
from dataclasses import asdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

logger = logging.getLogger(__name__)

LOGGING_DIR = Path("data/logging")
SESSIONS_FILE = LOGGING_DIR / "sessions.json"
SAMPLE_INTERVAL_S = 0.1  # capture rate (10 Hz)

# Companion STATE fields that explain why a UAV holds, faults or yields.
SWARM_DRONE_FIELDS = (
    "connected", "link_age_s", "phase", "error", "armed", "mode",
    "lat", "lon", "alt_m", "alt_msl_m", "vx", "vy", "vz", "heading_deg",
    "battery_pct", "gps_fix", "satellites", "sensors_ok", "system_status",
    "heartbeat_age_s", "position_age_s", "gps_age_s", "health_age_s",
    "mission_id", "version", "plan_hash", "safety_hash", "distance_to_target_m",
)


class LoggingSession:
    """Metadata for one logging session."""

    def __init__(self, session_id: str, filename: str, start_time: str):
        self.id = session_id
        self.filename = filename
        self.start_time = start_time
        self.end_time: Optional[str] = None
        self.duration_s: float = 0.0
        self.data_count: int = 0
        self.name: Optional[str] = None

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "filename": self.filename,
            "start_time": self.start_time,
            "end_time": self.end_time,
            "duration_s": self.duration_s,
            "data_count": self.data_count,
            "name": self.name,
        }

    @staticmethod
    def from_dict(d: dict) -> "LoggingSession":
        s = LoggingSession(d["id"], d["filename"], d["start_time"])
        s.end_time = d.get("end_time")
        s.duration_s = d.get("duration_s", 0.0)
        s.data_count = d.get("data_count", 0)
        s.name = d.get("name")
        return s


class DataLoggingService:
    """
    Singleton-style service injected into the FastAPI app.

    Call ``start_session`` / ``stop_session`` to control recording.
    The service polls ``telemetry_source.get_latest()`` every ``SAMPLE_INTERVAL_S``.
    """

    def __init__(self) -> None:
        self._telemetry_source: Any = None  # set by main.py
        self._swarm_source: Any = None  # WaypointScheduler, set by main.py
        self._last_swarm_event_id: Optional[int] = None
        self._active_session: Optional[LoggingSession] = None
        self._task: Optional[asyncio.Task] = None
        self._file: Optional[io.TextIOWrapper] = None
        self._start_monotonic: float = 0.0
        LOGGING_DIR.mkdir(parents=True, exist_ok=True)

    # ─── Telemetry source injection ──────────────────────────────

    def set_telemetry_source(self, source: Any) -> None:
        self._telemetry_source = source

    def set_swarm_source(self, source: Any) -> None:
        self._swarm_source = source

    # ─── Session lifecycle ───────────────────────────────────────

    async def start_session(self) -> dict:
        """Create a new logging session and begin periodic capture."""
        if self._active_session is not None:
            return {
                "error": "A logging session is already active",
                "session": self._active_session.to_dict(),
            }

        session_id = uuid.uuid4().hex[:12]
        start_dt = datetime.now(timezone.utc).isoformat(timespec="seconds")
        filename = f"{session_id}.jsonl"

        session = LoggingSession(session_id, filename, start_dt)
        self._active_session = session
        self._start_monotonic = time.monotonic()
        # Only events raised during this session belong in its log.
        self._last_swarm_event_id = self._latest_swarm_event_id()

        filepath = LOGGING_DIR / filename
        self._file = open(filepath, "w", encoding="utf-8")

        self._task = asyncio.create_task(self._capture_loop())
        logger.info("Logging session started: %s", session_id)
        return {"success": True, "session": session.to_dict()}

    async def stop_session(self, name: str = None) -> dict:
        """Stop the active logging session and finalise metadata."""
        if self._active_session is None:
            return {"error": "No active logging session"}

        # Add name if provided
        if name:
            self._active_session.name = name

        # Cancel capture task
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None

        # Close data file
        if self._file is not None:
            self._file.close()
            self._file = None

        # Finalise session metadata
        session = self._active_session
        session.end_time = datetime.now(timezone.utc).isoformat(timespec="seconds")
        session.duration_s = round(time.monotonic() - self._start_monotonic, 1)

        # Persist to manifest
        self._save_session_to_manifest(session)
        summary = session.to_dict()

        self._active_session = None
        logger.info("Logging session stopped: %s (%d samples)", session.id, session.data_count)
        return {"success": True, "session": summary}

    # ─── Query helpers ───────────────────────────────────────────

    def get_status(self) -> dict:
        if self._active_session is None:
            return {"active": False}
        session = self._active_session
        session.duration_s = round(time.monotonic() - self._start_monotonic, 1)
        return {"active": True, "session": session.to_dict()}

    def get_sessions(self) -> List[dict]:
        manifest = self._load_manifest()
        # Also inject live data_count for the active session
        if self._active_session:
            for entry in manifest:
                if entry["id"] == self._active_session.id:
                    entry["data_count"] = self._active_session.data_count
                    entry["duration_s"] = round(
                        time.monotonic() - self._start_monotonic, 1
                    )
        return manifest

    def get_session_data(self, session_id: str) -> Optional[List[dict]]:
        filepath = LOGGING_DIR / f"{session_id}.jsonl"
        if not filepath.exists():
            return None
        rows: List[dict] = []
        with open(filepath, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line:
                    try:
                        rows.append(json.loads(line))
                    except json.JSONDecodeError:
                        continue
        return rows

    def delete_session(self, session_id: str) -> bool:
        # Don't delete the active session
        if self._active_session and self._active_session.id == session_id:
            return False

        manifest = self._load_manifest()
        new_manifest = [s for s in manifest if s["id"] != session_id]
        if len(new_manifest) == len(manifest):
            return False  # not found

        self._write_manifest(new_manifest)

        filepath = LOGGING_DIR / f"{session_id}.jsonl"
        if filepath.exists():
            filepath.unlink()

        logger.info("Deleted logging session: %s", session_id)
        return True

    def export_zip(self, session_id: str) -> Optional[bytes]:
        """Return a ZIP of telemetry.csv, swarm.csv and events.csv, or None if not found.

        Rows are streamed from the JSONL file twice (columns, then data) so a
        long session is never held in memory as a whole.
        """
        if not re.fullmatch(r"[0-9a-f]{12}", session_id):
            return None
        filepath = LOGGING_DIR / f"{session_id}.jsonl"
        if not filepath.exists():
            return None

        telemetry_keys: Dict[str, None] = {}
        swarm_keys: Dict[str, None] = {"log_timestamp": None, "log_index": None}
        event_keys: Dict[str, None] = {"log_timestamp": None, "log_index": None}
        rows = 0
        for row in self._iter_rows(filepath):
            rows += 1
            for key in row:
                if key == "swarm_events":
                    for event in row[key]:
                        event_keys.update(dict.fromkeys(event))
                elif key.startswith("swarm_"):
                    swarm_keys[key] = None
                else:
                    telemetry_keys[key] = None
        if rows == 0:
            return None

        def telemetry_rows():
            yield from self._iter_rows(filepath)

        def swarm_rows():
            for row in self._iter_rows(filepath):
                if any(key.startswith("swarm_") for key in row):
                    yield row

        def event_rows():
            for row in self._iter_rows(filepath):
                for event in row.get("swarm_events") or []:
                    yield dict(event, log_timestamp=row.get("log_timestamp"), log_index=row.get("log_index"))

        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
            # ZipFile allows only one entry open for writing at a time.
            for name, keys, source in (("telemetry.csv", telemetry_keys, telemetry_rows),
                                       ("swarm.csv", swarm_keys, swarm_rows),
                                       ("events.csv", event_keys, event_rows)):
                with archive.open(name, "w") as raw:
                    text = io.TextIOWrapper(raw, encoding="utf-8", newline="")
                    writer = csv.DictWriter(text, fieldnames=list(keys), extrasaction="ignore")
                    writer.writeheader()
                    writer.writerows(source())
                    text.flush()
                    text.detach()
        return buffer.getvalue()

    @staticmethod
    def _iter_rows(filepath: Path):
        with open(filepath, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line:
                    try:
                        yield json.loads(line)
                    except json.JSONDecodeError:
                        continue

    # ─── Internal ────────────────────────────────────────────────

    async def _capture_loop(self) -> None:
        """Periodically sample telemetry and write to JSONL."""
        # Sleep to a fixed schedule so sample time does not stretch the period.
        next_tick = time.monotonic()
        while True:
            try:
                next_tick += SAMPLE_INTERVAL_S
                delay = next_tick - time.monotonic()
                if delay < 0:
                    # Fell behind (slow disk, busy loop): skip ahead instead of bursting.
                    next_tick = time.monotonic()
                    delay = 0.0
                await asyncio.sleep(delay)
                if self._telemetry_source is None or self._file is None:
                    continue

                latest = self._telemetry_source.get_latest()
                if latest is None:
                    continue

                record = {
                    "log_timestamp": datetime.now(timezone.utc).isoformat(
                        timespec="milliseconds"
                    ),
                    "log_index": self._active_session.data_count if self._active_session else 0,
                }

                # Flatten all slot data into the record
                if isinstance(latest, dict):
                    for slot_key, slot_data in latest.items():
                        if isinstance(slot_data, dict):
                            prefix = slot_key  # e.g. "slot_1"
                            for k, v in slot_data.items():
                                record[f"{prefix}_{k}"] = v
                        else:
                            record[slot_key] = slot_data
                else:
                    record["data"] = str(latest)

                try:
                    record.update(self._swarm_fields())
                except Exception as exc:
                    # Telemetry must still be logged if the swarm snapshot fails.
                    record["swarm_log_error"] = str(exc)

                line = json.dumps(record, default=str)
                self._file.write(line + "\n")
                self._file.flush()

                if self._active_session:
                    self._active_session.data_count += 1

            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.error("Logging capture error: %s", exc)

    def _latest_swarm_event_id(self) -> Optional[int]:
        if self._swarm_source is None:
            return None
        try:
            events = self._swarm_source.store.events()
        except Exception:
            return None
        return max((e["id"] for e in events), default=None)

    def _swarm_fields(self) -> Dict[str, Any]:
        """Flatten dispatcher and companion state into ``swarm_*`` columns."""
        if self._swarm_source is None:
            return {}
        snap = self._swarm_source.snapshot()
        plan = snap.get("plan") or {}
        tasks = snap.get("tasks") or []
        record: Dict[str, Any] = {
            "swarm_phase": snap.get("phase"),
            "swarm_error": snap.get("error") or None,
            "swarm_mission_id": plan.get("mission_id"),
            "swarm_version": plan.get("version"),
            "swarm_flight_started": bool(snap.get("flight_started")),
            "swarm_ready_to_start": snap.get("ready_to_start"),
            "swarm_replanning": snap.get("replanning"),
            "swarm_blockers": "; ".join(snap.get("blockers") or []) or None,
        }
        counts: Dict[str, int] = {}
        for task in tasks:
            counts[task["status"]] = counts.get(task["status"], 0) + 1
        for status, count in sorted(counts.items()):
            record[f"swarm_tasks_{status.lower()}"] = count

        drones = {d["drone_id"]: d for d in snap.get("drones") or []}
        for slot, drone in drones.items():
            prefix = f"swarm_uav{slot}"
            for field in SWARM_DRONE_FIELDS:
                record[f"{prefix}_{field}"] = drone.get(field)
            task = drone.get("task") or {}
            target = task.get("target") or {}
            record[f"{prefix}_task_id"] = task.get("task_id")
            record[f"{prefix}_task_status"] = task.get("status")
            record[f"{prefix}_target_lat"] = target.get("lat")
            record[f"{prefix}_target_lon"] = target.get("lon")
            record[f"{prefix}_target_alt_m"] = target.get("alt_m")
            apf = drone.get("apf") or {}
            record[f"{prefix}_apf_active"] = apf.get("active")
            record[f"{prefix}_apf_role"] = apf.get("role")
            for key in ("d_ij", "d_cpa", "t_cpa", "offset_m"):
                record[f"{prefix}_apf_{key}"] = apf.get(key)

        record["swarm_separation_m"] = self._separation_m(*drones.values()) if len(drones) == 2 else None

        events = [e for e in snap.get("events") or []
                  if self._last_swarm_event_id is None or e["id"] > self._last_swarm_event_id]
        if events:
            self._last_swarm_event_id = max(e["id"] for e in events)
            record["swarm_events"] = sorted(events, key=lambda e: e["id"])
        return record

    @staticmethod
    def _separation_m(a: dict, b: dict) -> Optional[float]:
        """3D distance on MSL altitude, the same measure the companions enforce."""
        if not (a.get("connected") and b.get("connected")):
            return None
        try:
            from mission_scripts.swarm_protocol import distance_m
            horizontal = distance_m(a["lat"], a["lon"], b["lat"], b["lon"])
            vertical = (a.get("alt_msl_m") or 0) - (b.get("alt_msl_m") or 0)
        except (KeyError, TypeError, ValueError):
            return None
        return round((horizontal ** 2 + vertical ** 2) ** 0.5, 2)

    def _load_manifest(self) -> List[dict]:
        if not SESSIONS_FILE.exists():
            return []
        try:
            with open(SESSIONS_FILE, "r", encoding="utf-8") as f:
                return json.load(f)
        except (json.JSONDecodeError, OSError):
            return []

    def _write_manifest(self, sessions: List[dict]) -> None:
        with open(SESSIONS_FILE, "w", encoding="utf-8") as f:
            json.dump(sessions, f, indent=2, ensure_ascii=False)

    def _save_session_to_manifest(self, session: LoggingSession) -> None:
        manifest = self._load_manifest()
        # Update if exists, else append
        found = False
        for i, entry in enumerate(manifest):
            if entry["id"] == session.id:
                manifest[i] = session.to_dict()
                found = True
                break
        if not found:
            manifest.append(session.to_dict())
        self._write_manifest(manifest)

    async def shutdown(self) -> None:
        """Gracefully stop any active session on app shutdown."""
        if self._active_session:
            await self.stop_session()
