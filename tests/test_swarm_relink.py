"""A flown, aborted mission whose companions are unreachable can be re-pointed (e.g. real Pi -> SITL)."""
import unittest

import test_waypoint_dispatch as dispatch_cases
from app.services.mission.waypoint_scheduler import MissionConflict
from mission_scripts.swarm_protocol import digest

SITL = {"host": "127.0.0.1", "port": 15560}


class RelinkTests(unittest.IsolatedAsyncioTestCase):
    asyncSetUp = dispatch_cases.DispatchTests.asyncSetUp
    asyncTearDown = dispatch_cases.DispatchTests.asyncTearDown

    def flown_and_unreachable(self):
        self.scheduler.state.update(phase="ABORTED", flight_started=True)
        for state in self.link.states.values():
            state["connected"] = False

    async def test_unreachable_flown_mission_is_relinked_without_changing_plan(self):
        self.flown_and_unreachable()
        self.assertTrue(self.scheduler.owns_copters())
        wire_hash = digest(self.scheduler.wire_plan())

        await self.scheduler.relink(3, SITL)

        self.assertEqual(self.scheduler.state["plan"]["endpoints"]["3"], SITL)
        self.assertEqual(self.scheduler.state["plan"]["endpoints"]["4"], {"host": "127.0.0.1", "port": 14561})
        self.assertEqual(self.link.endpoints["3"], SITL)
        self.assertEqual(digest(self.scheduler.wire_plan()), wire_hash)
        self.assertEqual(self.link.sent, [])  # re-pointing never commands a copter
        self.assertEqual(self.scheduler.store.events()[0]["type"], "ENDPOINT_RELINKED")  # newest first

    async def test_connected_or_flying_copter_cannot_be_relinked(self):
        self.scheduler.state.update(phase="ABORTED", flight_started=True)  # still connected
        with self.assertRaises(MissionConflict):
            await self.scheduler.relink(3, SITL)
        self.flown_and_unreachable()
        self.scheduler.state["phase"] = "ACTIVE"
        with self.assertRaises(MissionConflict):
            await self.scheduler.relink(3, SITL)

    async def test_recovery_relink_requires_confirmation_and_keeps_mission_locked(self):
        self.scheduler.state.update(phase="RECOVERY_REQUIRED", flight_started=True)
        for state in self.link.states.values():
            state["connected"] = False

        with self.assertRaises(MissionConflict):
            await self.scheduler.relink(3, SITL)

        await self.scheduler.relink(3, SITL, confirm_grounded=True)

        self.assertEqual(self.scheduler.state["phase"], "RECOVERY_REQUIRED")
        self.assertEqual(self.scheduler.state["plan"]["endpoints"]["3"], SITL)
        self.assertEqual(self.link.endpoints["3"], SITL)
        self.assertEqual(self.link.sent, [])
        self.assertEqual(
            self.scheduler.store.events()[0]["recovery_grounded_confirmation"],
            True,
        )

    async def test_recovery_relink_can_update_offline_slot_if_peer_reconnects(self):
        self.scheduler.state.update(phase="RECOVERY_REQUIRED", flight_started=True)
        for state in self.link.states.values():
            state["connected"] = False
        self.link.states[4]["connected"] = True

        await self.scheduler.relink(3, SITL, confirm_grounded=True)

        self.assertEqual(self.scheduler.state["plan"]["endpoints"]["3"], SITL)
        self.assertEqual(self.scheduler.state["plan"]["endpoints"]["4"], {"host": "127.0.0.1", "port": 14561})

    async def test_both_copters_cannot_share_an_endpoint(self):
        self.flown_and_unreachable()
        with self.assertRaises(MissionConflict):
            await self.scheduler.relink(3, {"host": "127.0.0.1", "port": 14561})


if __name__ == "__main__":
    unittest.main()
