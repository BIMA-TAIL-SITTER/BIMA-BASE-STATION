"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { setMode, uploadMission } from "@/lib/controlApi";
import { useFixedWingConfig, type FixedWingGridConfig } from "@/lib/swarmConfig";
import type {
  FixedWingGridResponse,
  FixedWingSlot,
  FixedWingSlotStatus,
  LatLon,
} from "@/types/fixedWingSwarm";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const CACHE = "bima-fw-swarm-area-v1";

interface FixedWingSwarmContextValue {
  vertices: LatLon[];
  drawing: boolean;
  slots: FixedWingSlot[];
  grid: FixedWingGridResponse | null;
  /** Grid no longer matches the area, participants, or config it was generated from. */
  stale: boolean;
  status: Partial<Record<FixedWingSlot, FixedWingSlotStatus>>;
  busy: boolean;
  error: string;
  setDrawing: (value: boolean) => void;
  toggleSlot: (slot: FixedWingSlot) => void;
  addVertex: (point: LatLon) => void;
  moveVertex: (index: number, point: LatLon) => void;
  removeVertex: (index: number) => void;
  clearArea: () => void;
  generate: (starts: Partial<Record<FixedWingSlot, LatLon>>) => Promise<boolean>;
  upload: () => Promise<boolean>;
  command: (mode: "AUTO" | "LOITER" | "RTL") => Promise<boolean>;
}

const Context = createContext<FixedWingSwarmContextValue | null>(null);

function signature(vertices: LatLon[], slots: FixedWingSlot[], config: FixedWingGridConfig) {
  // Calculator-only inputs don't change the generated grid.
  return JSON.stringify([vertices, slots, { ...config, plannedAirspeedMs: null, maxBankDeg: null }]);
}

function requestBody(vertices: LatLon[], slots: FixedWingSlot[], config: FixedWingGridConfig,
  starts: Partial<Record<FixedWingSlot, LatLon>>) {
  return {
    vertices, slots, starts,
    altitude_m: config.altitudeM, altitude_step_m: config.altitudeStepM,
    lane_spacing_m: config.laneSpacingM, sweep_angle_deg: config.sweepAngleDeg,
    margin_m: config.marginM, lead_in_m: config.leadInM, turn_radius_m: config.turnRadiusM,
    arc_step_deg: config.arcStepDeg, lane_order: config.laneOrder,
    speed_ms: config.speedMs, takeoff: config.takeoff, takeoff_alt_m: config.takeoffAltM,
    takeoff_pitch_deg: config.takeoffPitchDeg, end_action: config.endAction,
    loiter_radius_m: config.loiterRadiusM,
  };
}

