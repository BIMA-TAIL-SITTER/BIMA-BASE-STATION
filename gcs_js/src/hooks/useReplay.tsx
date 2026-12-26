"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { UAV_IDS } from "@/config/agents";
import type { TelemetryData, UAVId, UAVRecord } from "@/types/telemetry";

const API_BASE = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

export const REPLAY_SPEEDS = [0.5, 1, 2, 4, 8] as const;
// Sampling is 10 Hz; a missing or unreadable timestamp falls back to this.
const DEFAULT_STEP_MS = 100;
// A logging gap (link down, paused backend) must not freeze playback.
const MAX_STEP_MS = 3000;

type LogRow = Record<string, unknown>;

export interface ReplaySwarmUav {
  phase: string | null;
  error: string | null;
  taskStatus: string | null;
  apfRole: string | null;
}

export interface ReplayFrame {
  index: number;
  time: Date | null;
  telemetry: UAVRecord<TelemetryData | null>;
  swarmPhase: string | null;
  swarmUavs: Partial<Record<UAVId, ReplaySwarmUav>>;
  separationM: number | null;
}

interface ReplayState {
  sessionId: string | null;
  sessionName: string | null;
  loading: boolean;
  error: string | null;
  frames: ReplayFrame[];
  index: number;
  playing: boolean;
  speed: number;
  /** Rows that could not be turned into any vehicle data. */
  skippedRows: number;
}

interface ReplayActions {
  start: (sessionId: string, sessionName?: string | null) => Promise<boolean>;
  stop: () => void;
  togglePlay: () => void;
  next: () => void;
  prev: () => void;
  seek: (index: number) => void;
  cycleSpeed: () => void;
}

type ReplayStore = ReplayState & ReplayActions & {
  active: boolean;
  frame: ReplayFrame | null;
};

const ReplayContext = createContext<ReplayStore | null>(null);

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function validPosition(lat?: number, lon?: number): boolean {
  return lat !== undefined && lon !== undefined && Math.abs(lat) <= 90 && Math.abs(lon) <= 180
    && !(lat === 0 && lon === 0);
}

/** Collect `<prefix><field>` columns into one object, dropping the prefix. */
function pick(row: LogRow, prefix: string): LogRow {
  const out: LogRow = {};
  for (const [key, value] of Object.entries(row)) {
    if (key.startsWith(prefix)) out[key.slice(prefix.length)] = value;
  }
  return out;
}

function parseTime(row: LogRow): Date | null {
  const raw = row.log_timestamp;
  if (typeof raw === "string") {
    const date = new Date(raw);
    if (!Number.isNaN(date.getTime())) return date;
  }
  return null;
}

/**
 * Build per-slot telemetry from whatever a row holds.
 *
 * Older sessions have only `slot_N_*`, newer ones add `swarm_uavN_*`; either
 * may be missing. Companion state fills in copter position when the MAVLink
 * slot was not connected, so a partly integrated session still replays.
 */
function toFrame(row: LogRow, index: number, liveSlots: Set<UAVId>): ReplayFrame {
  const telemetry = { 1: null, 2: null, 3: null, 4: null } as UAVRecord<TelemetryData | null>;
  const swarmUavs: Partial<Record<UAVId, ReplaySwarmUav>> = {};

  for (const slot of UAV_IDS) {
    const mav = liveSlots.has(slot) ? pick(row, `slot_${slot}_`) : {};
    const swarm = pick(row, `swarm_uav${slot}_`);
    const hasMav = Object.keys(mav).length > 0;
    const hasSwarm = Object.keys(swarm).length > 0;

    if (hasSwarm) {
      swarmUavs[slot] = {
        phase: str(swarm.phase),
        error: str(swarm.error),
        taskStatus: str(swarm.task_status),
        apfRole: str(swarm.apf_role),
      };
    }
    if (!hasMav && !hasSwarm) continue;

    const packet: TelemetryData = { slot };
    for (const [key, value] of Object.entries(mav)) {
      if (value !== null && value !== undefined) packet[key] = value;
    }
    const swarmLive = hasSwarm && swarm.connected === true;
    if (swarmLive) {
      // Fields only filled in when the MAVLink side has nothing usable.
      const lat = num(swarm.lat);
      const lon = num(swarm.lon);
      if (!validPosition(num(packet.lat), num(packet.lon)) && validPosition(lat, lon)) {
        packet.lat = lat;
        packet.lon = lon;
      }
      packet.relative_alt_m ??= num(swarm.alt_m);
      packet.altitude_m ??= num(swarm.alt_msl_m);
      packet.heading_deg ??= num(swarm.heading_deg);
      packet.flight_mode ??= str(swarm.mode) ?? undefined;
      packet.battery_remaining_pct ??= num(swarm.battery_pct);
      packet.satellites_visible ??= num(swarm.satellites);
      packet.gps_fix ??= num(swarm.gps_fix);
      if (packet.armed === undefined && typeof swarm.armed === "boolean") packet.armed = swarm.armed;
      const vx = num(swarm.vx);
      const vy = num(swarm.vy);
      if (packet.ground_speed_ms === undefined && vx !== undefined && vy !== undefined) {
        packet.ground_speed_ms = Math.hypot(vx, vy);
      }
      packet.distance_to_wp_m ??= num(swarm.distance_to_target_m);
      packet.target_waypoint_lat ??= num(swarm.target_lat);
      packet.target_waypoint_lon ??= num(swarm.target_lon);
    }
    if (!validPosition(num(packet.lat), num(packet.lon))) {
      delete packet.lat;
      delete packet.lon;
    }
    telemetry[slot] = packet;
  }

  return {
    index,
    time: parseTime(row),
    telemetry,
    swarmPhase: str(row.swarm_phase),
    swarmUavs,
    separationM: num(row.swarm_separation_m) ?? null,
  };
}

