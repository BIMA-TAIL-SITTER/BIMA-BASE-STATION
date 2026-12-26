"""Live CLI log of the fixed-wing -> base station -> copter pipeline.

Read-only: polls the backend REST API and tails warnings from logs/ground_station.log
(trigger rejections, e.g. simulation packets, are only logged). It never sends commands.

    venv\\Scripts\\python.exe tools\\pipeline_log.py
    venv\\Scripts\\python.exe tools\\pipeline_log.py --api http://192.168.1.5:8000 --no-color
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

LOG_SOURCES = ("udp_telemetry", "waypoint_triggers", "fw_target_relay", "waypoint_scheduler", "swarm_link")
COLORS = {"FW": "36", "RELAY": "35", "SWARM": "33", "COPTER": "32", "WARN": "31", "INFO": "37"}
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))  # run as a script from any folder

from app.services.pipeline_log import diff  # noqa: E402  (same lines as the GCS swarm panel)


def fetch(api, path):
    with urllib.request.urlopen(api + path, timeout=2) as response:
        return json.loads(response.read().decode("utf-8-sig"))


def snapshot(api):
    return {"fw": fetch(api, "/api/telemetry/fw-companions")["companions"],
            "triggers": fetch(api, "/api/telemetry/waypoint-triggers")["events"],
            "swarm": fetch(api, "/api/swarm/state")}


class LogTail:
    """New WARNING/ERROR lines from the pipeline modules. The file is opened per read so
    the backend's RotatingFileHandler can still rename it on Windows."""

    def __init__(self, path):
        self.path = Path(path)
        self.offset = self.path.stat().st_size if self.path.exists() else 0

    def read(self):
        try:
            size = self.path.stat().st_size
        except OSError:
            return []
        if size < self.offset:  # rotated
            self.offset = 0
        with open(self.path, "rb") as handle:
            handle.seek(self.offset)
            data = handle.read()
        # Keep a partially written last line for the next read.
        complete = data[:data.rfind(b"\n") + 1]
        self.offset += len(complete)
        return [line for line in (parse_log_line(raw) for raw in complete.decode("utf-8", "replace").splitlines()) if line]


def parse_log_line(raw):
    if "[WARNING" not in raw and "[ERROR" not in raw and "[CRITICAL" not in raw:
        return None
    if not any(source in raw for source in LOG_SOURCES):
        return None
    return ("WARN", raw.split(" — ", 1)[-1].strip())


def emit(tag, text, color):
    stamp = time.strftime("%H:%M:%S")
    label = f"{tag:<6}"
    if color:
        label = f"\033[{COLORS.get(tag, '37')}m{label}\033[0m"
    print(f"{stamp} {label} {text}", flush=True)


def main(argv=None):
    parser = argparse.ArgumentParser(description="Live log: fixed-wing triggers -> base station -> copter swarm")
    parser.add_argument("--api", default="http://127.0.0.1:8000", help="Backend URL (127.0.0.1 avoids Windows localhost delay)")
    parser.add_argument("--interval", type=float, default=0.5, help="Poll interval in seconds")
    parser.add_argument("--log", default=str(ROOT / "logs" / "ground_station.log"), help="Backend log file to tail")
    parser.add_argument("--no-color", action="store_true")
    args = parser.parse_args(argv)
    color = not args.no_color and sys.stdout.isatty()
    if color and os.name == "nt":
        os.system("")  # enables ANSI escapes in the Windows console
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")

    emit("INFO", f"Memantau {args.api} dan {args.log} (Ctrl+C untuk keluar)", color)
    tail = LogTail(args.log)
    prev, down = None, False
    try:
        while True:
            try:
                cur = snapshot(args.api)
            except (urllib.error.URLError, OSError, ValueError, KeyError) as exc:
                if not down:
                    emit("WARN", f"Backend tidak terjangkau: {exc}", color)
                down = True
            else:
                if down:
                    emit("INFO", "Backend terhubung lagi", color)
                down = False
                for tag, text in diff(prev, cur):
                    emit(tag, text, color)
                prev = cur
            for tag, text in tail.read():
                emit(tag, text, color)
            time.sleep(args.interval)
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
