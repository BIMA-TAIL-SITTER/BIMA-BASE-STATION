"""Fixed-wing companion link state, judged by datagrams on its JSON port."""
import json
import socket
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routers import telemetry, video
from app.services.telemetry.udp_telemetry import UdpTelemetryReceiver
from app.services.video.manager import MultiStreamManager
from app.services.websocket.manager import WebSocketManager


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class CompanionLinkTests(unittest.TestCase):
    def test_any_json_datagram_marks_the_link_alive(self):
        port = free_port()
        receiver = UdpTelemetryReceiver(host="127.0.0.1", port=port)
        receiver.start()
        try:
            self.assertEqual(receiver.last_packet_at, 0.0)
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sender:
                sender.sendto(b"not json", ("127.0.0.1", port))
                time.sleep(0.2)
                self.assertEqual(receiver.last_packet_at, 0.0)
                sender.sendto(json.dumps({"alt": 80}).encode(), ("127.0.0.1", port))
                deadline = time.time() + 2
                while receiver.last_packet_at == 0.0 and time.time() < deadline:
                    time.sleep(0.05)
            self.assertAlmostEqual(receiver.last_packet_at, time.time(), delta=2)
        finally:
            receiver.stop()

    def test_endpoint_reports_port_and_age_per_fixed_wing(self):
        fresh = SimpleNamespace(listening=True, last_packet_at=time.time() - 1.0)
        manager = MultiStreamManager(WebSocketManager())
        manager._json_listeners, manager._telemetry_receivers = {1: 5001}, {5001: fresh}
        app = FastAPI()
        app.include_router(telemetry.api_router)
        with patch.object(video, "video_manager_instance", manager), TestClient(app) as client:
            body = client.get("/api/telemetry/fw-companions").json()["companions"]
        self.assertEqual(body["1"]["port"], 5001)
        self.assertTrue(body["1"]["listening"])
        self.assertAlmostEqual(body["1"]["age_s"], 1.0, delta=0.5)
        self.assertEqual(body["2"], {"port": None, "listening": False, "age_s": None})


if __name__ == "__main__":
    unittest.main()
