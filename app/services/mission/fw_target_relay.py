"""Fixed-wing waypoint triggers become copter swarm waypoints without operator action.

While the copter mission is ACTIVE/HELD every trigger is appended live and the scheduler
gives it to the nearest copter. Otherwise triggers wait until WAYPOINT_TRIGGER_MIN_UPLOAD
of them are collected, then they are saved into a plan and uploaded. With
WAYPOINT_TRIGGER_AUTO_START the relay then presses START itself, through the scheduler's
own START gate (every interlock still applies); otherwise START stays an operator action.
A trigger is marked RELAYED only once its task exists in the scheduler, so a lost append
or a restart re-sends it instead of dropping it.
"""
from __future__ import annotations

import asyncio
import json
import logging
import math
import re
import time
from datetime import datetime
from pathlib import Path

from mission_scripts.swarm_protocol import validate_safety, validate_target
from app.schemas.waypoint_dispatch import DispatchPlan
from app.services.mission.waypoint_scheduler import EDITABLE, MissionConflict

logger = logging.getLogger(__name__)

MAX_WAYPOINTS = 200
FW_TASK = re.compile(r"^fw(\d+)-(.+)-WP(\d+)$")
# Companions report the synced plan back over telemetry shortly after the upload ACK;
# interlocks still failing after this long hand START back to the operator.
AUTO_START_WINDOW_S = 15


def task_id_for(event):
    return f"fw{event['slot']}-{event['mission_id']}-{event['waypoint']['waypoint_id']}"


