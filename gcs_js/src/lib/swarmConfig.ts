/** Fixed-wing grid defaults edited on /swarm-config and read by the swarm dock. */

import { useSyncExternalStore } from "react";

export type FixedWingEndAction = "RTL" | "LOITER" | "NONE";
export type FixedWingLaneOrder = "SEQUENTIAL" | "OPTIMIZED";

export interface FixedWingGridConfig {
  altitudeM: number;
  /** Extra altitude for the second UAV so the two planes are vertically separated. */
  altitudeStepM: number;
  laneSpacingM: number;
  /** null = follow the longest geofence edge. */
  sweepAngleDeg: number | null;
  marginM: number;
  leadInM: number;
  /** Dubins minimum turn radius; 0 = straight hops between lanes. */
  turnRadiusM: number;
  /** Heading change between waypoints sampled on a Dubins arc. */
  arcStepDeg: number;
  laneOrder: FixedWingLaneOrder;
  /** Only feed the turn-radius calculator on /swarm-config. */
  plannedAirspeedMs: number;
  maxBankDeg: number;
  /** null = keep the autopilot's cruise airspeed. */
  speedMs: number | null;
  takeoff: boolean;
  takeoffAltM: number;
  takeoffPitchDeg: number;
  endAction: FixedWingEndAction;
  loiterRadiusM: number;
}

export const DEFAULT_FIXED_WING_CONFIG: FixedWingGridConfig = {
  altitudeM: 80,
  altitudeStepM: 15,
  laneSpacingM: 60,
  sweepAngleDeg: null,
  marginM: 0,
  leadInM: 40,
  turnRadiusM: 50,
  arcStepDeg: 15,
  laneOrder: "OPTIMIZED",
  plannedAirspeedMs: 18,
  maxBankDeg: 35,
  speedMs: null,
  takeoff: false,
  takeoffAltM: 40,
  takeoffPitchDeg: 15,
  endAction: "RTL",
  loiterRadiusM: 60,
};

const STORAGE_KEY = "bima-swarm-fw-config-v1";
const listeners = new Set<() => void>();
let current = DEFAULT_FIXED_WING_CONFIG;
let loaded = false;

function load() {
  if (loaded || typeof window === "undefined") return;
  loaded = true;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) current = { ...DEFAULT_FIXED_WING_CONFIG, ...(JSON.parse(raw) as Partial<FixedWingGridConfig>) };
  } catch {
    // Unreadable storage keeps the defaults.
  }
}

function subscribe(listener: () => void) {
  load();
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function publish(next: FixedWingGridConfig) {
  current = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Private mode: the value still applies for this session.
  }
  listeners.forEach((listener) => listener());
}

/** Coordinated-turn radius R = v² / (g · tan φ). */
export function turnRadiusFor(airspeedMs: number, bankDeg: number): number {
  return (airspeedMs * airspeedMs) / (9.80665 * Math.tan((bankDeg * Math.PI) / 180));
}

export function updateFixedWingConfig(patch: Partial<FixedWingGridConfig>) {
  load();
  publish({ ...current, ...patch });
}

export function resetFixedWingConfig() {
  publish(DEFAULT_FIXED_WING_CONFIG);
}

export function useFixedWingConfig(): FixedWingGridConfig {
  return useSyncExternalStore(subscribe, () => current, () => DEFAULT_FIXED_WING_CONFIG);
}
