import asyncio
import json
import tempfile
import unittest
from pathlib import Path

from app.routers import control


class MissionConfigSaveTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.original_path = control._MISSION_CONFIG_PATH
        self.original_lock = control._MISSION_CONFIG_LOCK
        self.original_dispatcher = control.dispatcher_instance
        control._MISSION_CONFIG_PATH = Path(self.temp_dir.name) / "mission_config.json"
        control._MISSION_CONFIG_LOCK = asyncio.Lock()
        control.dispatcher_instance = None

    async def asyncTearDown(self):
        control._MISSION_CONFIG_PATH = self.original_path
        control._MISSION_CONFIG_LOCK = self.original_lock
        control.dispatcher_instance = self.original_dispatcher
        self.temp_dir.cleanup()

    async def test_parallel_saves_preserve_both_copter_endpoints(self):
        requests = [
            control.MissionConfigRequest(slot=3, raspi_ip="100.95.70.29", mission_udp_port=15560),
            control.MissionConfigRequest(slot=4, raspi_ip="100.95.70.29", mission_udp_port=15561),
        ]

        await asyncio.gather(*(control.save_mission_config(request) for request in requests))

        saved = json.loads(control._MISSION_CONFIG_PATH.read_text(encoding="utf-8"))
        self.assertEqual(saved["uavs"]["3"], {"raspi_ip": "100.95.70.29", "mission_udp_port": 15560})
        self.assertEqual(saved["uavs"]["4"], {"raspi_ip": "100.95.70.29", "mission_udp_port": 15561})

    async def test_saved_config_relinks_an_existing_draft_plan(self):
        class Dispatcher:
            state = {"plan": {"endpoints": {}}}

            async def relink(self, slot, endpoint, confirm_grounded=False):
                self.relinked = (slot, endpoint)

        dispatcher = Dispatcher()
        control.dispatcher_instance = dispatcher
        request = control.MissionConfigRequest(slot=3, raspi_ip="100.95.70.29", mission_udp_port=15560)

        response = await control.save_mission_config(request)

        self.assertTrue(response["relink"]["success"])
        self.assertEqual(dispatcher.relinked, (3, {"host": "100.95.70.29", "port": 15560}))

    async def test_relink_rejection_does_not_discard_saved_config(self):
        class Dispatcher:
            state = {"plan": {"endpoints": {}}}

            async def relink(self, slot, endpoint, confirm_grounded=False):
                raise ValueError("mission is active")

        control.dispatcher_instance = Dispatcher()
        request = control.MissionConfigRequest(slot=4, raspi_ip="100.95.70.29", mission_udp_port=15561)

        response = await control.save_mission_config(request)

        saved = json.loads(control._MISSION_CONFIG_PATH.read_text(encoding="utf-8"))
        self.assertEqual(saved["uavs"]["4"]["mission_udp_port"], 15561)
        self.assertFalse(response["relink"]["success"])
        self.assertEqual(response["relink"]["detail"], "mission is active")

    async def test_recovery_relink_requires_explicit_ground_confirmation(self):
        class Dispatcher:
            state = {"phase": "RECOVERY_REQUIRED", "plan": {"endpoints": {}}}

            async def relink(self, slot, endpoint, confirm_grounded=False):
                if not confirm_grounded:
                    raise ValueError("Recovery relink requires explicit grounded/disarmed confirmation")

        control.dispatcher_instance = Dispatcher()
        request = control.MissionConfigRequest(slot=3, raspi_ip="100.95.70.29", mission_udp_port=15560)

        response = await control.save_mission_config(request)

        self.assertTrue(response["relink"]["requires_ground_confirmation"])

        confirmed_request = request.model_copy(update={"confirm_grounded": True})
        confirmed_response = await control.save_mission_config(confirmed_request)

        self.assertTrue(confirmed_response["relink"]["success"])


if __name__ == "__main__":
    unittest.main()
