"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { UAV_AGENT_BY_ID } from "@/config/agents";
import {
  DEFAULT_FIXED_WING_CONFIG,
  resetFixedWingConfig,
  turnRadiusFor,
  updateFixedWingConfig,
  useFixedWingConfig,
  type FixedWingEndAction,
  type FixedWingLaneOrder,
} from "@/lib/swarmConfig";
import { NumberField } from "./NumberField";
import { useSwarmMission } from "./SwarmMissionContext";
import { APF_KEYS, type SwarmSafetyLimits } from "@/types/dispatch";

const GeofencePickerMap = dynamic(() => import("@/components/map/GeofencePickerMap"), { ssr: false });

type LimitKey = "min_alt_m" | "max_alt_m" | "takeoff_alt_m" | "min_battery_pct" | "min_separation_m";
type ApfKey = (typeof APF_KEYS)[number];

const LIMIT_FIELDS: { key: LimitKey; label: string; unit: string; max: number }[] = [
  { key: "min_alt_m", label: "Altitude min.", unit: "m", max: 500 },
  { key: "max_alt_m", label: "Altitude maks.", unit: "m", max: 500 },
  { key: "takeoff_alt_m", label: "Altitude takeoff", unit: "m", max: 500 },
  { key: "min_battery_pct", label: "Baterai min.", unit: "%", max: 100 },
  { key: "min_separation_m", label: "Jarak aman", unit: "m", max: 500 },
];

const APF_FIELDS: { key: ApfKey; label: string; unit?: string }[] = [
  { key: "hysteresis_enter_m", label: "Aktif di bawah", unit: "m" },
  { key: "hysteresis_exit_m", label: "Lepas di atas", unit: "m" },
  { key: "d_influence", label: "Radius pengaruh", unit: "m" },
  { key: "max_lateral_offset_m", label: "Offset lateral maks.", unit: "m" },
  { key: "prediction_horizon", label: "Horizon prediksi", unit: "s" },
  { key: "tick_rate_hz", label: "Laju kontrol", unit: "Hz" },
  { key: "k_att", label: "Gain atraktif k_att" },
  { key: "k_rep", label: "Gain repulsif k_rep" },
];

const END_ACTIONS: { value: FixedWingEndAction; label: string }[] = [
  { value: "RTL", label: "RTL" },
  { value: "LOITER", label: "LOITER di titik akhir" },
  { value: "NONE", label: "Tanpa aksi" },
];

const LANE_ORDERS: { value: FixedWingLaneOrder; label: string }[] = [
  { value: "OPTIMIZED", label: "Optimasi Dubins (boleh lompat)" },
  { value: "SEQUENTIAL", label: "Berurutan" },
];

const NO_CHANGES = "Belum ada perubahan.";

function distanceM(lat1: number, lon1: number, lat2: number, lon2: number) {
  const rad = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * rad) / 2) ** 2
    + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lon2 - lon1) * rad) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(a));
}

