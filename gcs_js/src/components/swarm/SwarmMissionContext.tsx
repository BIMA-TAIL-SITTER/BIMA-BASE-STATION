"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useGCSStore } from "@/hooks/useGCSStore";
import { useWebSocket } from "@/hooks/useWebSocket";
import type { DispatchState, DraftWaypoint, SwarmSafetyLimits } from "@/types/dispatch";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const CACHE = "bima-nearest-waypoint-draft-v1";
const EDITABLE = ["DRAFT", "UPLOADED", "PARTIAL", "FAILED_UPLOAD", "COMPLETED", "ABORTED"];
const ALTITUDE_KEY = "bima-swarm-copter-default-alt";

const planKey = (value: DispatchState) => `${value.plan.mission_id ?? ""}@${value.plan.version ?? 0}`;

interface MissionContext {
  state: DispatchState | null;
  draft: DraftWaypoint[];
  dirty: boolean;
  connected: boolean;
  locked: boolean;
  canAdd: boolean;
  busy: boolean;
  error: string;
  altitude: number;
  selected: string | null;
  token: string;
  setToken: (value: string) => void;
  setAltitude: (value: number) => void;
  select: (id: string | null) => void;
  edit: (items: DraftWaypoint[]) => void;
  add: (lat: number, lon: number, alt: number) => Promise<boolean>;
  operate: (action: string, additions?: DraftWaypoint[]) => Promise<boolean>;
  /** clearPlan drops an idle plan whose waypoints would fall outside the new geofence. */
  updateGeofence: (centerLat: number, centerLon: number, radiusM: number, clearPlan?: boolean) => Promise<boolean>;
  updateSafety: (limits: SwarmSafetyLimits) => Promise<boolean>;
  reload: () => void;
  /** Kosongkan WP — allowed while copters are disconnected. */
  canClear: boolean;
  clearAll: () => Promise<boolean>;
}

const Context = createContext<MissionContext | null>(null);

