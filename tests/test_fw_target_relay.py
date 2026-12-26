"""Fixed-wing triggers reach the copter swarm: live append, or upload after 3 targets."""
import json
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import test_waypoint_dispatch as dispatch_cases
from app.services.mission.fw_target_relay import FixedWingTargetRelay
from app.services.mission.waypoint_scheduler import WaypointScheduler
from app.services.telemetry.waypoint_triggers import WaypointTriggerStore
from mission_scripts.swarm_protocol import safety_hash
from test_waypoint_triggers import encode, trigger


def target(wp, lat=-7.0008, lon=110.0008, slot=1, mission="misi_wp_001"):
    payload = trigger(wp=wp, lat=lat, mission=mission)
    payload["waypoint"]["longitude_deg"] = payload["position"]["longitude_deg"] = lon
    return slot, encode(payload)


class RelayTests(unittest.IsolatedAsyncioTestCase):
    upload = dispatch_cases.DispatchTests.upload
    activate = dispatch_cases.DispatchTests.activate

    async def asyncSetUp(self):
        await dispatch_cases.DispatchTests.asyncSetUp(self)  # DRAFT "mission-test" v1, 2 waypoints
        self.triggers = WaypointTriggerStore(str(Path(self.tmp.name) / "triggers.sqlite3"))
        self.relay = FixedWingTargetRelay(self.triggers, self.scheduler, self.settings,
                                          mission_config_path=Path(self.tmp.name) / "mission_config.json")

    async def asyncTearDown(self):
        self.triggers.close()
        await dispatch_cases.DispatchTests.asyncTearDown(self)

    def receive(self, *packets):
        for slot, data in packets:
            self.triggers.handle(slot, data)

    def statuses(self):
        return [e["relay_status"] for e in self.triggers.events()]

    def sent(self):
        return [kind for _, kind, _ in self.link.sent]

    async def test_active_mission_appends_each_trigger_immediately(self):
        await self.activate()
        self.receive(target("WP1"))
        await self.relay.tick()

        tasks = self.scheduler.state["tasks"]
        self.assertEqual(self.scheduler.state["plan"]["version"], 2)
        self.assertEqual(tasks[-1]["task_id"], "fw1-misi_wp_001-WP1")
        self.assertEqual((tasks[-1]["lat"], tasks[-1]["alt_m"]), (-7.0008, 10))
        self.assertEqual(self.statuses(), ["RELAYED"])
        self.assertEqual(self.sent().count("PLAN_APPEND"), 2)

        await self.relay.tick()  # nothing pending: no second append
        self.assertEqual(len(self.scheduler.state["tasks"]), 3)

    async def test_sequence_follows_fixed_wing_waypoint_numbers_not_arrival(self):
        # The aircraft passes WP10, WP3, WP2 of the second mission before WP1 of the first.
        self.receive(target("WP2", lat=-7.0002, mission="misi_a"))
        self.receive(target("WP10", lat=-7.0003, mission="misi_b"), target("WP3", lat=-7.0004, mission="misi_b"))
        self.receive(target("WP2", lat=-7.0005, mission="misi_b"), target("WP1", lat=-7.0006, mission="misi_a"))
        await self.relay.tick()

        plan = self.scheduler.state["plan"]
        self.assertEqual([w["task_id"] for w in plan["waypoints"]], [
            "wp-1", "wp-2",  # the operator's own waypoints keep their place
            "fw1-misi_a-WP1", "fw1-misi_a-WP2", "fw1-misi_b-WP2", "fw1-misi_b-WP3", "fw1-misi_b-WP10"])
        self.assertEqual([w["sequence"] for w in plan["waypoints"]], list(range(1, 8)))

        # A later trigger of the first mission slots in by number on the next unflown revision.
        self.receive(target("WP3", lat=-7.0007, mission="misi_a"), target("WP4", lat=-7.0008, mission="misi_a"),
                     target("WP1", lat=-7.0009, mission="misi_b"))
        await self.relay.tick()
        self.assertEqual([w["task_id"] for w in self.scheduler.state["plan"]["waypoints"]][2:], [
            "fw1-misi_a-WP1", "fw1-misi_a-WP2", "fw1-misi_a-WP3", "fw1-misi_a-WP4",
            "fw1-misi_b-WP1", "fw1-misi_b-WP2", "fw1-misi_b-WP3", "fw1-misi_b-WP10"])

    async def test_live_append_orders_each_batch(self):
        await self.activate()
        self.receive(target("WP3", lat=-7.0002), target("WP1", lat=-7.0003), target("WP2", lat=-7.0004))
        await self.relay.tick()
        tasks = self.scheduler.state["plan"]["waypoints"][2:]
        self.assertEqual([w["task_id"] for w in tasks],
                         ["fw1-misi_wp_001-WP1", "fw1-misi_wp_001-WP2", "fw1-misi_wp_001-WP3"])
        self.assertEqual([w["sequence"] for w in tasks], [3, 4, 5])

    async def test_grounded_mission_waits_for_three_then_extends_and_uploads_without_start(self):
        self.receive(target("WP1"), target("WP2", lat=-7.0009))
        await self.relay.tick()
        self.assertEqual(self.statuses(), ["PENDING", "PENDING"])
        self.assertEqual(self.sent(), [])

        self.receive(target("WP3", lat=-7.001))
        await self.relay.tick()

        plan = self.scheduler.state["plan"]
        self.assertEqual((plan["mission_id"], plan["version"]), ("mission-test", 2))
        self.assertEqual([w["task_id"] for w in plan["waypoints"]],
                         ["wp-1", "wp-2", "fw1-misi_wp_001-WP1", "fw1-misi_wp_001-WP2", "fw1-misi_wp_001-WP3"])
        self.assertEqual([w["sequence"] for w in plan["waypoints"]], [1, 2, 3, 4, 5])
        self.assertEqual(self.scheduler.state["phase"], "UPLOADED")
        self.assertEqual(self.sent(), ["PLAN_SYNC", "PLAN_SYNC"])
        self.assertEqual(self.statuses(), ["RELAYED"] * 3)

    def enable_autostart(self):
        self.relay.settings = self.settings.model_copy(update={"WAYPOINT_TRIGGER_AUTO_START": True})

    def three_targets(self):
        self.receive(target("WP1"), target("WP2", lat=-7.0009), target("WP3", lat=-7.001))

    async def test_autostart_starts_the_uploaded_plan_through_the_start_gate(self):
        self.enable_autostart()
        self.three_targets()
        await self.relay.tick()

        self.assertEqual(self.scheduler.state["phase"], "PREPARING")
        self.assertTrue(self.scheduler.state["flight_started"])
        self.assertEqual(self.sent()[:2], ["PLAN_SYNC", "PLAN_SYNC"])
        self.assertEqual(self.sent()[2:].count("PREPARE"), 2)
        self.assertIsNone(self.relay.autostart)

    async def test_autostart_waits_for_interlocks_then_gives_start_back_to_operator(self):
        self.enable_autostart()
        self.link.states[4]["battery_pct"] = 10  # below the 25 % limit
        self.three_targets()
        await self.relay.tick()
        self.assertEqual(self.scheduler.state["phase"], "UPLOADED")
        self.assertIsNotNone(self.relay.autostart)  # retried on the next ticks

        self.link.states[4]["battery_pct"] = 80
        await self.relay.tick()
        self.assertEqual(self.scheduler.state["phase"], "PREPARING")

    async def test_autostart_expires_and_never_starts_late(self):
        self.enable_autostart()
        self.link.states[4]["battery_pct"] = 10
        self.three_targets()
        await self.relay.tick()
        mission, version, _ = self.relay.autostart
        self.relay.autostart = (mission, version, time.monotonic() - 1)
        with self.assertLogs("app.services.mission.fw_target_relay", "WARNING") as logs:
            await self.relay.tick()
        self.assertIn("abandoned", logs.output[0])
        self.link.states[4]["battery_pct"] = 80
        await self.relay.tick()
        self.assertEqual(self.scheduler.state["phase"], "UPLOADED")
        self.assertNotIn("PREPARE", self.sent())

    async def test_autostart_cancelled_when_operator_acts_first(self):
        self.enable_autostart()
        self.link.states[4]["battery_pct"] = 10
        self.three_targets()
        await self.relay.tick()
        plan = self.scheduler.state["plan"]
        await self.scheduler.action(plan["mission_id"], plan["version"], "abort", "CONFIRM_ABORT")
        self.link.states[4]["battery_pct"] = 80
        await self.relay.tick()
        self.assertIsNone(self.relay.autostart)
        self.assertNotIn("PREPARE", self.sent())

    async def test_six_target_threshold_counts_targets_already_in_the_unflown_plan(self):
        self.three_targets()  # default threshold 3: uploaded, not started
        await self.relay.tick()
        self.assertEqual(self.scheduler.state["phase"], "UPLOADED")
        uploads = self.sent().count("PLAN_SYNC")

        self.relay.settings = self.settings.model_copy(update={
            "WAYPOINT_TRIGGER_MIN_UPLOAD": 6, "WAYPOINT_TRIGGER_AUTO_START": True})
        self.receive(target("WP4", lat=-7.0011), target("WP5", lat=-7.0012))
        await self.relay.tick()
        self.assertIn("5/6", self.relay.waiting)
        self.assertEqual(self.sent().count("PLAN_SYNC"), uploads)  # nothing re-sent while collecting

        self.receive(target("WP6", lat=-7.0013))
        await self.relay.tick()
        fixed_wing = [w["task_id"] for w in self.scheduler.state["plan"]["waypoints"] if w["task_id"].startswith("fw")]
        self.assertEqual(fixed_wing, [f"fw1-misi_wp_001-WP{i}" for i in range(1, 7)])
        self.assertEqual(self.scheduler.state["phase"], "PREPARING")

    async def test_without_autostart_upload_never_starts(self):
        self.three_targets()
        await self.relay.tick()
        await self.relay.tick()
        self.assertEqual(self.scheduler.state["phase"], "UPLOADED")
        self.assertNotIn("PREPARE", self.sent())

    async def test_flown_mission_is_replaced_by_new_fixed_wing_mission(self):
        self.scheduler.state.update(phase="COMPLETED", flight_started=True)
        self.receive(target("WP1"), target("WP2", lat=-7.0009), target("WP3", lat=-7.001))
        await self.relay.tick()

        plan = self.scheduler.state["plan"]
        self.assertTrue(plan["mission_id"].startswith("fw-"))
        self.assertEqual(plan["version"], 1)
        self.assertEqual(len(plan["waypoints"]), 3)
        self.assertEqual(self.scheduler.state["phase"], "UPLOADED")

    async def test_no_plan_uses_copter_endpoints_from_mission_config(self):
        self.scheduler.store.close()
        self.scheduler = WaypointScheduler(self.link, self.settings.model_copy(
            update={"SWARM_STORE_PATH": str(Path(self.tmp.name) / "empty.sqlite3")}))
        self.relay.scheduler = self.scheduler
        self.receive(target("WP1"), target("WP2", lat=-7.0009), target("WP3", lat=-7.001))

        await self.relay.tick()
        self.assertEqual(self.scheduler.state["plan"], {})
        self.assertIn("Edit Connection", self.relay.waiting)

        self.relay.mission_config_path.write_text(json.dumps({"uavs": {
            "3": {"raspi_ip": "127.0.0.1", "mission_udp_port": 14560},
            "4": {"raspi_ip": "127.0.0.1", "mission_udp_port": 14561}}}))
        await self.relay.tick()
        self.assertEqual(self.scheduler.state["phase"], "UPLOADED")
        self.assertEqual(self.link.endpoints["3"], {"host": "127.0.0.1", "port": 14560})

    async def test_outside_geofence_rejected_and_stale_expired_without_blocking_others(self):
        await self.activate()
        self.receive(target("WP1", lat=-7.02))  # ~2.2 km from a 500 m geofence
        await self.relay.tick()
        self.assertEqual(self.statuses(), ["REJECTED"])
        self.assertIn("geofence", self.triggers.events()[0]["relay_detail"])

        self.receive(target("WP2"))
        with patch("app.services.mission.fw_target_relay.time.time", return_value=time.time() + 4000):
            await self.relay.tick()
        # Rejected targets are rechecked until they age out like any other.
        self.assertEqual(self.statuses(), ["EXPIRED", "EXPIRED"])
        self.assertEqual(len(self.scheduler.state["tasks"]), 2)

    async def test_rejected_target_is_relayed_once_geofence_is_fixed(self):
        await self.activate()
        self.receive(target("WP1", lat=-7.02))  # outside the 500 m geofence
        await self.relay.tick()
        await self.relay.tick()  # unchanged rejection is not rewritten every tick
        self.assertEqual(self.statuses(), ["REJECTED"])

        self.scheduler.safety["radius_m"] = 3000  # operator widens the geofence...
        for state in self.link.states.values():  # ...and the companions' site.json to match
            state["safety_hash"] = safety_hash(self.scheduler.safety)
        await self.relay.tick()

        self.assertEqual(self.statuses(), ["RELAYED"])
        self.assertEqual(self.scheduler.state["tasks"][-1]["task_id"], "fw1-misi_wp_001-WP1")

    async def test_busy_copter_phase_keeps_triggers_pending(self):
        self.scheduler.state["phase"] = "PREPARING"
        self.receive(target("WP1"), target("WP2", lat=-7.0009), target("WP3", lat=-7.001))
        await self.relay.tick()
        self.assertEqual(self.statuses(), ["PENDING"] * 3)
        self.assertEqual(self.sent(), [])

    async def test_same_waypoint_from_both_fixed_wings_becomes_two_tasks(self):
        await self.activate()
        self.receive(target("WP1", slot=1), target("WP1", lat=-7.0009, slot=2))
        await self.relay.tick()
        self.assertEqual([t["task_id"] for t in self.scheduler.state["tasks"][2:]],
                         ["fw1-misi_wp_001-WP1", "fw2-misi_wp_001-WP1"])


if __name__ == "__main__":
    unittest.main()
