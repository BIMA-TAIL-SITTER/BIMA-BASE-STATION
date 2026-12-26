"""Fixed-wing swarm grid: one geofence polygon split into bands flown in AUTO."""

from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.schemas.control import MissionItem

LatLon = tuple[float, float]


class FixedWingGridRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    vertices: list[LatLon] = Field(min_length=3, max_length=100, description="Geofence [lat, lon] vertices")
    slots: list[Literal[1, 2]] = Field(min_length=1, max_length=2, description="Participating fixed-wing slots")
    altitude_m: float = Field(default=80, gt=0, le=1000, description="Relative altitude of the first slot")
    altitude_step_m: float = Field(default=10, ge=0, le=300, description="Extra altitude for the second slot")
    lane_spacing_m: float = Field(default=60, ge=5, le=2000)
    sweep_angle_deg: Optional[float] = Field(default=None, ge=-360, le=360, description="None = longest edge")
    margin_m: float = Field(default=0, ge=0, le=1000)
    lead_in_m: float = Field(default=40, ge=0, le=2000, description="Straight run added before/after each lane")
    turn_radius_m: float = Field(default=50, ge=0, le=2000, description="Dubins minimum turn radius; 0 = straight hops")
    arc_step_deg: float = Field(default=15, ge=2, le=90, description="Heading change between waypoints on a Dubins arc")
    lane_order: Literal["SEQUENTIAL", "OPTIMIZED"] = Field(
        default="OPTIMIZED", description="OPTIMIZED may skip lanes when that shortens the Dubins turns")
    speed_ms: Optional[float] = Field(default=None, gt=0, le=100, description="Adds DO_CHANGE_SPEED when set")
    takeoff: bool = False
    takeoff_alt_m: float = Field(default=40, gt=0, le=1000)
    takeoff_pitch_deg: float = Field(default=15, ge=0, le=45)
    end_action: Literal["RTL", "LOITER", "NONE"] = "RTL"
    loiter_radius_m: float = Field(default=60, gt=0, le=2000)
    # int keys (not Literal) so JSON's string keys "1"/"2" coerce.
    starts: dict[int, LatLon] = Field(default_factory=dict, description="Current UAV positions")

    @model_validator(mode="after")
    def check(self):
        if len(set(self.slots)) != len(self.slots):
            raise ValueError("Duplicate slots")
        if set(self.starts) - {1, 2}:
            raise ValueError("starts only accepts fixed-wing slots 1 and 2")
        for lat, lon in [*self.vertices, *self.starts.values()]:
            if not (-90 <= lat <= 90 and -180 <= lon <= 180):
                raise ValueError("Coordinate out of range")
        return self


class FixedWingRoute(BaseModel):
    slot: int
    altitude_m: float
    path: list[LatLon]
    mission_items: list[MissionItem]
    lane_count: int
    distance_m: float
    estimated_time_s: Optional[float] = None


class FixedWingGridResponse(BaseModel):
    routes: list[FixedWingRoute]
    area_m2: float
    sweep_angle_deg: float
    warnings: list[str]
