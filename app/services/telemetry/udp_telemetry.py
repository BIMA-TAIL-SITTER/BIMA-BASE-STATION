import socket
import json
import logging
import threading
import time
from typing import Callable, Optional

logger = logging.getLogger(__name__)

class UdpTelemetryReceiver:
    def __init__(self, host: str = "0.0.0.0", port: int = 5005,
                 on_waypoint_trigger: Optional[Callable[[bytes], bytes]] = None):
        self._host = host
        self._port = port
        # Returns the ACK datagram; it must leave from this socket because the sender's
        # UDP socket is connected to this exact host:port.
        self._on_waypoint_trigger = on_waypoint_trigger
        self._sock: Optional[socket.socket] = None
        self._thread: Optional[threading.Thread] = None
        self._running = threading.Event()
        self._latest_data = {}
        # Any valid JSON datagram (telemetry or trigger) proves the companion link is up.
        self._last_packet_at = 0.0
        self._lock = threading.Lock()

    def start(self):
        if self._running.is_set():
            return
        
        try:
            self._sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            self._sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            self._sock.bind((self._host, self._port))
            self._sock.settimeout(0.5)
            logger.info("UdpTelemetryReceiver listening on %s:%d", self._host, self._port)
        except Exception as e:
            logger.error("Failed to bind UDP telemetry on port %d: %s", self._port, e)
            return

        self._running.set()
        self._thread = threading.Thread(target=self._receive_loop, daemon=True, name="udp-telem")
        self._thread.start()

    def stop(self):
        self._running.clear()
        if self._sock:
            try:
                self._sock.close()
            except OSError:
                pass
        if self._thread:
            self._thread.join(timeout=2.0)
            self._thread = None
        logger.info("UdpTelemetryReceiver stopped.")

    def _receive_loop(self):
        logger.debug("UDP Telemetry loop started")
        while self._running.is_set():
            try:
                data, addr = self._sock.recvfrom(4096)
                if not data:
                    continue
                
                json_str = data.decode("utf-8")
                parsed = json.loads(json_str)
                self._last_packet_at = time.time()
                if isinstance(parsed, dict) and parsed.get("type") == "waypoint_trigger":
                    self._handle_waypoint_trigger(data, addr)
                    continue
                if isinstance(parsed, dict) and parsed.get("type") == "fw_heartbeat":
                    # Link proof only: keep it out of the per-frame video telemetry.
                    continue

                with self._lock:
                    self._latest_data = parsed
                    self._latest_data["_received_at"] = time.time()
                    
            except socket.timeout:
                continue
            except json.JSONDecodeError:
                logger.debug("Failed to decode telemetry JSON")
            except ConnectionResetError:
                # Windows surfaces ICMP port-unreachable for an ACK whose sender already
                # gave up; the socket is still usable.
                continue
            except OSError:
                break
            except Exception as e:
                logger.debug("UDP Telemetry error: %s", e)
        logger.debug("UDP Telemetry loop exited")

    def _handle_waypoint_trigger(self, data: bytes, addr) -> None:
        # No ACK on rejection: the sender keeps the event pending and retries.
        if self._on_waypoint_trigger is None:
            logger.warning("Waypoint trigger on JSON port %d ignored: no handler", self._port)
            return
        try:
            ack = self._on_waypoint_trigger(data)
        except Exception as e:
            logger.warning("Waypoint trigger on JSON port %d rejected: %s", self._port, e)
            return
        self._sock.sendto(ack, addr)

    @property
    def listening(self) -> bool:
        return self._running.is_set()

    @property
    def last_packet_at(self) -> float:
        """Unix time of the last valid JSON datagram, 0 if none yet."""
        return self._last_packet_at

    @property
    def latest_data(self) -> dict:
        with self._lock:
            return dict(self._latest_data)
