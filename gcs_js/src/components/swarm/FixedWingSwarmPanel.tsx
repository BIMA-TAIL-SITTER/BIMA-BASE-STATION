"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import Link from "next/link";
import { FIXED_WING_IDS, UAV_AGENT_BY_ID } from "@/config/agents";
import { updateFixedWingConfig, useFixedWingConfig } from "@/lib/swarmConfig";
import { companionState, useFwCompanionStatus, type FwCompanionLink, type FwCompanionState } from "@/hooks/useFwCompanionStatus";
import { useFixedWingSwarm } from "./FixedWingSwarmContext";
import { NumberField } from "./NumberField";
import type { FixedWingSlot, LatLon } from "@/types/fixedWingSwarm";
import type { MavlinkStatus, TelemetryData, UAVRecord } from "@/types/telemetry";

interface FixedWingSwarmPanelProps {
  telemetry: UAVRecord<TelemetryData | null>;
  mavlinkStatuses: UAVRecord<MavlinkStatus>;
}

const MODE_LABELS = { AUTO: "Mulai AUTO", LOITER: "Tahan (LOITER)", RTL: "RTL" } as const;
type FixedWingMode = keyof typeof MODE_LABELS;

function formatDistance(meters: number) {
  return meters >= 1000 ? `${(meters / 1000).toFixed(2)} km` : `${Math.round(meters)} m`;
}

function formatDuration(seconds: number | null) {
  if (seconds === null) return null;
  const minutes = Math.floor(seconds / 60);
  return `±${minutes}:${String(Math.round(seconds % 60)).padStart(2, "0")} mnt`;
}

const COMPANION_CHIP: Record<FwCompanionState, { label: string; tone: string }> = {
  CONNECTED: { label: "Terhubung", tone: "is-armed" },
  DISCONNECTED: { label: "Terputus", tone: "is-disconnected" },
  PORT_FAILED: { label: "Port gagal", tone: "is-disconnected" },
  NO_PORT: { label: "Port belum diatur", tone: "is-disarmed" },
  UNKNOWN: { label: "Status ?", tone: "" },
};

function companionTitle(state: FwCompanionState, link: FwCompanionLink | undefined) {
  switch (state) {
    case "CONNECTED": return `Companion FW mengirim data ke JSON port ${link!.port} (${link!.age_s!.toFixed(1)} s lalu).`;
    case "DISCONNECTED": return link?.age_s != null
      ? `Tidak ada paket dari companion FW selama ${link.age_s.toFixed(0)} s di JSON port ${link.port}.`
      : `Belum pernah menerima paket dari companion FW di JSON port ${link?.port}.`;
    case "PORT_FAILED": return `JSON port ${link?.port} tidak bisa dibuka di base station (sudah dipakai?).`;
    case "NO_PORT": return "Isi JSON Port UAV ini di Edit Connection agar companion FW terpantau.";
    default: return "Status companion belum tersedia dari base station.";
  }
}

