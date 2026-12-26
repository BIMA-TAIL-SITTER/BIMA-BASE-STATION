"""CLI pipeline log: change detection between API snapshots and log-tail filtering."""
import copy
import logging
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from app.services.pipeline_log import PipelineLog, diff
from tools.pipeline_log import LogTail


def snapshot():
    return {
        "fw": {"1": {"port": 5001, "listening": True, "age_s": 0.4},
               "2": {"port": 5002, "listening": True, "age_s": None}},
        "triggers": [],
        "swarm": {"plan": {"mission_id": "fw-1", "version": 1, "waypoints": [{}]}, "phase": "UPLOADED", "error": "",
                  "drones": [{"drone_id": 3, "connected": True, "phase": "IDLE", "armed": False}],
                  "tasks": [{"task_id": "fw1-m-WP1", "status": "PENDING", "owner_drone_id": None}],
                  "events": [{"id": 10, "at": 0, "type": "MISSION_STATE", "phase": "UPLOADED"}]},
    }


def trigger(status="PENDING", detail="", receipts=1):
    return {"slot": 1, "event_id": "e1", "mission_id": "m", "distance_m": 14.6, "simulation": True,
            "waypoint": {"waypoint_id": "WP1", "latitude_deg": -7.766, "longitude_deg": 110.234},
            "receipts": receipts, "relay_status": status, "relay_detail": detail}


class DiffTests(unittest.TestCase):
    def test_first_view_summarises_state_without_replaying_event_history(self):
        lines = diff(None, snapshot())
        texts = [text for _, text in lines]
        self.assertIn("UAV1 fixed-wing TERHUBUNG (JSON port 5001)", texts)
        self.assertIn(("WARN", "UAV2 fixed-wing TERPUTUS (JSON port 5002)"), lines)
        self.assertTrue(any(t.startswith("Misi copter fw-1 v1") for t in texts))
        self.assertFalse(any(t.startswith("MISSION_STATE") for t in texts))

    def test_unchanged_snapshot_prints_nothing(self):
        self.assertEqual(diff(snapshot(), snapshot()), [])

    def test_trigger_lifecycle_and_swarm_progress(self):
        before, after = snapshot(), snapshot()
        after["triggers"] = [trigger()]
        texts = [t for _, t in diff(before, after)]
        self.assertEqual(texts, ["UAV1 WP1 TRIGGER (-7.7660000, 110.2340000) 14.6 m, misi m [SIMULASI]",
                                 "UAV1 WP1 menunggu diteruskan ke copter"])

        before, after = after, copy.deepcopy(after)
        after["triggers"] = [trigger("REJECTED", "Waypoint outside site geofence", receipts=2)]
        self.assertEqual(diff(before, after), [
            ("FW", "UAV1 WP1 dikirim ulang (diterima 2x), ACK diulang"),
            ("WARN", "UAV1 WP1 REJECTED relay: Waypoint outside site geofence")])

        before, after = after, copy.deepcopy(after)
        after["triggers"] = [trigger("RELAYED", "fw-1 v1", receipts=2)]
        after["swarm"]["phase"] = "ACTIVE"
        after["swarm"]["drones"][0].update(phase="BUSY", armed=True)
        after["swarm"]["tasks"][0].update(status="EN_ROUTE", owner_drone_id=3)
        after["swarm"]["events"].append({"id": 11, "at": 0, "type": "START_CONFIRMED", "mission_id": "fw-1"})
        self.assertEqual([t for _, t in diff(before, after)], [
            "UAV1 WP1 -> copter: fw-1 v1",
            "Fase misi copter: UPLOADED -> ACTIVE",
            "UAV3 copter TERHUBUNG phase=BUSY armed=True",
            "Tugas fw1-m-WP1: EN_ROUTE oleh UAV3",
            "START_CONFIRMED "])

    def test_link_loss_is_reported(self):
        after = snapshot()
        after["fw"]["1"]["age_s"] = 5.0
        self.assertEqual(diff(snapshot(), after), [("WARN", "UAV1 fixed-wing TERPUTUS (JSON port 5001)")])