export function SwarmMissionProvider({ children }: { children: ReactNode }) {
  const { uavs } = useGCSStore();
  const [state, setState] = useState<DispatchState | null>(null);
  const [draft, setDraft] = useState<DraftWaypoint[]>([]);
  const [dirty, setDirty] = useState(false);
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [altitude, setAltitude] = useState(10);
  const [selected, select] = useState<string | null>(null);
  const [token, setToken] = useState(""); // operator secret stays in memory only
  const dirtyRef = useRef(false);
  const busyRef = useRef(false);
  const lastSnapshot = useRef(0);
  const draftRef = useRef<DraftWaypoint[]>([]);
  // Server plan the local edits started from; null when restored from the session cache.
  const draftBase = useRef<string | null>(null);
  const applyDraft = useCallback((items: DraftWaypoint[]) => {
    draftRef.current = items;
    setDraft(items);
  }, []);
  const snapshot = useCallback((value: DispatchState) => {
    setState(value);
    lastSnapshot.current = Date.now();
    setConnected(true);
    if (busyRef.current) return;
    // An empty local draft cannot be uploaded, so it must not hide a plan someone else
    // (the fixed-wing relay, another GCS) has changed on the server since.
    if (dirtyRef.current && draftRef.current.length === 0 && draftBase.current !== planKey(value)) {
      dirtyRef.current = false;
      setDirty(false);
      sessionStorage.removeItem(CACHE);
    }
    if (!dirtyRef.current) applyDraft(value.plan.waypoints ?? []);
  }, [applyDraft]);
  const onMessage = useCallback((text: string) => {
    try { snapshot(JSON.parse(text) as DispatchState); } catch { /* incomplete frame */ }
  }, [snapshot]);
  const onClose = useCallback(() => setConnected(false), []);
  const wsUrl = `${API.replace(/^http/, "ws")}/ws/swarm`;
  useWebSocket({ url: wsUrl, onMessage, onClose });

  useEffect(() => {
    let active = true;
    const cached = sessionStorage.getItem(CACHE);
    if (cached) {
      try {
        const items = JSON.parse(cached) as DraftWaypoint[];
        if (Array.isArray(items) && items.length) {
          dirtyRef.current = true;
          draftRef.current = items;
          queueMicrotask(() => { if (active) { setDraft(items); setDirty(true); } });
        } else {
          sessionStorage.removeItem(CACHE);  // nothing to restore
        }
      } catch { sessionStorage.removeItem(CACHE); }
    }
    fetch(`${API}/api/swarm/state`).then(r => {
      if (!r.ok) throw new Error("Swarm API unavailable");
      return r.json();
    }).then(data => { if (active && lastSnapshot.current === 0) snapshot(data); }).catch(() => {});
    const timer = setInterval(() => {
      if (Date.now() - lastSnapshot.current > 2500) setConnected(false);
    }, 500);
    return () => { active = false; clearInterval(timer); };
  }, [snapshot]);

  // Default waypoint altitude is a one-time Swarm Config setting, kept per browser.
  const altitudeLoaded = useRef(false);
  useEffect(() => {
    if (!altitudeLoaded.current) {
      altitudeLoaded.current = true;
      const saved = Number(localStorage.getItem(ALTITUDE_KEY));
      if (saved > 0) queueMicrotask(() => setAltitude(saved));
      return;
    }
    if (altitude > 0) localStorage.setItem(ALTITUDE_KEY, String(altitude));
  }, [altitude]);

  const locked = Boolean(state && (state.edit_locked || !EDITABLE.includes(state.phase) || state.drones.some(d => d.armed))) || busy;
  const canAdd = !busy && !state?.busy && (locked ? state?.plan.waypoints?.length ?? 0 : draft.length) < 200
    && (!locked || Boolean(state?.append_allowed && connected && token));
  const edit = useCallback((items: DraftWaypoint[]) => {
    if (locked) return;
    const normalized = items.map((item, index) => ({ ...item, sequence: index + 1 }));
    if (!dirtyRef.current) draftBase.current = state ? planKey(state) : null;
    dirtyRef.current = true;
    setDirty(true);
    applyDraft(normalized);
    sessionStorage.setItem(CACHE, JSON.stringify(normalized));
  }, [locked, state, applyDraft]);
  const add = async (lat: number, lon: number, alt: number) => {
    if (!canAdd || busyRef.current || ![lat, lon, alt].every(Number.isFinite) || alt <= 0) return false;
    const task_id = `wp-${crypto.randomUUID()}`;
    if (locked) {
      return operate("append", [{ task_id, sequence: (state?.plan.waypoints?.length ?? 0) + 1, lat, lon, alt_m: alt }]);
    }
    edit([...draft, { task_id, sequence: draft.length + 1, lat, lon, alt_m: alt }]);
    select(task_id);
    return true;
  };
  const reload = () => {
    dirtyRef.current = false;
    setDirty(false);
    applyDraft(state?.plan.waypoints ?? []);
    sessionStorage.removeItem(CACHE);
  };

  const operate = async (action: string, additions?: DraftWaypoint[]) => {
    if (busyRef.current || !connected) return false;
    busyRef.current = true;
    setBusy(true);
    setError("");
    const request = async (path: string, body: unknown): Promise<DispatchState> => {
      const response = await fetch(`${API}/api/swarm/${path}`, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      const value = await response.json();
      if (!response.ok) throw new Error(typeof value.detail === "string" ? value.detail : JSON.stringify(value.detail));
      return value as DispatchState;
    };
    try {
      let current = state;
      if (action === "upload" && (dirtyRef.current || !state?.plan.mission_id)) {
        const endpoints: Record<string, { host: string; port: number }> = {};
        for (const slot of [3, 4] as const) {
          const config = uavs[slot];
          if (!config?.raspiIp || !config.missionUdpPort) throw new Error(`Configure UAV-${slot} companion IP and Mission UDP Port in Edit Connection`);
          endpoints[String(slot)] = { host: config.raspiIp, port: Number(config.missionUdpPort) };
        }
        current = await request("missions", {
          mission_id: state?.plan.mission_id ?? `swarm-${crypto.randomUUID()}`,
          version: (state?.plan.version ?? 0) + 1,
          coordinate_frame: "GLOBAL_RELATIVE_ALT", waypoints: draft, endpoints,
        });
        setState(current);
        dirtyRef.current = false;
        setDirty(false);
        sessionStorage.removeItem(CACHE);
      }
      if (!current?.plan.mission_id) throw new Error("Upload a mission first");
      const result = await request(`missions/${current.plan.mission_id}/${action}`, {
        version: current.plan.version, confirmation: `CONFIRM_${action.toUpperCase()}`,
        ...(action === "append" ? { waypoints: additions ?? current.append_pending?.waypoints ?? [] } : {}),
      });
      setState(result);
      if (!dirtyRef.current) applyDraft(result.plan.waypoints ?? []);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Mission request failed");
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const putConfig = async (path: string, body: unknown, failure: string) => {
    if (busyRef.current || !connected) return false;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`${API}/api/swarm/${path}`, {
        method: "PUT", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      const value = await response.json();
      if (!response.ok) throw new Error(typeof value.detail === "string" ? value.detail : JSON.stringify(value.detail));
      setState(value as DispatchState);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : failure);
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  const updateGeofence = (centerLat: number, centerLon: number, radiusM: number, clearPlan = false) =>
    putConfig("geofence", { center_lat: centerLat, center_lon: centerLon, radius_m: radiusM, ...(clearPlan ? { clear_plan: true } : {}) },
      "Geofence update failed");
  const updateSafety = (limits: SwarmSafetyLimits) => putConfig("safety", limits, "Safety update failed");
  // Kosongkan WP: clear the local draft and, if the server holds a plan, drop it too.
  // Does not need the copter links (only a connected ARMED copter blocks it server-side).
  const canClear = !busy && !state?.busy && Boolean(!state || EDITABLE.includes(state.phase))
    && !state?.drones.some(d => d.connected && d.armed)
    && (draft.length > 0 || (state?.plan.waypoints?.length ?? 0) > 0);
  const clearAll = async () => {
    if (!canClear || busyRef.current) return false;
    if (!state?.plan.mission_id) {
      dirtyRef.current = false;
      setDirty(false);
      applyDraft([]);
      sessionStorage.removeItem(CACHE);
      return true;
    }
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`${API}/api/swarm/missions`, {
        method: "DELETE", headers: { Authorization: `Bearer ${token}` },
      });
      const value = await response.json();
      if (!response.ok) throw new Error(typeof value.detail === "string" ? value.detail : JSON.stringify(value.detail));
      setState(value as DispatchState);
      dirtyRef.current = false;
      setDirty(false);
      applyDraft([]);
      sessionStorage.removeItem(CACHE);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gagal mengosongkan waypoint");
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const viewingLive = Boolean(state && (state.edit_locked || !EDITABLE.includes(state.phase)));
  return <Context.Provider value={{ state, draft: viewingLive ? state?.plan.waypoints ?? [] : draft,
    dirty: viewingLive ? false : dirty, connected, locked, canAdd, busy, error, altitude,
    selected, token, setToken, setAltitude, select, edit, add, operate, updateGeofence, updateSafety,
    reload, canClear, clearAll }}>{children}</Context.Provider>;
}

export function useSwarmMission() {
  const value = useContext(Context);
  if (!value) throw new Error("SwarmMissionProvider required");
  return value;
}
