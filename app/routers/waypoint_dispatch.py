"""Authenticated mission mutations and read-only live snapshots."""
import asyncio
import secrets

from fastapi import APIRouter, Depends, Header, HTTPException, WebSocket, WebSocketDisconnect

from app.config.settings import settings
from app.schemas.waypoint_dispatch import AppendWaypoints, DispatchAction, DispatchPlan, GeofenceUpdate, SafetyLimitsUpdate
from app.services.mission.waypoint_scheduler import MissionConflict

router = APIRouter(tags=["swarm-dispatch"])
scheduler_instance = None
pipeline_log_instance = None


def require_scheduler():
    if scheduler_instance is None:
        raise HTTPException(503, "Swarm dispatcher not initialized")
    return scheduler_instance


def operator(authorization: str = Header(default="")):
    if not settings.SWARM_OPERATOR_TOKEN:
        raise HTTPException(503, "Configure SWARM_OPERATOR_TOKEN before mission operations")
    if not secrets.compare_digest(authorization, "Bearer " + settings.SWARM_OPERATOR_TOKEN):
        raise HTTPException(401, "Operator authorization required")


@router.get("/api/swarm/state")
async def state():
    return require_scheduler().snapshot()


@router.get("/api/swarm/pipeline-log")
async def pipeline_log(after: int = 0):
    """Fixed-wing -> copter log lines newer than seq `after` (read-only, for the swarm panel CLI)."""
    if pipeline_log_instance is None:
        raise HTTPException(503, "Pipeline log not initialized")
    return pipeline_log_instance.since(after)


@router.post("/api/swarm/missions", dependencies=[Depends(operator)])
async def save_mission(plan: DispatchPlan):
    try:
        return await require_scheduler().save_plan(plan.model_dump(mode="json"))
    except MissionConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.delete("/api/swarm/missions", dependencies=[Depends(operator)])
async def clear_mission():
    try:
        return await require_scheduler().clear_plan()
    except MissionConflict as exc:
        raise HTTPException(409, str(exc)) from exc


@router.put("/api/swarm/geofence", dependencies=[Depends(operator)])
async def update_geofence(request: GeofenceUpdate):
    try:
        return await require_scheduler().update_geofence(
            request.center_lat, request.center_lon, request.radius_m, clear_plan=request.clear_plan)
    except MissionConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.put("/api/swarm/safety", dependencies=[Depends(operator)])
async def update_safety(request: SafetyLimitsUpdate):
    limits = request.model_dump(exclude_none=True, exclude={"apf"})
    apf = request.apf.model_dump(exclude_none=True) if request.apf else None
    try:
        return await require_scheduler().update_limits(limits, apf)
    except MissionConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/api/swarm/missions/{mission_id}/append", dependencies=[Depends(operator)])
async def append_waypoints(mission_id: str, request: AppendWaypoints):
    try:
        return await require_scheduler().append_waypoints(
            mission_id, request.version, [w.model_dump(mode="json") for w in request.waypoints])
    except MissionConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/api/swarm/missions/{mission_id}/{action}", dependencies=[Depends(operator)])
async def mission_action(mission_id: str, action: str, request: DispatchAction):
    if action not in ("upload", "start", "hold", "resume", "abort"):
        raise HTTPException(404, "Unknown mission action")
    try:
        return await require_scheduler().action(mission_id, request.version, action, request.confirmation)
    except MissionConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.websocket("/ws/swarm")
async def swarm_ws(websocket: WebSocket):
    await websocket.accept()
    try:
        while True:
            await websocket.send_json(require_scheduler().snapshot())
            await asyncio.sleep(0.5)
    except (WebSocketDisconnect, RuntimeError, OSError):
        pass
