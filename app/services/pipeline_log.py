"""Human-readable log of the fixed-wing -> base station -> copter pipeline.

diff() turns two state snapshots into log lines; PipelineLog keeps them in a ring buffer
for the GCS swarm panel (GET /api/swarm/pipeline-log) together with warnings from the
pipeline modules, e.g. rejected triggers, which only exist as log records.
tools/pipeline_log.py prints the same lines in a terminal.
"""
from __future__ import annotations

import asyncio
import logging
import threading
import time
import uuid
from collections import deque

logger = logging.getLogger(__name__)

LINK_STALE_S = 3  # same threshold as the GCS fixed-wing link indicator
WARNING_LOGGERS = (
    "app.services.telemetry.udp_telemetry",
    "app.services.telemetry.waypoint_triggers",
    "app.services.mission.fw_target_relay",
    "app.services.mission.waypoint_scheduler",
    "app.services.mavlink.swarm_link",
)
EMPTY = {"fw": {}, "triggers": [], "swarm": {"plan": {}, "phase": None, "drones": [], "tasks": [], "events": []}}


def link_state(link):
    if not link or not link.get("port"):
        return "TANPA PORT"
    if not link.get("listening"):
        return "PORT GAGAL DIBUKA"
    age = link.get("age_s")
    return "TERHUBUNG" if age is not None and age <= LINK_STALE_S else "TERPUTUS"


def diff(prev, cur):
    """(tag, text) lines for everything that changed between two snapshots; prev None = first view."""
    first = prev is None
    prev = prev or EMPTY
    lines = []

    for slot, link in sorted(cur["fw"].items()):
        state = link_state(link)
        if first or state != link_state(prev["fw"].get(slot)):
            lines.append(("FW" if state == "TERHUBUNG" else "WARN",
                          f"UAV{slot} fixed-wing {state} (JSON port {link.get('port') or '-'})"))

    old_triggers = {(t["slot"], t["event_id"]): t for t in prev["triggers"]}
    for t in cur["triggers"]:
        old = old_triggers.get((t["slot"], t["event_id"]))
        wp = t["waypoint"]
        name = f"UAV{t['slot']} {wp['waypoint_id']}"
        if old is None:
            lines.append(("FW", f"{name} TRIGGER ({wp['latitude_deg']:.7f}, {wp['longitude_deg']:.7f}) "
                                f"{t['distance_m']:.1f} m, misi {t['mission_id']}"
                                + (" [SIMULASI]" if t.get("simulation") else "")))
        elif t["receipts"] > old["receipts"]:
            lines.append(("FW", f"{name} dikirim ulang (diterima {t['receipts']}x), ACK diulang"))
        if old is None or (t["relay_status"], t["relay_detail"]) != (old["relay_status"], old["relay_detail"]):
            status, detail = t["relay_status"], t["relay_detail"]
            if status == "RELAYED":
                lines.append(("RELAY", f"{name} -> copter: {detail}"))
            elif status in ("REJECTED", "EXPIRED"):
                lines.append(("WARN", f"{name} {status} relay: {detail}"))
            elif not first:
                lines.append(("RELAY", f"{name} menunggu diteruskan ke copter"))

    swarm, old_swarm = cur["swarm"], prev["swarm"]
    plan, old_plan = swarm.get("plan") or {}, old_swarm.get("plan") or {}
    if (plan.get("mission_id"), plan.get("version")) != (old_plan.get("mission_id"), old_plan.get("version")):
        lines.append(("SWARM", f"Misi copter {plan.get('mission_id') or '-'} v{plan.get('version') or '-'} "
                               f"({len(plan.get('waypoints', []))} WP)"))
    if swarm.get("phase") != old_swarm.get("phase"):
        lines.append(("SWARM", f"Fase misi copter: {old_swarm.get('phase') or '-'} -> {swarm.get('phase')}"
                               + (f" ({swarm['error']})" if swarm.get("error") else "")))

    old_drones = {d["drone_id"]: d for d in old_swarm.get("drones", [])}
    for drone in swarm.get("drones", []):
        key = lambda d: (bool(d.get("connected")), d.get("phase"), d.get("armed"))
        old = old_drones.get(drone["drone_id"])
        if old is None or key(drone) != key(old):
            lines.append(("COPTER" if drone.get("connected") else "WARN",
                          f"UAV{drone['drone_id']} copter {'TERHUBUNG' if drone.get('connected') else 'TERPUTUS'} "
                          f"phase={drone.get('phase') or '-'} armed={drone.get('armed')}"))

    old_tasks = {t["task_id"]: t for t in old_swarm.get("tasks", [])}
    for task in swarm.get("tasks", []):
        old = old_tasks.get(task["task_id"])
        if old is None or (task["status"], task.get("owner_drone_id")) != (old["status"], old.get("owner_drone_id")):
            owner = f" oleh UAV{task['owner_drone_id']}" if task.get("owner_drone_id") else ""
            lines.append(("COPTER", f"Tugas {task['task_id']}: {task['status']}{owner}"))

    if not first:  # history is not replayed; only events newer than the last view
        seen = max((e["id"] for e in old_swarm.get("events", [])), default=0)
        for event in sorted(swarm.get("events", []), key=lambda e: e["id"]):
            if event["id"] > seen:
                details = {k: v for k, v in event.items() if k not in ("id", "at", "type", "mission_id", "mission_version")}
                lines.append(("SWARM", f"{event['type']} " + " ".join(f"{k}={v}" for k, v in details.items())))
    return lines


class _WarningHandler(logging.Handler):
    def __init__(self, log):
        super().__init__(logging.WARNING)
        self.log = log

    def emit(self, record):
        try:
            self.log.add("WARN", record.getMessage())
        except Exception:
            self.handleError(record)


class PipelineLog:
    def __init__(self, snapshot, interval_s=0.5, maxlen=500):
        self.snapshot = snapshot  # () -> {"fw", "triggers", "swarm"}
        self.interval_s = interval_s
        self.boot = uuid.uuid4().hex  # lets clients notice a backend restart (seq restarts)
        self.lines = deque(maxlen=maxlen)
        self.seq = 0
        self.lock = threading.Lock()  # warnings arrive from UDP receiver threads
        self.prev = None
        self.worker = None
        self.handler = _WarningHandler(self)

    def add(self, tag, text):
        with self.lock:
            self.seq += 1
            self.lines.append({"seq": self.seq, "at": time.time(), "tag": tag, "text": text})

    def since(self, after=0):
        with self.lock:
            return {"boot": self.boot, "last_seq": self.seq, "lines": [l for l in self.lines if l["seq"] > after]}

    def poll(self):
        cur = self.snapshot()
        for tag, text in diff(self.prev, cur):
            self.add(tag, text)
        self.prev = cur

    async def start(self):
        for name in WARNING_LOGGERS:
            logging.getLogger(name).addHandler(self.handler)
        self.worker = asyncio.create_task(self.run(), name="pipeline-log")

    async def run(self):
        while True:
            try:
                self.poll()
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.debug("Pipeline log snapshot failed", exc_info=True)
            await asyncio.sleep(self.interval_s)

    async def close(self):
        for name in WARNING_LOGGERS:
            logging.getLogger(name).removeHandler(self.handler)
        if self.worker:
            self.worker.cancel()
            await asyncio.gather(self.worker, return_exceptions=True)