function framesFrom(rows: unknown[]): { frames: ReplayFrame[]; skipped: number } {
  const usable = rows.filter((row): row is LogRow => typeof row === "object" && row !== null);
  // Order by log_index when present; file order is the fallback.
  const ordered = usable
    .map((row, position) => ({ row, position, key: num(row.log_index) ?? position }))
    .sort((a, b) => a.key - b.key || a.position - b.position)
    .map(({ row }) => row);
  // The backend stamps slot_N_timestamp only while that slot is connected, so a
  // timestamp that never moves means the row holds placeholder defaults, not flight data.
  const liveSlots = new Set<UAVId>();
  for (const slot of UAV_IDS) {
    const stamps = new Set(ordered.map((row) => row[`slot_${slot}_timestamp`]).filter((v) => v !== undefined));
    if (stamps.size > 1) liveSlots.add(slot);
  }
  const frames: ReplayFrame[] = [];
  let skipped = rows.length - usable.length;
  for (const row of ordered) {
    const frame = toFrame(row, frames.length, liveSlots);
    if (UAV_IDS.some((slot) => frame.telemetry[slot]) || frame.swarmPhase) {
      frames.push(frame);
    } else {
      skipped += 1;
    }
  }
  return { frames, skipped };
}

function stepMs(current: ReplayFrame, following: ReplayFrame | undefined): number {
  if (!following || !current.time || !following.time) return DEFAULT_STEP_MS;
  const gap = following.time.getTime() - current.time.getTime();
  if (!Number.isFinite(gap) || gap <= 0) return DEFAULT_STEP_MS;
  return Math.min(gap, MAX_STEP_MS);
}

const IDLE: ReplayState = {
  sessionId: null,
  sessionName: null,
  loading: false,
  error: null,
  frames: [],
  index: 0,
  playing: false,
  speed: 1,
  skippedRows: 0,
};

export function ReplayProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<ReplayState>(IDLE);
  const request = useRef(0);

  const start = useCallback(async (sessionId: string, sessionName?: string | null) => {
    const token = ++request.current;
    setState({ ...IDLE, sessionId, sessionName: sessionName ?? null, loading: true });
    let error: string | null = null;
    let rows: unknown[] = [];
    try {
      const res = await fetch(`${API_BASE}/api/logging/sessions/${sessionId}/data`);
      const json = await res.json();
      if (Array.isArray(json?.data)) rows = json.data;
      else error = json?.error === "session not found" ? "File log sesi ini tidak ditemukan" : "Data log tidak terbaca";
    } catch {
      error = "Gagal mengambil data log dari server";
    }
    if (token !== request.current) return false;
    const { frames, skipped } = framesFrom(rows);
    if (!error && frames.length === 0) error = "Sesi ini tidak berisi data yang bisa di-replay";
    if (error) {
      setState({ ...IDLE, sessionId, sessionName: sessionName ?? null, error });
      return false;
    }
    setState({
      ...IDLE,
      sessionId,
      sessionName: sessionName ?? null,
      frames,
      playing: true,
      skippedRows: skipped,
    });
    return true;
  }, []);

  const stop = useCallback(() => {
    request.current += 1;
    setState(IDLE);
  }, []);

  const togglePlay = useCallback(() => {
    setState((s) => {
      if (s.frames.length === 0) return s;
      // Pressing play at the end restarts instead of doing nothing.
      if (!s.playing && s.index >= s.frames.length - 1) return { ...s, index: 0, playing: true };
      return { ...s, playing: !s.playing };
    });
  }, []);

  const seek = useCallback((index: number) => {
    setState((s) => {
      const target = Math.max(0, Math.min(s.frames.length - 1, Math.round(index)));
      return { ...s, index: target, playing: s.playing && target < s.frames.length - 1 };
    });
  }, []);

  const next = useCallback(() => {
    setState((s) => ({ ...s, playing: false, index: Math.min(s.frames.length - 1, s.index + 1) }));
  }, []);

  const prev = useCallback(() => {
    setState((s) => ({ ...s, playing: false, index: Math.max(0, s.index - 1) }));
  }, []);

  const cycleSpeed = useCallback(() => {
    setState((s) => {
      const position = REPLAY_SPEEDS.indexOf(s.speed as (typeof REPLAY_SPEEDS)[number]);
      return { ...s, speed: REPLAY_SPEEDS[(position + 1) % REPLAY_SPEEDS.length] };
    });
  }, []);

  useEffect(() => {
    if (!state.playing || state.index >= state.frames.length - 1) return;
    const delay = stepMs(state.frames[state.index], state.frames[state.index + 1]) / state.speed;
    const timer = window.setTimeout(() => {
      setState((s) => {
        if (!s.playing) return s;
        const index = Math.min(s.frames.length - 1, s.index + 1);
        // Stop on the last sample so the header shows Play again.
        return { ...s, index, playing: index < s.frames.length - 1 };
      });
    }, delay);
    return () => window.clearTimeout(timer);
  }, [state.playing, state.index, state.speed, state.frames]);

  const store = useMemo<ReplayStore>(() => ({
    ...state,
    active: state.frames.length > 0,
    frame: state.frames[state.index] ?? null,
    start,
    stop,
    togglePlay,
    next,
    prev,
    seek,
    cycleSpeed,
  }), [state, start, stop, togglePlay, next, prev, seek, cycleSpeed]);

  return <ReplayContext.Provider value={store}>{children}</ReplayContext.Provider>;
}

export function useReplay(): ReplayStore {
  const ctx = useContext(ReplayContext);
  if (!ctx) throw new Error("useReplay must be used within a ReplayProvider");
  return ctx;
}
