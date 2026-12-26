"use client";

import { useEffect, useState } from "react";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const POLL_MS = 1000;

export type FwTargetRelayStatus = "PENDING" | "RELAYED" | "REJECTED" | "EXPIRED";

/** A waypoint trigger a fixed-wing sent to the base station (GET /api/telemetry/waypoint-triggers). */
export interface FwTarget {
  slot: number;
  event_id: string;
  mission_id: string;
  received_at: number;
  distance_m: number;
  simulation: boolean;
  waypoint: { waypoint_id: string; latitude_deg: number; longitude_deg: number };
  relay_status: FwTargetRelayStatus;
  relay_detail: string;
}

/** Polls the fixed-wing targets received by the base station while the caller is mounted. */
export function useFwTargets(): FwTarget[] {
  const [targets, setTargets] = useState<FwTarget[]>([]);
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const response = await fetch(`${API}/api/telemetry/waypoint-triggers`);
        if (!response.ok) throw new Error(String(response.status));
        const body = await response.json() as { events: FwTarget[] };
        if (!disposed) setTargets(body.events);
      } catch {
        // Keep the last known targets on screen while the backend is briefly unreachable.
      } finally {
        if (!disposed) timer = setTimeout(poll, POLL_MS);
      }
    };
    timer = setTimeout(poll, 0);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, []);
  return targets;
}
