"""SENDER2 waypoint triggers on a fixed-wing's JSON port: persisted, deduplicated, ACKed."""

import json
import socket
import tempfile
import time
import unittest
import uuid
from pathlib import Path
from unittest.mock import Mock, patch

from app.services.telemetry.waypoint_triggers import WaypointTriggerStore
from app.services.video.manager import MultiStreamManager
from app.services.websocket.manager import WebSocketManager


def trigger(wp="WP1", mission="misi_wp_001", simulation=False, distance=19.0, lat=-7.77):
    now = time.time()
    return {
        "schema_version": 1, "type": "waypoint_trigger",
        "event_id": str(uuid.uuid5(uuid.NAMESPACE_URL, f"sender2:{mission}:UAV1:{wp}")),
        "mission_id": mission, "uav_id": "UAV1",
        "waypoint": {"waypoint_id": wp, "latitude_deg": lat, "longitude_deg": 110.37},
        "distance_m": distance, "radius_m": 20, "triggered_at_unix_s": now,
        "position": {"latitude_deg": lat - 0.00017, "longitude_deg": 110.37,
                     "position_timestamp_unix_s": now, "fix_type": 3, "simulation": simulation},
        "simulation": simulation,
    }


def encode(payload):
    return json.dumps(payload, separators=(",", ":")).encode()


def free_udp_port():
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class StoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = str(Path(self.tmp.name) / "triggers.sqlite3")
        self.store = WaypointTriggerStore(self.path)
        self.addCleanup(lambda: self.store.close())

    def test_ack_echoes_event_id_and_resend_is_deduplicated(self):
        packet = trigger()
        for _ in range(2):
            ack = json.loads(self.store.handle(1, encode(packet)))
            self.assertEqual(ack, {"type": "waypoint_ack", "event_id": packet["event_id"], "accepted": True})
        events = self.store.events()
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["slot"], 1)
        self.assertEqual(events[0]["receipts"], 2)
        self.assertEqual(events[0]["waypoint"]["latitude_deg"], -7.77)

    def test_same_event_id_from_two_fixed_wings_is_kept_per_slot(self):
        # SENDER2 hardcodes uav_id UAV1, so both planes produce the same event_id.
        self.store.handle(1, encode(trigger()))
        self.store.handle(2, encode(trigger(lat=-7.78)))
        self.assertEqual([e["slot"] for e in self.store.events()], [1, 2])
        self.assertEqual(len(self.store.events(slot=2)), 1)

    def test_conflicting_payload_for_known_event_is_not_acked(self):
        self.store.handle(1, encode(trigger()))
        with self.assertRaises(ValueError):
            self.store.handle(1, encode(trigger(lat=-7.78)))

    def test_rejections(self):
        cases = [
            (1, encode(trigger(simulation=True))),
            (1, encode(trigger(distance=20.5))),
            (1, encode({**trigger(), "extra": 1})),
            (None, encode(trigger())),
            (1, b"{" + b" " * 1200 + b"}"),
        ]
        for slot, data in cases:
            with self.subTest(slot=slot, data=data[:40]), self.assertRaises(ValueError):
                self.store.handle(slot, data)
        self.assertEqual(self.store.events(), [])

    def test_events_survive_restart(self):
        self.store.handle(1, encode(trigger()))
        self.store.close()
        self.store = WaypointTriggerStore(self.path)
        self.assertEqual(len(self.store.events()), 1)


class JsonPortTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.store = WaypointTriggerStore(str(Path(self.tmp.name) / "triggers.sqlite3"))
        self.streams = MultiStreamManager(WebSocketManager(), waypoint_triggers=self.store)
        self.addCleanup(self.store.close)
        self.addCleanup(self.streams.stop_all)

    def send_like_sender2(self, port, payload):
        # Mirrors SENDER2 WaypointMonitor._udp_send: a connected socket only accepts
        # replies from exactly host:port.
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.settimeout(1)
            sock.connect(("127.0.0.1", port))
            sock.send(encode(payload))
            return json.loads(sock.recv(1200))

    def test_trigger_on_json_port_is_acked_without_touching_frame_telemetry(self):
        port = free_udp_port()
        self.assertTrue(self.streams.set_json_listener(1, port))
        receiver = self.streams._telemetry_receivers[port]

        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.sendto(b'{"detection": true}', ("127.0.0.1", port))
        packet = trigger()
        ack = self.send_like_sender2(port, packet)

        self.assertEqual(ack["event_id"], packet["event_id"])
        self.assertTrue(ack["accepted"])
        self.assertTrue(receiver.latest_data["detection"])
        self.assertEqual(self.store.events()[0]["slot"], 1)

    def test_registered_json_port_reopens_after_backend_restart(self):
        port = free_udp_port()
        self.streams.set_json_listener(2, port)
        self.streams.stop_all()  # backend restart: receivers gone, registration kept

        restarted = MultiStreamManager(WebSocketManager(), waypoint_triggers=self.store)
        self.addCleanup(restarted.stop_all)
        restarted.restore_json_listeners()

        packet = trigger()
        self.assertEqual(self.send_like_sender2(port, packet)["event_id"], packet["event_id"])
        self.assertEqual(self.store.events()[0]["slot"], 2)

        restarted.set_json_listener(2, None)
        self.assertEqual(self.store.json_listeners(), {})

    def test_heartbeat_marks_link_alive_without_touching_frame_telemetry(self):
        port = free_udp_port()
        self.streams.set_json_listener(1, port)
        receiver = self.streams._telemetry_receivers[port]
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.sendto(b'{"detection": true}', ("127.0.0.1", port))
            sock.sendto(encode({"schema_version": 1, "type": "fw_heartbeat", "uav_id": "UAV1"}), ("127.0.0.1", port))
        deadline = time.time() + 2
        while time.time() < deadline and receiver.last_packet_at == 0:
            time.sleep(0.02)
        time.sleep(0.1)
        self.assertGreater(receiver.last_packet_at, 0)
        self.assertTrue(receiver.latest_data["detection"])
        self.assertNotIn("type", receiver.latest_data)
        self.assertEqual(self.store.events(), [])

    def test_rejected_trigger_gets_no_ack(self):
        port = free_udp_port()
        self.streams.set_json_listener(1, port)
        with self.assertRaises(socket.timeout):
            self.send_like_sender2(port, trigger(simulation=True))


class JsonListenerLifecycleTests(unittest.TestCase):
    def setUp(self):
        self.streams = MultiStreamManager(WebSocketManager())
        self.enterContext(patch("app.services.video.manager.VideoReceiver",
                                side_effect=lambda **kwargs: Mock(latest_frame=None)))
        self.factory = self.enterContext(patch(
            "app.services.telemetry.udp_telemetry.UdpTelemetryReceiver",
            side_effect=lambda **kwargs: Mock(latest_data={}, listening=True)))

    def test_closing_video_keeps_fixed_wing_json_port_open(self):
        self.streams.set_json_listener(1, 5001)
        self.streams._video_to_telemetry[5600] = 5001  # what ensure_stream records
        receiver = self.streams._telemetry_receivers[5001]

        self.streams.stop_stream(5600)

        receiver.stop.assert_not_called()
        self.assertIs(self.streams._telemetry_receivers[5001], receiver)

    def test_changing_or_clearing_port_releases_old_receiver(self):
        self.streams.set_json_listener(1, 5001)
        old = self.streams._telemetry_receivers[5001]
        self.streams.set_json_listener(1, 5003)
        old.stop.assert_called_once()
        self.assertNotIn(5001, self.streams._telemetry_receivers)

        self.assertFalse(self.streams.set_json_listener(1, None))
        self.assertEqual(self.streams._telemetry_receivers, {})

    def test_port_owned_by_other_slot_is_refused(self):
        self.streams.set_json_listener(1, 5001)
        with self.assertRaises(ValueError):
            self.streams.set_json_listener(2, 5001)

    def test_failed_bind_is_not_remembered(self):
        self.factory.side_effect = lambda **kwargs: Mock(latest_data={}, listening=False)
        self.assertFalse(self.streams.set_json_listener(1, 5001))
        self.assertEqual(self.streams._json_listeners, {})
        self.assertEqual(self.streams._telemetry_receivers, {})


if __name__ == "__main__":
    unittest.main()
