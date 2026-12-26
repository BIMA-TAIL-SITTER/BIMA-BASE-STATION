"""Fixed-wing swarm grid generation.

Fixed wings only fly their uploaded grid in AUTO, so this router just plans the grid and
returns ready-to-upload mission items; upload and mode changes reuse /api/control.
"""

from __future__ import annotations

import logging
import math

from fastapi import APIRouter, HTTPException

from app.schemas.control import MissionItem
from app.schemas.fw_swarm import FixedWingGridRequest, FixedWingGridResponse, FixedWingRoute
from app.services.mission.survey_generator import plan_fixed_wing_grid

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/swarm/fw", tags=["swarm-fixed-wing"])

MAX_MISSION_ITEMS = 1000
NAV_WAYPOINT, NAV_LOITER_UNLIM, NAV_RTL, NAV_TAKEOFF, DO_CHANGE_SPEED = 16, 17, 20, 22, 178
FRAME_GLOBAL, FRAME_RELATIVE = 0, 3


def build_mission(path, altitude_m: float, request: FixedWingGridRequest) -> list[MissionItem]:
    """ArduPlane mission: seq 0 is the home slot (the autopilot replaces it with its real home)."""
    first_lat, first_lon = path[0]
    raw = [dict(command=NAV_WAYPOINT, frame=FRAME_GLOBAL, lat=first_lat, lon=first_lon, alt=0)]
    if request.takeoff:
        raw.append(dict(command=NAV_TAKEOFF, frame=FRAME_RELATIVE, lat=0, lon=0,
                        alt=request.takeoff_alt_m, param1=request.takeoff_pitch_deg))
    if request.speed_ms:
        # param1 0 = airspeed, param3 -1 = keep throttle
        raw.append(dict(command=DO_CHANGE_SPEED, frame=FRAME_RELATIVE, lat=0, lon=0, alt=0,
                        param1=0, param2=request.speed_ms, param3=-1))
    raw.extend(dict(command=NAV_WAYPOINT, frame=FRAME_RELATIVE, lat=lat, lon=lon, alt=altitude_m) for lat, lon in path)
    last_lat, last_lon = path[-1]
    if request.end_action == "RTL":
        raw.append(dict(command=NAV_RTL, frame=FRAME_RELATIVE, lat=0, lon=0, alt=0))
    elif request.end_action == "LOITER":
        raw.append(dict(command=NAV_LOITER_UNLIM, frame=FRAME_RELATIVE, lat=last_lat, lon=last_lon,
                        alt=altitude_m, param3=request.loiter_radius_m))
    return [MissionItem(seq=i, current=i == 0, **item) for i, item in enumerate(raw)]


@router.post("/grid", response_model=FixedWingGridResponse)
async def generate_grid(request: FixedWingGridRequest) -> FixedWingGridResponse:
    try:
        plan = plan_fixed_wing_grid(
            [tuple(v) for v in request.vertices],
            groups=len(request.slots),
            spacing_m=request.lane_spacing_m,
            sweep_angle_deg=request.sweep_angle_deg,
            margin_m=request.margin_m,
            lead_in_m=request.lead_in_m,
            starts=[request.starts.get(slot) for slot in request.slots],
            turn_radius_m=request.turn_radius_m,
            arc_step_deg=request.arc_step_deg,
            lane_order=request.lane_order,
        )
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except Exception as exc:  # shapely edge cases on degenerate polygons
        logger.exception("Fixed-wing grid generation failed")
        raise HTTPException(422, f"Grid gagal dibuat: {exc}") from exc

    routes = []
    for index, (slot, path, lanes, distance) in enumerate(
            zip(request.slots, plan["paths"], plan["lanes"], plan["lengths"])):
        altitude = request.altitude_m + index * request.altitude_step_m
        items = build_mission(path, altitude, request)
        if len(items) > MAX_MISSION_ITEMS:
            raise HTTPException(422, f"UAV {slot}: {len(items)} item misi melebihi batas {MAX_MISSION_ITEMS}; perbesar lebar lintasan atau sudut per WP busur")
        routes.append(FixedWingRoute(
            slot=slot, altitude_m=altitude, path=path, mission_items=items, lane_count=lanes,
            distance_m=distance, estimated_time_s=distance / request.speed_ms if request.speed_ms else None,
        ))

    warnings = []
    radius = request.turn_radius_m
    if radius > 0:
        arc_spacing = radius * math.radians(request.arc_step_deg)
        warnings.append(
            f"Belokan Dubins R {radius:g} m, WP busur tiap ±{arc_spacing:.0f} m: set WP_RADIUS ArduPlane "
            f"di bawah {arc_spacing:.0f} m agar busur diikuti.")
        if request.lane_spacing_m < 2 * radius and request.lane_order == "SEQUENTIAL":
            warnings.append(
                f"Lebar lintasan {request.lane_spacing_m:g} m < 2R ({2 * radius:g} m): belokan berurutan memakai "
                "loop Dubins; urutan Optimasi bisa melompati lintasan agar lebih pendek.")
        warnings.append(f"Lintasan bisa keluar area hingga ±{request.lead_in_m + 2 * radius:.0f} m (lead-in + belokan).")
    elif request.lead_in_m > 0:
        warnings.append(f"Setiap lintasan diperpanjang {request.lead_in_m:g} m di luar area untuk lead-in.")
    if len(request.slots) == 2 and request.altitude_step_m == 0:
        warnings.append("Kedua UAV terbang di altitude sama; atur selisih altitude di Swarm Config.")
    return FixedWingGridResponse(routes=routes, area_m2=plan["area_m2"],
                                 sweep_angle_deg=plan["sweep_angle_deg"], warnings=warnings)