class FixedWingTargetRelay:
    def __init__(self, triggers, scheduler, settings, mission_config_path=None):
        self.triggers, self.scheduler, self.settings = triggers, scheduler, settings
        self.mission_config_path = (
            Path(mission_config_path)
            if mission_config_path is not None
            else Path(__file__).resolve().parents[3] / "mission_config.json"
        )
        self.worker = None
        self.waiting = ""
        self.autostart = None  # (mission_id, version, monotonic deadline) uploaded by the relay

    async def start(self):
        self.worker = asyncio.create_task(self.run(), name="fw-target-relay")

    async def close(self):
        if self.worker:
            self.worker.cancel()
            await asyncio.gather(self.worker, return_exceptions=True)

    async def run(self):
        while True:
            try:
                await self.tick()
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("Fixed-wing target relay tick failed; triggers stay pending")
            await asyncio.sleep(1)

    def wait(self, reason):
        if reason != self.waiting:
            logger.info("Fixed-wing targets waiting: %s", reason)
        self.waiting = reason

    def fw_order(self):
        """Sort key for fixed-wing waypoints: missions in the order they first triggered, then the
        waypoint number of the fixed-wing's waypoints.json (WP2 before WP10), then the slot.
        Trigger arrival order says nothing about it: the aircraft passes points in any order."""
        first_seen = {}
        for event in self.triggers.events():
            first_seen[event["mission_id"]] = min(first_seen.get(event["mission_id"], math.inf), event["received_at"])

        def key(wp):
            slot, mission, number = FW_TASK.match(wp["task_id"]).groups()
            return first_seen.get(mission, math.inf), mission, int(number), int(slot)
        return key

    def mark(self, targets, status, detail):
        for event, _ in targets:
            self.triggers.mark_relay(event["slot"], event["event_id"], status, detail)

    async def tick(self):
        await self.try_autostart()
        pending = self.triggers.pending_relay()
        if not pending:
            self.waiting = ""
            return
        scheduler = self.scheduler
        try:
            validate_safety(scheduler.safety)
        except ValueError as exc:
            return self.wait(f"copter geofence/safety not configured: {exc}")
        plan = scheduler.state["plan"]
        # Tasks, not plan waypoints: an uncommitted append is already in the plan.
        known = {t["task_id"] for t in scheduler.state["tasks"]}
        targets, seen = [], set()
        now = time.time()
        for event in pending:
            wp = {"task_id": task_id_for(event), "lat": event["waypoint"]["latitude_deg"],
                  "lon": event["waypoint"]["longitude_deg"], "alt_m": self.settings.WAYPOINT_TRIGGER_COPTER_ALT_M}
            if wp["task_id"] in known:
                self.mark([(event, wp)], "RELAYED", f"{plan['mission_id']} v{plan['version']}")
                continue
            if now - event["received_at"] > self.settings.WAYPOINT_TRIGGER_RELAY_MAX_AGE_S:
                self.mark([(event, wp)], "EXPIRED", "too old to send to copters")
                continue
            try:
                validate_target(wp, scheduler.safety)
            except ValueError as exc:
                if (event["relay_status"], event["relay_detail"]) != ("REJECTED", str(exc)):
                    self.mark([(event, wp)], "REJECTED", str(exc))
                continue
            if event["relay_status"] == "REJECTED":
                self.mark([(event, wp)], "PENDING", "")  # limits changed; target now valid
            if wp["task_id"] not in seen:
                seen.add(wp["task_id"])
                targets.append((event, wp))
        if not targets:
            self.waiting = ""
            return
        phase = scheduler.state["phase"]
        if phase in ("ACTIVE", "HELD"):
            await self.append(targets)
        elif phase not in EDITABLE:
            self.wait(f"copter mission is {phase}")
        else:
            # Targets already in an unflown plan count too: the threshold is the total the
            # copters take off with, not the size of the next batch.
            unflown = self.unflown_plan()
            collected = len(targets) + sum(1 for w in (unflown or {}).get("waypoints", []) if FW_TASK.match(w["task_id"]))
            if collected < self.settings.WAYPOINT_TRIGGER_MIN_UPLOAD:
                self.wait(f"{collected}/{self.settings.WAYPOINT_TRIGGER_MIN_UPLOAD} targets collected before upload")
            else:
                await self.plan_and_upload(targets)

    async def append(self, targets):
        if not self.scheduler.snapshot()["append_allowed"]:
            return self.wait("live append unavailable (companion link, PLAN_APPEND, pending sync or 200-waypoint limit)")
        plan = self.scheduler.state["plan"]
        base = len(plan["waypoints"])
        # Airborne revisions are append-only: only the new batch can be put in order.
        order = self.fw_order()
        targets = sorted(targets, key=lambda t: order(t[1]))[:MAX_WAYPOINTS - base]
        waypoints = [dict(wp, sequence=base + i + 1) for i, (_, wp) in enumerate(targets)]
        try:
            await self.scheduler.append_waypoints(plan["mission_id"], plan["version"], waypoints)
        except ValueError as exc:  # includes MissionConflict
            return self.wait(f"append refused: {exc}")
        # A failed companion ACK leaves the append pending and the swarm in hold; the next
        # tick marks the targets once the operator's retry commits them.
        if not self.scheduler.state.get("append_pending"):
            self.waiting = ""
            committed = self.scheduler.state["plan"]
            self.mark(targets, "RELAYED", f"{committed['mission_id']} v{committed['version']}")
            logger.info("Appended %d fixed-wing target(s) to copter mission %s", len(targets), plan["mission_id"])

    def unflown_plan(self):
        """The current plan if it has not flown yet (it is extended), else None (it is replaced)."""
        state = self.scheduler.state
        if state["plan"] and not state.get("flight_started") and state["phase"] not in ("COMPLETED", "ABORTED"):
            return state["plan"]
        return None

    async def plan_and_upload(self, targets):
        previous = self.scheduler.state["plan"]
        if self.unflown_plan():
            # Unflown operator plan: extend it rather than replace it.
            mission_id, version = previous["mission_id"], previous["version"] + 1
            base, endpoints = previous["waypoints"], previous["endpoints"]
        else:
            mission_id, version, base = datetime.now().strftime("fw-%Y%m%d-%H%M%S"), 1, []
            # Edit Connection is current (e.g. SITL vs real Pi); the last plan may be stale.
            endpoints = self.configured_endpoints() or (previous.get("endpoints") if previous else None)
            if not endpoints:
                return self.wait("configure copter companion IP and Mission UDP Port in Edit Connection")
        order = self.fw_order()
        targets = sorted(targets, key=lambda t: order(t[1]))[:MAX_WAYPOINTS - len(base)]
        if not targets:
            return self.wait("copter plan already holds 200 waypoints")
        # Unflown plan: re-sort every fixed-wing waypoint, not only the new ones; the
        # operator's own waypoints stay first in their order.
        manual = [w for w in base if not FW_TASK.match(w["task_id"])]
        fixed_wing = sorted([*(w for w in base if FW_TASK.match(w["task_id"])), *(wp for _, wp in targets)], key=order)
        waypoints = [dict(w, sequence=i + 1) for i, w in enumerate([*manual, *fixed_wing])]
        try:
            plan = DispatchPlan(mission_id=mission_id, version=version, waypoints=waypoints, endpoints=endpoints)
            await self.scheduler.save_plan(plan.model_dump(mode="json"))
        except ValueError as exc:  # MissionConflict, plan validation, endpoint schema
            return self.wait(f"plan refused: {exc}")
        self.waiting = ""
        self.mark(targets, "RELAYED", f"{mission_id} v{version}")
        try:
            result = await self.scheduler.action(mission_id, version, "upload")
        except ValueError as exc:
            logger.warning("Fixed-wing targets saved in %s v%d but upload refused: %s", mission_id, version, exc)
            return
        logger.info("Fixed-wing targets: %s v%d with %d new target(s), upload %s", mission_id, version,
                    len(targets), result["phase"])
        if self.settings.WAYPOINT_TRIGGER_AUTO_START and result["phase"] == "UPLOADED":
            self.autostart = (mission_id, version, time.monotonic() + AUTO_START_WINDOW_S)
            await self.try_autostart()

    async def try_autostart(self):
        """START a plan this relay uploaded, once the scheduler's START interlocks pass."""
        if not self.autostart:
            return
        mission_id, version, deadline = self.autostart
        plan = self.scheduler.state["plan"]
        if ((plan.get("mission_id"), plan.get("version")) != (mission_id, version)
                or self.scheduler.state["phase"] != "UPLOADED"):
            self.autostart = None  # plan replaced, or the operator already acted on it
            return
        blockers = self.scheduler.snapshot()["blockers"]
        if not blockers:
            try:
                await self.scheduler.action(mission_id, version, "start", "CONFIRM_START")
            except ValueError as exc:  # route planning, a lock held by another mutation
                blockers = [str(exc)]
            else:
                self.autostart = None
                logger.info("Auto-started copter mission %s v%d after fixed-wing upload", mission_id, version)
                return
        if time.monotonic() >= deadline:
            self.autostart = None
            logger.warning("Auto-start %s v%d abandoned; START is up to the operator: %s",
                           mission_id, version, "; ".join(blockers))

    def configured_endpoints(self):
        """Copter companions from mission_config.json (written by Edit Connection)."""
        try:
            uavs = json.loads(self.mission_config_path.read_text(encoding="utf-8")).get("uavs", {})
            return {slot: {"host": uavs[str(slot)]["raspi_ip"], "port": int(uavs[str(slot)]["mission_udp_port"])}
                    for slot in (3, 4)}
        except (OSError, ValueError, KeyError, TypeError):
            return None