export function SwarmConfigManager() {
  const mission = useSwarmMission();
  const { state, connected, busy, locked, token } = mission;
  const safety = state?.safety;
  const fwConfig = useFixedWingConfig();
  const [notice, setNotice] = useState("");
  // Which save produced mission.error, so the error is shown next to that button.
  const [lastAction, setLastAction] = useState<"geofence" | "limits" | null>(null);
  const [geoEdits, setGeoEdits] = useState<{ lat?: number | null; lon?: number | null; radius?: number | null }>({});
  const [limitEdits, setLimitEdits] = useState<Partial<Record<LimitKey, number>>>({});
  const [apfEdits, setApfEdits] = useState<Partial<Record<ApfKey, number>>>({});

  const editReason = !connected ? "Base station terputus."
    : busy || state?.busy ? "Proses misi masih berlangsung."
    : locked ? "Terkunci selama operasi misi / copter ARMED."
    : !token ? "Isi token operator dulu." : "";

  // Geofence: edits overlay the server values until saved.
  const lat = geoEdits.lat !== undefined ? geoEdits.lat : safety?.center_lat ?? null;
  const lon = geoEdits.lon !== undefined ? geoEdits.lon : safety?.center_lon ?? null;
  const radius = geoEdits.radius !== undefined ? geoEdits.radius : safety?.radius_m ?? 200;
  const geoValid = lat !== null && lon !== null && radius !== null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && radius > 0 && radius <= 10000;
  const geoDirty = Object.keys(geoEdits).length > 0;
  const geoConfigured = typeof safety?.center_lat === "number" && typeof safety?.center_lon === "number";
  // The server refuses a geofence that leaves the current plan's waypoints outside it.
  const outsideCount = geoValid ? (state?.plan.waypoints ?? [])
    .filter((wp) => distanceM(wp.lat, wp.lon, lat!, lon!) > radius!).length : 0;
  const geoReason = editReason || (!geoValid ? "Lengkapi lintang, bujur, dan radius (1–10000 m)."
    : !geoDirty ? NO_CHANGES
    : outsideCount ? `${outsideCount} WP misi copter yang tersimpan berada di luar geofence baru.` : "");
  const canClearPlan = outsideCount > 0 && geoDirty && !editReason;
  const fillFrom = (slot: 3 | 4) => {
    const drone = state?.drones.find((d) => d.drone_id === slot);
    if (typeof drone?.lat === "number" && typeof drone?.lon === "number" && (drone.lat !== 0 || drone.lon !== 0)) {
      setGeoEdits((current) => ({ ...current, lat: Number(drone.lat!.toFixed(7)), lon: Number(drone.lon!.toFixed(7)) }));
    }
  };
  const saveGeofence = async (clearPlan = false) => {
    if (clearPlan ? !canClearPlan : geoReason) return;
    if (clearPlan && !window.confirm(`Hapus misi copter yang tersimpan (${state?.plan.waypoints?.length ?? 0} WP) lalu simpan geofence baru?`)) return;
    setNotice("");
    setLastAction("geofence");
    if (await mission.updateGeofence(lat!, lon!, radius!, clearPlan)) {
      setGeoEdits({});
      setNotice(`Geofence tersimpan${clearPlan ? " dan misi lama dihapus" : ""}. Salin JSON companion ke kedua Pi lalu restart companion.`);
    }
  };

  // Limits + APF are saved together as one partial update.
  const limit = (key: LimitKey) => limitEdits[key] ?? safety?.[key] ?? null;
  const apf = (key: ApfKey) => apfEdits[key] ?? safety?.apf?.[key] ?? null;
  const limitsDirty = Object.keys(limitEdits).length + Object.keys(apfEdits).length > 0;
  const [minAlt, maxAlt, takeoffAlt, separation] = [limit("min_alt_m"), limit("max_alt_m"), limit("takeoff_alt_m"), limit("min_separation_m")];
  const [enter, exit] = [apf("hysteresis_enter_m"), apf("hysteresis_exit_m")];
  const limitsProblem = minAlt !== null && maxAlt !== null && takeoffAlt !== null && !(minAlt <= takeoffAlt && takeoffAlt <= maxAlt)
    ? "Harus berlaku: alt minimum ≤ alt takeoff ≤ alt maksimum."
    : separation !== null && enter !== null && exit !== null && !(separation < enter && enter < exit)
      ? "Harus berlaku: jarak aman < APF aktif < APF lepas." : "";
  const limitsReason = editReason || limitsProblem || (!limitsDirty ? NO_CHANGES : "");
  const saveLimits = async () => {
    if (limitsReason) return;
    setNotice("");
    setLastAction("limits");
    const body: SwarmSafetyLimits = { ...limitEdits, ...(Object.keys(apfEdits).length ? { apf: apfEdits } : {}) };
    if (await mission.updateSafety(body)) {
      setLimitEdits({});
      setApfEdits({});
      setNotice("Batas keselamatan tersimpan. Salin JSON companion ke kedua Pi lalu restart companion.");
    }
  };

  const piJson = safety && geoConfigured ? JSON.stringify({
    center_lat: safety.center_lat, center_lon: safety.center_lon, radius_m: safety.radius_m,
    min_alt_m: safety.min_alt_m, max_alt_m: safety.max_alt_m, takeoff_alt_m: safety.takeoff_alt_m,
    min_battery_pct: safety.min_battery_pct, min_separation_m: safety.min_separation_m, apf: safety.apf,
  }, null, 2) : "";

  const suggestedRadius = turnRadiusFor(fwConfig.plannedAirspeedMs, fwConfig.maxBankDeg);
  const arcSpacing = fwConfig.turnRadiusM * (fwConfig.arcStepDeg * Math.PI / 180);
  const drones = (state?.drones ?? []).flatMap((drone) =>
    typeof drone.lat === "number" && typeof drone.lon === "number" && (drone.lat !== 0 || drone.lon !== 0)
      ? [{ id: drone.drone_id, lat: drone.lat, lon: drone.lon, color: UAV_AGENT_BY_ID[drone.drone_id].color }] : []);

  const saveButton = (reason: string, label: string, onClick: () => void) =>
    <span className="swarm-action-hint" title={reason || label}>
      <button type="button" className="operations-button is-primary" disabled={Boolean(reason)} onClick={onClick}>{label}</button>
    </span>;
  // Why a save can't happen, or why it failed, stated next to its button instead of only in a tooltip.
  const saveFeedback = (action: "geofence" | "limits", reason: string) => {
    const failed = lastAction === action && mission.error;
    if (failed) return <p className="swarm-config-feedback is-error" role="alert">{mission.error}</p>;
    if (reason && reason !== NO_CHANGES) return <p className="swarm-config-feedback">{reason}</p>;
    return null;
  };

  return <div className="swarm-config-workspace">
    <header className="operations-page-header">
      <div>
        <h1>Swarm Config</h1>
        <p>Parameter yang cukup diatur sekali per lokasi / sesi. Operasi harian (gambar area, upload, mulai) ada di tombol SWARM pada peta.</p>
      </div>
      <div className="operations-page-code">
        SWARM
        <span>{connected ? `BASE STATION · ${state?.phase ?? "—"}` : "BASE STATION TERPUTUS"}</span>
      </div>
    </header>

    {mission.error && !lastAction && <div className="operations-message is-error" role="alert">{mission.error}</div>}
    {notice && <div className="operations-message is-ok" role="status">{notice}</div>}

    <div className="swarm-config-columns">
      <div className="swarm-config-column" aria-labelledby="swarm-config-copter">
      <header className="swarm-config-column-head">
        <h2 id="swarm-config-copter">Copter</h2>
        <span>Disimpan di base station</span>
      </header>

      <section className="operations-section swarm-config-section">
        <div className="operations-section-heading"><div><h2>Akses operator</h2><small>Semua perintah misi copter</small></div></div>
        <div className="swarm-config-body">
          <label className="operations-field"><span>Token operator <small>hanya di memori</small></span>
            <input type="password" autoComplete="off" value={token} onChange={(event) => mission.setToken(event.target.value)} /></label>
          <p className="swarm-append-hint">Token tidak disimpan di browser; isi ulang setelah reload halaman. Server memverifikasinya di setiap perintah.</p>
          <NumberField label="Altitude default WP" unit="m" hint="Altitude awal WP baru saat klik kanan peta" value={mission.altitude}
            min={safety?.min_alt_m ?? 1} max={safety?.max_alt_m ?? 500}
            onChange={(value) => value !== null && mission.setAltitude(value)} />
        </div>
      </section>

      <section className="operations-section swarm-config-section">
        <div className="operations-section-heading"><div><h2>Geofence lokasi</h2>
          <small>{geoConfigured ? `Aktif: ${safety!.center_lat!.toFixed(6)}, ${safety!.center_lon!.toFixed(6)} · ${safety!.radius_m} m` : "Belum diatur · wajib sebelum upload"}</small></div></div>
        <div className="swarm-config-body swarm-config-geofence">
          <div className="swarm-config-map">
            <GeofencePickerMap center={lat !== null && lon !== null ? [lat, lon] : null} radiusM={radius ?? 0}
              applied={geoConfigured ? { center: [safety!.center_lat!, safety!.center_lon!], radiusM: safety!.radius_m } : null}
              drones={drones} onPick={(pickedLat, pickedLon) => !locked
                && setGeoEdits((current) => ({ ...current, lat: Number(pickedLat.toFixed(7)), lon: Number(pickedLon.toFixed(7)) }))} />
            <small>Klik peta untuk menaruh pusat. Kuning = draft, biru putus-putus = yang berlaku.</small>
          </div>
          <div className="swarm-config-fields is-cols-3">
            <NumberField label="Pusat lintang" value={lat} min={-90} max={90} disabled={locked}
              onChange={(value) => setGeoEdits((current) => ({ ...current, lat: value }))} allowEmpty />
            <NumberField label="Pusat bujur" value={lon} min={-180} max={180} disabled={locked}
              onChange={(value) => setGeoEdits((current) => ({ ...current, lon: value }))} allowEmpty />
            <NumberField label="Radius" unit="m" value={radius} min={1} max={10000} disabled={locked}
              onChange={(value) => setGeoEdits((current) => ({ ...current, radius: value }))} allowEmpty />
            <div className="swarm-mission-actions">
              <button type="button" className="operations-button is-secondary" disabled={locked} onClick={() => fillFrom(3)}>Posisi UAV 03</button>
              <button type="button" className="operations-button is-secondary" disabled={locked} onClick={() => fillFrom(4)}>Posisi UAV 04</button>
              <button type="button" className="operations-button is-secondary" disabled={!geoDirty} onClick={() => setGeoEdits({})}>Batal</button>
              {saveButton(geoReason, "Simpan geofence", () => void saveGeofence())}
              {canClearPlan && <button type="button" className="operations-button is-danger"
                title="Misi copter lama sudah tidak berlaku di lokasi baru"
                onClick={() => void saveGeofence(true)}>Hapus misi lama & simpan</button>}
            </div>
            {saveFeedback("geofence", geoReason)}
          </div>
        </div>
      </section>

      <section className="operations-section swarm-config-section">
        <div className="operations-section-heading"><div><h2>Batas keselamatan & APF</h2>
          <small>Dipakai base station dan companion; perubahan memerlukan upload ulang misi</small></div></div>
        <div className="swarm-config-body">
          <div className="swarm-config-fields is-cols-5">
            {LIMIT_FIELDS.map((field) => <NumberField key={field.key} label={field.label} unit={field.unit} value={limit(field.key)}
              min={0.1} max={field.max} disabled={locked}
              onChange={(value) => value !== null && setLimitEdits((current) => ({ ...current, [field.key]: value }))} />)}
          </div>
          <h3 className="swarm-config-subheading">Penghindaran tabrakan (APF)</h3>
          <div className="swarm-config-fields is-cols-4">
            {APF_FIELDS.map((field) => <NumberField key={field.key} label={field.label} unit={field.unit} value={apf(field.key)}
              min={0.001} disabled={locked}
              onChange={(value) => value !== null && setApfEdits((current) => ({ ...current, [field.key]: value }))} />)}
          </div>
          {limitsProblem && <p className="swarm-mission-error" role="alert">{limitsProblem}</p>}
          <div className="swarm-mission-actions">
            <button type="button" className="operations-button is-secondary" disabled={!limitsDirty} onClick={() => { setLimitEdits({}); setApfEdits({}); }}>Batal</button>
            {saveButton(limitsReason, "Simpan batas & APF", () => void saveLimits())}
          </div>
          {saveFeedback("limits", limitsProblem ? "" : limitsReason)}
        </div>
      </section>

      <section className="operations-section swarm-config-section">
        <div className="operations-section-heading"><div><h2>Sinkronisasi companion</h2><small>Hash konfigurasi Pi harus cocok</small></div></div>
        <div className="swarm-config-body">
          <div className="swarm-geofence-sync">
            {([3, 4] as const).map((slot) => {
              const drone = state?.drones.find((d) => d.drone_id === slot);
              const match = drone?.safety_hash && state?.safety_hash ? drone.safety_hash === state.safety_hash : null;
              return <span key={slot} className={`mavlink-status swarm-chip ${match === true ? "is-armed" : match === false ? "is-disconnected" : "is-disarmed"}`}
                title={match === null ? "Menunggu laporan companion." : match ? "Konfigurasi Pi cocok dengan base station." : "Pi memakai konfigurasi lama; salin JSON lalu restart companion."}>
                UAV {String(slot).padStart(2, "0")}: {match === null ? "Menunggu" : match ? "Cocok" : "Tak cocok"}</span>;
            })}
          </div>
          {piJson ? <>
            <pre className="swarm-geofence-json">{piJson}</pre>
            <div className="swarm-mission-actions">
              <button type="button" className="operations-button is-secondary" onClick={() => void navigator.clipboard?.writeText(piJson)}>Salin JSON (--swarm-safety)</button>
            </div>
          </> : <p className="swarm-append-hint">JSON tersedia setelah geofence diatur.</p>}
        </div>
      </section>
      </div>

      <div id="fixed-wing" className="swarm-config-column" aria-labelledby="swarm-config-fw">
      <header className="swarm-config-column-head">
        <h2 id="swarm-config-fw">Fixed Wing</h2>
        <span>Disimpan di browser ini · dipakai saat Generate grid</span>
        <button type="button" className="operations-button is-secondary" onClick={resetFixedWingConfig}
          disabled={JSON.stringify(fwConfig) === JSON.stringify(DEFAULT_FIXED_WING_CONFIG)}>Reset default</button>
      </header>

      <section className="operations-section swarm-config-section">
        <div className="operations-section-heading"><div><h2>Grid survei</h2>
          <small>Sudut kosong = ikuti sisi terpanjang geofence · airspeed kosong = cruise autopilot</small></div></div>
        <div className="swarm-config-body">
          <div className="swarm-config-fields is-cols-4">
            <NumberField label="Lebar lintasan" unit="m" hint="Jarak antar-lintasan" value={fwConfig.laneSpacingM} min={5} max={2000}
              onChange={(value) => value !== null && updateFixedWingConfig({ laneSpacingM: value })} />
            <NumberField label="Sudut sapuan" unit="°" value={fwConfig.sweepAngleDeg} min={-360} max={360} allowEmpty placeholder="Auto"
              onChange={(value) => updateFixedWingConfig({ sweepAngleDeg: value })} />
            <NumberField label="Margin area" unit="m" hint="Area dikecilkan sejauh ini dari tepi geofence" value={fwConfig.marginM} min={0} max={1000}
              onChange={(value) => value !== null && updateFixedWingConfig({ marginM: value })} />
            <NumberField label="Lead-in" unit="m" hint="Lintasan diperpanjang sejauh ini di tiap ujung" value={fwConfig.leadInM} min={0} max={2000}
              onChange={(value) => value !== null && updateFixedWingConfig({ leadInM: value })} />
            <NumberField label="Altitude UAV 1" unit="m" hint="Altitude relatif UAV pertama" value={fwConfig.altitudeM} min={1} max={1000}
              onChange={(value) => value !== null && updateFixedWingConfig({ altitudeM: value })} />
            <NumberField label="Selisih alt. UAV 2" unit="m" hint="UAV kedua terbang setinggi ini di atas UAV pertama" value={fwConfig.altitudeStepM} min={0} max={300}
              onChange={(value) => value !== null && updateFixedWingConfig({ altitudeStepM: value })} />
            <NumberField label="Airspeed grid" unit="m/s" value={fwConfig.speedMs} min={1} max={100} allowEmpty placeholder="Cruise"
              onChange={(value) => updateFixedWingConfig({ speedMs: value })} />
          </div>
        </div>
      </section>

      <section className="operations-section swarm-config-section">
        <div className="operations-section-heading"><div><h2>Path planning Dubins</h2>
          <small>Belokan antar-lintasan = busur radius minimum + garis lurus, dipecah jadi WP · radius 0 = tanpa Dubins</small></div></div>
        <div className="swarm-config-body">
          <div className="swarm-config-fields is-cols-4">
            <NumberField label="Radius belok min." unit="m" hint="Radius belok minimum pesawat (R)" value={fwConfig.turnRadiusM} min={0} max={2000}
              onChange={(value) => value !== null && updateFixedWingConfig({ turnRadiusM: value })} />
            <NumberField label="Resolusi busur" unit="°/WP" hint="Perubahan heading antar-WP di busur" value={fwConfig.arcStepDeg} min={2} max={90}
              onChange={(value) => value !== null && updateFixedWingConfig({ arcStepDeg: value })} />
            <label className="operations-field swarm-config-span-2"><span className="number-field-label">Urutan lintasan</span>
              <select value={fwConfig.laneOrder} onChange={(event) => updateFixedWingConfig({ laneOrder: event.target.value as FixedWingLaneOrder })}>
                {LANE_ORDERS.map((order) => <option key={order.value} value={order.value}>{order.label}</option>)}
              </select>
            </label>
          </div>
          <div className="swarm-config-fields is-cols-4 swarm-config-calc">
            <NumberField label="Airspeed rencana" unit="m/s" value={fwConfig.plannedAirspeedMs} min={1} max={100}
              onChange={(value) => value !== null && updateFixedWingConfig({ plannedAirspeedMs: value })} />
            <NumberField label="Bank maks." unit="°" hint="Samakan dengan ROLL_LIMIT_DEG autopilot" value={fwConfig.maxBankDeg} min={5} max={70}
              onChange={(value) => value !== null && updateFixedWingConfig({ maxBankDeg: value })} />
            <div className="operations-field" title="R = v² / (g · tan φ)">
              <span className="number-field-label">Radius hasil hitung</span>
              <output className="swarm-config-readout">{suggestedRadius.toFixed(0)} m</output>
            </div>
            <div className="operations-field">
              <span className="number-field-label" aria-hidden="true">&nbsp;</span>
              <button type="button" className="operations-button is-secondary"
                onClick={() => updateFixedWingConfig({ turnRadiusM: Math.ceil(suggestedRadius * 1.2) })}
                title="Hasil hitung + margin 20% untuk angin dan error navigasi">Pakai {Math.ceil(suggestedRadius * 1.2)} m (+20%)</button>
            </div>
          </div>
          {fwConfig.turnRadiusM > 0 && <ul className="swarm-config-notes">
            <li>WP busur berjarak ±{arcSpacing.toFixed(0)} m; set <code>WP_RADIUS</code> ArduPlane di bawah nilai ini.</li>
            {fwConfig.laneSpacingM < 2 * fwConfig.turnRadiusM && <li>Lebar lintasan {fwConfig.laneSpacingM} m &lt; 2R ({2 * fwConfig.turnRadiusM} m):
              {fwConfig.laneOrder === "OPTIMIZED" ? " planner melompati lintasan agar tidak perlu loop." : " belokan ke lintasan sebelah butuh loop; pertimbangkan Optimasi."}</li>}
          </ul>}
        </div>
      </section>

      <section className="operations-section swarm-config-section">
        <div className="operations-section-heading"><div><h2>Awal & akhir misi</h2>
          <small>Matikan takeoff bila pesawat sudah terbang saat swarm dimulai</small></div></div>
        <div className="swarm-config-body">
          <div className="swarm-config-fields is-cols-5">
            <label className="operations-field">
              <span className="number-field-label">Takeoff</span>
              <span className="swarm-config-toggle">
                <input type="checkbox" checked={fwConfig.takeoff} onChange={(event) => updateFixedWingConfig({ takeoff: event.target.checked })} />
                NAV_TAKEOFF
              </span>
            </label>
            <NumberField label="Altitude takeoff" unit="m" value={fwConfig.takeoffAltM} min={1} max={1000} disabled={!fwConfig.takeoff}
              onChange={(value) => value !== null && updateFixedWingConfig({ takeoffAltM: value })} />
            <NumberField label="Pitch takeoff" unit="°" value={fwConfig.takeoffPitchDeg} min={0} max={45} disabled={!fwConfig.takeoff}
              onChange={(value) => value !== null && updateFixedWingConfig({ takeoffPitchDeg: value })} />
            <label className="operations-field"><span className="number-field-label">Aksi setelah grid</span>
              <select value={fwConfig.endAction} onChange={(event) => updateFixedWingConfig({ endAction: event.target.value as FixedWingEndAction })}>
                {END_ACTIONS.map((action) => <option key={action.value} value={action.value}>{action.label}</option>)}
              </select>
            </label>
            <NumberField label="Radius loiter" unit="m" value={fwConfig.loiterRadiusM} min={1} max={2000} disabled={fwConfig.endAction !== "LOITER"}
              onChange={(value) => value !== null && updateFixedWingConfig({ loiterRadiusM: value })} />
          </div>
        </div>
      </section>
      <p className="swarm-append-hint">Perubahan di kolom ini menandai grid di peta sebagai usang; generate ulang lalu upload. <Link href="/">Kembali ke peta</Link></p>
      </div>
    </div>
  </div>;
}