class PipelineLogServiceTests(unittest.IsolatedAsyncioTestCase):
    async def test_buffer_serves_lines_after_seq_and_captures_pipeline_warnings(self):
        state = {"snap": snapshot()}
        log = PipelineLog(lambda: state["snap"], interval_s=60)
        await log.start()
        try:
            log.poll()
            first = log.since(0)
            self.assertTrue(first["lines"])
            self.assertEqual(log.since(first["last_seq"])["lines"], [])

            logging.getLogger("app.services.telemetry.udp_telemetry").warning(
                "Waypoint trigger on JSON port %d rejected: %s", 5001, "simulation trigger rejected")
            logging.getLogger("app.services.video.receiver").warning("unrelated")
            state["snap"] = copy.deepcopy(state["snap"])
            state["snap"]["triggers"] = [trigger()]
            log.poll()
            new = [(l["tag"], l["text"]) for l in log.since(first["last_seq"])["lines"]]
            self.assertEqual(new[0], ("WARN", "Waypoint trigger on JSON port 5001 rejected: simulation trigger rejected"))
            self.assertIn(("FW", "UAV1 WP1 TRIGGER (-7.7660000, 110.2340000) 14.6 m, misi m [SIMULASI]"), new)
            self.assertEqual(len(new), 3)  # warning + trigger + relay waiting; the unrelated module is ignored
        finally:
            await log.close()
        logging.getLogger("app.services.telemetry.udp_telemetry").warning("after close")
        self.assertNotIn("after close", [l["text"] for l in log.since(0)["lines"]])

    def test_endpoint(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from app.routers import waypoint_dispatch
        log = PipelineLog(snapshot)
        log.add("FW", "hello")
        app = FastAPI()
        app.include_router(waypoint_dispatch.router)
        with patch.object(waypoint_dispatch, "pipeline_log_instance", log), TestClient(app) as client:
            body = client.get("/api/swarm/pipeline-log?after=0").json()
            self.assertEqual((body["boot"], body["last_seq"]), (log.boot, 1))
            self.assertEqual(body["lines"][0]["text"], "hello")
            self.assertEqual(client.get("/api/swarm/pipeline-log?after=1").json()["lines"], [])


class LogTailTests(unittest.TestCase):
    def test_only_new_pipeline_warnings_and_rotation(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "ground_station.log"
            path.write_text("2026-10-29 19:00:00 [WARNING ] app.services.telemetry.udp_telemetry — old\n", encoding="utf-8")
            tail = LogTail(path)  # starts at the end: history is skipped
            with open(path, "a", encoding="utf-8") as log:
                log.write("2026-10-29 19:30:36 [WARNING ] app.services.telemetry.udp_telemetry — "
                          "Waypoint trigger on JSON port 5001 rejected: simulation trigger rejected\n")
                log.write("2026-10-29 19:30:37 [INFO    ] app.services.websocket.manager — client connected\n")
                log.write("2026-10-29 19:30:38 [WARNING ] app.services.video.receiver — unrelated\n")
                log.write("2026-10-29 19:30:39 [WARNING ] app.services.mission.fw_target_relay — partial")
            self.assertEqual(tail.read(), [("WARN", "Waypoint trigger on JSON port 5001 rejected: simulation trigger rejected")])

            with open(path, "a", encoding="utf-8") as log:
                log.write(" line\n")
            self.assertEqual(tail.read(), [("WARN", "partial line")])

            path.write_text("2026-10-29 20:00:00 [ERROR   ] app.services.mavlink.swarm_link — after rotation\n", encoding="utf-8")
            self.assertEqual(tail.read(), [("WARN", "after rotation")])


if __name__ == "__main__":
    unittest.main()
