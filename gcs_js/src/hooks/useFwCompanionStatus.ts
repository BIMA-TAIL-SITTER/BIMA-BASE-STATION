"use client";

import { useEffect, useState } from "react";
import type { FixedWingSlot } from "@/types/fixedWingSwarm";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const POLL_MS = 1000;
/** Companions stream JSON telemetry at ≥5 Hz, so a few seconds of silence means the link is down. */
export const FW_COMPANION_STALE_S = 3;

export interface FwCompanionLink {
  port: number | null;
  listening: boolean;
  age_s: number | null;
}

export type FwCompanionState = "NO_PORT" | "PORT_FAILED" | "CONNECTED" | "DISCONNECTED" | "UNKNOWN";

export function companionState(link: FwCompanionLink | undefined): FwCompanionState {
  if (!link) return "UNKNOWN";
  if (!link.port) return "NO_PORT";
  if (!link.listening) return "PORT_FAILED";
  return link.age_s !== null && link.age_s <= FW_COMPANION_STALE_S ? "CONNECTED" : "DISCONNECTED";
}

/** Polls the fixed-wing companion links while the caller is mounted. */
export function useFwCompanionStatus(): Partial<Record<FixedWingSlot, FwCompanionLink>> {
  const [links, setLinks] = useState<Partial<Record<FixedWingSlot, FwCompanionLink>>>({});
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const response = await fetch(`${API}/api/telemetry/fw-companions`);
        if (!response.ok) throw new Error(String(response.status));
        const body = await response.json() as { companions: Record<string, FwCompanionLink> };
        if (!disposed) setLinks({ 1: body.companions["1"], 2: body.companions["2"] });
      } catch {
        if (!disposed) setLinks({});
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
  return links;
}