function validPosition(packet: TelemetryData | null): LatLon | null {
  const lat = packet?.lat;
  const lon = packet?.lon;
  if (typeof lat !== "number" || typeof lon !== "number" || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return lat === 0 && lon === 0 ? null : [lat, lon];
}

export function FixedWingSwarmPanel({ telemetry, mavlinkStatuses }: FixedWingSwarmPanelProps) {
  const fw = useFixedWingSwarm();
  const config = useFixedWingConfig();
  const [confirm, setConfirm] = useState<FixedWingMode | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (confirm) dialog.current?.showModal();
    else dialog.current?.close();
  }, [confirm]);
  const companions = useFwCompanionStatus();

  if (fw.drawing) {
    const count = fw.vertices.length;
    return <div className="fw-drawing-bar" role="status">
      <span><strong>Gambar geofence</strong> Klik kiri peta untuk menambah titik · {count} titik{count < 3 ? " (min. 3)" : ""}</span>
      <div className="swarm-mission-actions">
        <button type="button" className="operations-button is-secondary" disabled={!count} onClick={() => fw.removeVertex(count - 1)}>Undo titik</button>
        <button type="button" className="operations-button is-primary" onClick={() => fw.setDrawing(false)}>Selesai</button>
      </div>
    </div>;
  }

  const online = (slot: FixedWingSlot) => mavlinkStatuses[slot] !== "DISCONNECTED";
  const targets = fw.grid?.routes.map((route) => route.slot) ?? fw.slots;
  const offline = targets.filter((slot) => !online(slot));
  const offlineText = offline.map((slot) => UAV_AGENT_BY_ID[slot].shortLabel).join(" & ");
  const uploaded = Boolean(fw.grid) && !fw.stale && targets.every((slot) => fw.status[slot]?.upload === "ACCEPTED");
  const reasons = {
    generate: fw.busy ? "Proses sedang berjalan." : fw.vertices.length < 3 ? "Gambar geofence minimal 3 titik di peta."
      : !fw.slots.length ? "Pilih minimal satu fixed wing." : "",
    upload: fw.busy ? "Proses sedang berjalan." : !fw.grid ? "Generate grid dulu." : fw.stale ? "Area / parameter berubah; generate ulang grid."
      : offline.length ? `${offlineText} terputus.` : "",
    AUTO: fw.busy ? "Proses sedang berjalan." : !uploaded ? "Upload grid ke semua fixed wing peserta dulu." : offline.length ? `${offlineText} terputus.` : "",
    LOITER: fw.busy ? "Proses sedang berjalan." : offline.length === targets.length ? "Semua fixed wing terputus." : "",
    RTL: fw.busy ? "Proses sedang berjalan." : offline.length === targets.length ? "Semua fixed wing terputus." : "",
  };
  const generate = () => {
    const starts: Partial<Record<FixedWingSlot, LatLon>> = {};
    for (const slot of fw.slots) {
      const position = validPosition(telemetry[slot]);
      if (position) starts[slot] = position;
    }
    void fw.generate(starts);
  };
  const actionButton = (key: keyof typeof reasons, label: string, tone: string, onClick: () => void) =>
    <span className="swarm-action-hint" title={reasons[key] || label}>
      <button type="button" className={`operations-button ${tone}`} disabled={Boolean(reasons[key])} onClick={onClick}>{label}</button>
    </span>;
  const notArmed = targets.filter((slot) => telemetry[slot] && !telemetry[slot]?.armed);

  return <section className="fw-swarm-panel" aria-label="Fixed wing swarm">
    <div className="fw-participants" role="group" aria-label="Fixed wing peserta">
      {FIXED_WING_IDS.map((id) => {
        const slot = id as FixedWingSlot;
        const agent = UAV_AGENT_BY_ID[slot];
        const packet = telemetry[slot];
        const selected = fw.slots.includes(slot);
        const status = fw.status[slot];
        const companion = companionState(companions[slot]);
        return <button key={slot} type="button" className={`fw-participant ${selected ? "is-selected" : ""}`}
          aria-pressed={selected} disabled={fw.busy} onClick={() => fw.toggleSlot(slot)}
          style={{ "--agent-color": agent.color } as CSSProperties}>
          <span className="fw-participant-head">
            <span className="fw-participant-name"><span className="swarm-overlay-uav-dot" style={{ background: agent.color }} aria-hidden="true" />{agent.shortLabel}</span>
            <span className={`mavlink-status swarm-chip ${COMPANION_CHIP[companion].tone}`}
              title={companionTitle(companion, companions[slot])}>{COMPANION_CHIP[companion].label}</span>
          </span>
          <span className="swarm-drone-chips">
            <span className={`mavlink-status swarm-chip ${online(slot) ? "is-armed" : "is-disconnected"}`}
              title="Link MAVLink base station ke autopilot">{online(slot) ? "MAVLink ✓" : "MAVLink terputus"}</span>
            {online(slot) && packet?.flight_mode && <span className="mavlink-status swarm-chip">{packet.flight_mode}</span>}
            {online(slot) && typeof packet?.armed === "boolean" && <span className={`mavlink-status swarm-chip ${packet.armed ? "is-armed" : "is-disarmed"}`}>{packet.armed ? "ARMED" : "DISARMED"}</span>}
            {online(slot) && Number.isFinite(packet?.total_waypoints) && packet!.total_waypoints! > 0
              && <span className="mavlink-status swarm-chip">WP {packet!.current_waypoint ?? 0}/{packet!.total_waypoints}</span>}
            {status?.upload && <span className={`mavlink-status swarm-chip ${status.upload === "ACCEPTED" ? "is-armed" : status.upload === "FAILED" ? "is-disconnected" : "is-disarmed"}`}
              title={status.message}>{status.upload === "ACCEPTED" ? "Grid ✓" : status.upload === "FAILED" ? "Upload gagal" : "Mengunggah…"}</span>}
            {status?.mode && <span className={`mavlink-status swarm-chip ${status.mode.accepted ? "is-armed" : status.mode.accepted === false ? "is-disconnected" : "is-disarmed"}`}
              title={status.message}>{status.mode.mode} {status.mode.accepted ? "✓" : status.mode.accepted === false ? "✕" : "…"}</span>}
          </span>
          <small>{selected ? "Ikut swarm" : "Tidak ikut"}</small>
        </button>;
      })}
    </div>

    <div className="fw-area-row">
      <div>
        <strong>Geofence grid</strong>
        <span>{fw.vertices.length ? `${fw.vertices.length} titik${fw.vertices.length < 3 ? " · minimal 3" : ""}` : "Belum ada area"}
          {fw.grid && ` · ${(fw.grid.area_m2 / 10000).toFixed(2)} ha · sudut ${fw.grid.sweep_angle_deg.toFixed(0)}°`}</span>
      </div>
      <div className="swarm-mission-actions">
        <button type="button" className="operations-button is-secondary" disabled={fw.busy}
          title="Klik kiri peta untuk menambah titik; seret titik untuk menggeser, klik kanan untuk menghapus"
          onClick={() => fw.setDrawing(true)}>{fw.vertices.length ? "Ubah area" : "Gambar area"}</button>
        <button type="button" className="operations-button is-secondary" disabled={fw.busy || !fw.vertices.length} onClick={fw.clearArea}>Hapus area</button>
      </div>
    </div>

    <div className="fw-grid-fields">
      <NumberField label="Lebar lintasan" unit="m" value={config.laneSpacingM} min={5} max={2000}
        onChange={(value) => value !== null && updateFixedWingConfig({ laneSpacingM: value })} />
      <NumberField label="Sudut sapuan" unit="°" hint="Kosong = ikuti sisi terpanjang geofence" value={config.sweepAngleDeg} min={-360} max={360} allowEmpty placeholder="Auto"
        onChange={(value) => updateFixedWingConfig({ sweepAngleDeg: value })} />
      <NumberField label={`Altitude ${UAV_AGENT_BY_ID[targets[0] ?? 1].shortLabel}`} unit="m" value={config.altitudeM} min={1} max={1000}
        onChange={(value) => value !== null && updateFixedWingConfig({ altitudeM: value })} />
    </div>
    <p className="swarm-config-hint">
      <span>{config.turnRadiusM > 0 ? `Dubins R ${config.turnRadiusM} m · ${config.laneOrder === "OPTIMIZED" ? "urutan optimasi" : "berurutan"}` : "Tanpa Dubins"}
        {" "}· UAV kedua +{config.altitudeStepM} m · lead-in {config.leadInM} m · akhir {config.endAction}{config.takeoff ? " · dengan takeoff" : ""}</span>
      <Link href="/swarm-config#fixed-wing">Parameter lain</Link>
    </p>

    <div className="swarm-mission-actions">
      {actionButton("generate", fw.grid && !fw.stale ? "Generate ulang" : "Generate grid", "is-primary", generate)}
      {fw.stale && <span className="mavlink-status swarm-chip is-disarmed">Grid usang</span>}
    </div>

    {fw.grid && <div className="fw-route-list">
      {fw.grid.routes.map((route) => {
        const agent = UAV_AGENT_BY_ID[route.slot];
        return <div key={route.slot} className="fw-route" style={{ borderColor: agent.color }}>
          <strong>{agent.shortLabel}</strong>
          <span>{route.lane_count} lintasan · {formatDistance(route.distance_m)}</span>
          <span>{route.altitude_m} m · {route.mission_items.length} item{route.estimated_time_s !== null ? ` · ${formatDuration(route.estimated_time_s)}` : ""}</span>
        </div>;
      })}
    </div>}
    {fw.grid && fw.grid.warnings.length > 0 && <ul className="fw-warning-list">
      {fw.grid.warnings.map((warning) => <li key={warning}>{warning}</li>)}
    </ul>}

    <div className="swarm-mission-workflow" role="group" aria-label="Upload grid lalu mulai AUTO">
      {actionButton("upload", fw.busy && !uploaded ? "Mengunggah…" : "Upload grid", "is-secondary", () => void fw.upload())}
      {actionButton("AUTO", MODE_LABELS.AUTO, "is-primary", () => setConfirm("AUTO"))}
      {actionButton("LOITER", MODE_LABELS.LOITER, "is-secondary", () => void fw.command("LOITER"))}
    </div>
    <div className="swarm-mission-emergency" role="group" aria-label="Kembali ke home">
      <div className="swarm-action-feedback" aria-live="polite">
        {fw.error && <span className="swarm-mission-error" role="alert">{fw.error}</span>}
      </div>
      {actionButton("RTL", "RTL semua FW", "is-danger", () => setConfirm("RTL"))}
    </div>

    <dialog ref={dialog} className="operations-dialog swarm-confirm-dialog" onCancel={() => setConfirm(null)} aria-labelledby="fw-confirm-title">
      <h2 id="fw-confirm-title">{confirm === "AUTO" ? "Mulai grid fixed wing?" : "RTL semua fixed wing?"}</h2>
      <p>{targets.map((slot) => UAV_AGENT_BY_ID[slot].shortLabel).join(" & ")} → mode {confirm}.</p>
      <p>{confirm === "AUTO"
        ? "Pesawat mengikuti grid yang terunggah dari WP aktifnya. Pastikan WP aktif berada di awal misi."
        : "Pesawat meninggalkan grid dan kembali ke home."}</p>
      {confirm === "AUTO" && notArmed.length > 0 && <p className="swarm-mission-error">
        {notArmed.map((slot) => UAV_AGENT_BY_ID[slot].shortLabel).join(" & ")} belum ARMED{config.takeoff ? "; takeoff dimulai setelah di-ARM." : "."}</p>}
      <div className="operations-dialog-actions">
        <button type="button" className="operations-button is-secondary" autoFocus onClick={() => setConfirm(null)}>Batal</button>
        <button type="button" className={`operations-button ${confirm === "RTL" ? "is-danger" : "is-primary"}`}
          disabled={Boolean(confirm && reasons[confirm])} onClick={() => {
            if (confirm) void fw.command(confirm);
            setConfirm(null);
          }}>Konfirmasi {confirm ? MODE_LABELS[confirm] : ""}</button>
      </div>
    </dialog>
  </section>;
}