function errorText(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

export function FixedWingSwarmProvider({ children }: { children: ReactNode }) {
  const config = useFixedWingConfig();
  const [vertices, setVertices] = useState<LatLon[]>([]);
  const [drawing, setDrawing] = useState(false);
  const [slots, setSlots] = useState<FixedWingSlot[]>([1, 2]);
  const [grid, setGrid] = useState<FixedWingGridResponse | null>(null);
  const [gridSignature, setGridSignature] = useState("");
  const [status, setStatus] = useState<Partial<Record<FixedWingSlot, FixedWingSlotStatus>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const busyRef = useRef(false);

  // The drawn area survives a reload; the grid is cheap to regenerate.
  useEffect(() => {
    let active = true;
    try {
      const cached = JSON.parse(sessionStorage.getItem(CACHE) ?? "null") as LatLon[] | null;
      if (Array.isArray(cached)) queueMicrotask(() => { if (active) setVertices(cached); });
    } catch {
      sessionStorage.removeItem(CACHE);
    }
    return () => { active = false; };
  }, []);

  const editArea = useCallback((update: (current: LatLon[]) => LatLon[]) => {
    setVertices((current) => {
      const next = update(current);
      sessionStorage.setItem(CACHE, JSON.stringify(next));
      return next;
    });
  }, []);

  const addVertex = useCallback((point: LatLon) => editArea((current) => [...current, point]), [editArea]);
  const moveVertex = useCallback((index: number, point: LatLon) =>
    editArea((current) => current.map((vertex, i) => (i === index ? point : vertex))), [editArea]);
  const removeVertex = useCallback((index: number) =>
    editArea((current) => current.filter((_, i) => i !== index)), [editArea]);
  const clearArea = useCallback(() => {
    editArea(() => []);
    setGrid(null);
    setStatus({});
  }, [editArea]);

  const toggleSlot = useCallback((slot: FixedWingSlot) => {
    setSlots((current) => {
      const next = current.includes(slot) ? current.filter((s) => s !== slot) : [...current, slot];
      return next.sort();
    });
  }, []);

  const run = async (task: () => Promise<boolean>) => {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      return await task();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const generate = (starts: Partial<Record<FixedWingSlot, LatLon>>) => run(async () => {
    if (vertices.length < 3) {
      setError("Gambar geofence minimal 3 titik di peta.");
      return false;
    }
    if (!slots.length) {
      setError("Pilih minimal satu fixed wing.");
      return false;
    }
    try {
      const response = await fetch(`${API}/api/swarm/fw/grid`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestBody(vertices, slots, config, starts)),
      });
      const value = await response.json();
      if (!response.ok) {
        throw new Error(typeof value.detail === "string" ? value.detail : "Grid tidak valid; periksa parameter.");
      }
      setGrid(value as FixedWingGridResponse);
      setGridSignature(signature(vertices, slots, config));
      setStatus({});
      setDrawing(false);
      return true;
    } catch (e) {
      setError(errorText(e, "Generate grid gagal"));
      return false;
    }
  });

  const stale = Boolean(grid) && gridSignature !== signature(vertices, slots, config);

  const upload = () => run(async () => {
    if (!grid || stale) {
      setError("Generate ulang grid sebelum upload.");
      return false;
    }
    setStatus(Object.fromEntries(grid.routes.map((route) => [route.slot, { upload: "UPLOADING" }])));
    const results = await Promise.all(grid.routes.map(async (route) => {
      try {
        const result = await uploadMission(route.slot, { items: route.mission_items });
        return [route.slot, { upload: result.success ? "ACCEPTED" : "FAILED", message: result.message }] as const;
      } catch (e) {
        return [route.slot, { upload: "FAILED", message: errorText(e, "Upload gagal") }] as const;
      }
    }));
    setStatus(Object.fromEntries(results));
    const failed = results.filter(([, value]) => value.upload !== "ACCEPTED");
    if (failed.length) setError(failed.map(([slot, value]) => `UAV 0${slot}: ${value.message}`).join(" · "));
    return failed.length === 0;
  });

  const command = (mode: "AUTO" | "LOITER" | "RTL") => run(async () => {
    const targets = grid?.routes.map((route) => route.slot) ?? slots;
    setStatus((current) => ({ ...current, ...Object.fromEntries(targets.map((slot) =>
      [slot, { ...current[slot], mode: { mode, accepted: null } }])) }));
    const results = await Promise.all(targets.map(async (slot) => {
      try {
        const ack = await setMode(slot, { mode });
        return { slot, accepted: ack.accepted, message: ack.message ?? "" };
      } catch (e) {
        return { slot, accepted: false, message: errorText(e, `${mode} gagal`) };
      }
    }));
    setStatus((current) => ({ ...current, ...Object.fromEntries(results.map(({ slot, accepted, message }) =>
      [slot, { ...current[slot], mode: { mode, accepted }, message }])) }));
    const failed = results.filter((result) => !result.accepted);
    if (failed.length) setError(failed.map(({ slot, message }) => `UAV 0${slot}: ${message}`).join(" · "));
    return failed.length === 0;
  });

  return <Context.Provider value={{ vertices, drawing, slots, grid, stale, status, busy, error,
    setDrawing, toggleSlot, addVertex, moveVertex, removeVertex, clearArea, generate, upload, command }}>
    {children}
  </Context.Provider>;
}

export function useFixedWingSwarm() {
  const value = useContext(Context);
  if (!value) throw new Error("FixedWingSwarmProvider required");
  return value;
}
