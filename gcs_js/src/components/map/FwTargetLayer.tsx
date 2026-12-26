"use client";

import L from "leaflet";
import { Marker, Tooltip } from "react-leaflet";
import { UAV_AGENT_BY_ID } from "@/config/agents";
import { useFwTargets } from "@/hooks/useFwTargets";
import type { UAVId } from "@/types/telemetry";

const STATUS_TEXT: Record<string, string> = {
  PENDING: "Menunggu diteruskan ke copter",
  REJECTED: "Ditolak relay",
};

/**
 * Fixed-wing targets as soon as the base station receives them. Once a target is RELAYED it
 * is a copter waypoint and SwarmWaypointLayer draws it, so only waiting and rejected ones show.
 */
export function FwTargetLayer() {
  const targets = useFwTargets().filter((t) => t.relay_status === "PENDING" || t.relay_status === "REJECTED");
  return <>
    {targets.map((target) => {
      const agent = UAV_AGENT_BY_ID[target.slot as UAVId];
      const rejected = target.relay_status === "REJECTED";
      const { waypoint_id: id, latitude_deg: lat, longitude_deg: lon } = target.waypoint;
      return <Marker key={`${target.slot}-${target.event_id}`} position={[lat, lon]}
        icon={L.divIcon({ className: `fw-target-icon${rejected ? " is-rejected" : ""}`, iconSize: [24, 24], iconAnchor: [17, 11],
          html: `<span style="--target-color:${agent?.color ?? "#c4b5fd"}">${id}</span>` })}>
        <Tooltip direction="top" offset={[0, -12]}>
          <strong>{agent?.shortLabel ?? `UAV ${target.slot}`} · {id}</strong> · {target.mission_id}
          <br />{STATUS_TEXT[target.relay_status]}{rejected && target.relay_detail ? `: ${target.relay_detail}` : ""}
          <br />{lat.toFixed(7)}, {lon.toFixed(7)} · {target.distance_m.toFixed(1)} m
          {target.simulation ? " · SIMULASI" : ""}
        </Tooltip>
      </Marker>;
    })}
  </>;
}
