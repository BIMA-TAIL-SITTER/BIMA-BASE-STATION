"use client";

import { memo, useId, type ReactNode } from "react";
import type { MavlinkStatus, TelemetryData } from "@/types/telemetry";

interface AttitudeGaugeProps {
  telemetry: TelemetryData | null;
  mavlinkStatus: MavlinkStatus;
}

// Mission Planner style HUD in one 100×100 SVG so it fills and scales with its
// square box: heading tape on top, pitch ladder, airspeed tape on the
// left, altitude (AGL) tape on the right, status text in the corners.
const PITCH_SCALE = 1.4; // units per degree
const HEADING_SCALE = 0.9; // units per degree
const SPEED_SCALE = 2.5; // units per m/s
const ALT_SCALE = 1; // units per metre
const TAPE_TOP = -24;
const TAPE_BOTTOM = 24;
const PITCH_LADDER = Array.from({ length: 17 }, (_, i) => (i - 8) * 5).filter((d) => d !== 0);
const CARDINALS: Record<number, string> = {
  0: "N", 45: "NE", 90: "E", 135: "SE", 180: "S", 225: "SW", 270: "W", 315: "NW",
};
const RED = "#E5322D";
const TEXT_STYLE = {
  fill: "#fff",
  stroke: "rgba(0,0,0,0.55)",
  strokeWidth: 0.5,
  paintOrder: "stroke",
  fontFamily: "var(--font-data)",
} as const;

// useId output contains characters that are unsafe inside url(#...).
const svgId = (id: string) => `hud-${id.replace(/[^a-zA-Z0-9_-]/g, "")}`;

function fmt(value: number | undefined, decimals = 1) {
  return Number.isFinite(value) ? (value as number).toFixed(decimals) : "--";
}

function Label({ children, ...props }: { children: ReactNode } & React.SVGProps<SVGTextElement>) {
  return <text {...TEXT_STYLE} {...props}>{children}</text>;
}

/** Vertical tape with ticks every `step`, labelled every `labelEvery`, centred on `value`. */
function Tape({
  x, width, value, scale, step, labelEvery, side, clipId,
}: {
  x: number; width: number; value: number; scale: number; step: number;
  labelEvery: number; side: "left" | "right"; clipId: string;
}) {
  const span = (TAPE_BOTTOM - TAPE_TOP) / scale / 2;
  const first = Math.ceil((value - span) / step) * step;
  const ticks: number[] = [];
  for (let v = first; v <= value + span; v += step) ticks.push(Math.round(v * 100) / 100);
  const edge = side === "left" ? x + width : x;
  const dir = side === "left" ? -1 : 1;

  return (
    <g>
      <rect x={x} y={TAPE_TOP} width={width} height={TAPE_BOTTOM - TAPE_TOP} fill="rgba(255,255,255,0.28)" />
      <line x1={edge} x2={edge} y1={TAPE_TOP} y2={TAPE_BOTTOM} stroke="#fff" strokeWidth="0.5" />
      <g clipPath={`url(#${clipId})`}>
        {ticks.map((v) => {
          const y = (value - v) * scale;
          const labelled = Math.abs(v % labelEvery) < 1e-6;
          return (
            <g key={v}>
              <line
                x1={edge}
                x2={edge + dir * (labelled ? 2.5 : 1.5)}
                y1={y}
                y2={y}
                stroke="#fff"
                strokeWidth="0.4"
              />
              {labelled && (
                <Label
                  x={side === "left" ? x + 1.5 : x + width - 1.5}
                  y={y + 1.2}
                  fontSize="4.4"
                  textAnchor={side === "left" ? "start" : "end"}
                >
                  {v}
                </Label>
              )}
            </g>
          );
        })}
      </g>
      {/* Current value pointer. */}
      <path
        d={
          side === "left"
            ? `M ${x} -3 H ${edge - 1} L ${edge + 1.5} 0 L ${edge - 1} 3 H ${x} Z`
            : `M ${x + width} -3 H ${edge + 1} L ${edge - 1.5} 0 L ${edge + 1} 3 H ${x + width} Z`
        }
        fill="#111"
        stroke="#fff"
        strokeWidth="0.3"
      />
    </g>
  );
}

function AttitudeGaugeInner({ telemetry: t, mavlinkStatus }: AttitudeGaugeProps) {
  const clipId = svgId(useId());
  const speedClipId = svgId(useId());
  const altClipId = svgId(useId());
  const headingClipId = svgId(useId());
  const skyId = svgId(useId());
  const groundId = svgId(useId());
  const vignetteId = svgId(useId());

  const roll = t?.roll_deg ?? 0;
  const pitch = Math.max(-45, Math.min(45, t?.pitch_deg ?? 0));
  const heading = (((t?.heading_deg ?? t?.yaw_deg ?? 0) % 360) + 360) % 360;
  const airspeed = t?.air_speed_ms ?? 0;
  const altitude = t?.relative_alt_m ?? 0;
  const armed = mavlinkStatus === "ARMED";
  const connected = mavlinkStatus !== "DISCONNECTED";
  const gpsFix = t?.gps_fix;
  const gpsText = gpsFix === undefined ? "GPS: --" : gpsFix >= 3 ? `GPS: 3D Fix (${t?.satellites_visible ?? 0})` : gpsFix === 2 ? "GPS: 2D Fix" : "GPS: No Fix";
  const battPct = Number.isFinite(t?.battery_remaining_pct) ? `${t?.battery_remaining_pct}%` : "--%";

  // Heading tape ticks every 5°, labelled every 15°.
  const headingSpan = 50 / HEADING_SCALE;
  const headingTicks: number[] = [];
  for (let d = Math.ceil((heading - headingSpan) / 5) * 5; d <= heading + headingSpan; d += 5) headingTicks.push(d);

  return (
    <div
      className="attitude-gauge"
      aria-label={
        t
          ? `Roll ${Math.round(roll)}, pitch ${Math.round(pitch)}, heading ${Math.round(heading)} degrees`
          : "Attitude unavailable"
      }
    >
      <svg viewBox="-50 -50 100 100" aria-hidden="true">
        <defs>
          <clipPath id={clipId}><rect x="-50" y="-50" width="100" height="100" /></clipPath>
          <clipPath id={speedClipId}><rect x="-50" y={TAPE_TOP} width="12" height={TAPE_BOTTOM - TAPE_TOP} /></clipPath>
          <clipPath id={altClipId}><rect x="38" y={TAPE_TOP} width="12" height={TAPE_BOTTOM - TAPE_TOP} /></clipPath>
          <clipPath id={headingClipId}><rect x="-50" y="-50" width="100" height="8" /></clipPath>
          <linearGradient id={skyId} gradientUnits="userSpaceOnUse" x1="0" y1="-70" x2="0" y2="0">
            <stop offset="0" stopColor="#1A66F0" />
            <stop offset="1" stopColor="#3FAEFF" />
          </linearGradient>
          <linearGradient id={groundId} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="70">
            <stop offset="0" stopColor="#C8771F" />
            <stop offset="1" stopColor="#8A4A12" />
          </linearGradient>
          <radialGradient id={vignetteId} cx="0" cy="0" r="72" gradientUnits="userSpaceOnUse">
            <stop offset="0.55" stopColor="#000" stopOpacity="0" />
            <stop offset="1" stopColor="#000" stopOpacity="0.1" />
          </radialGradient>
        </defs>

        <g clipPath={`url(#${clipId})`}>
          {/* Horizon and pitch ladder. */}
          <g transform={`rotate(${-roll}) translate(0 ${pitch * PITCH_SCALE})`}>
            <rect x="-150" y="-150" width="300" height="150" fill={`url(#${skyId})`} />
            <rect x="-150" y="0" width="300" height="150" fill={`url(#${groundId})`} />
            <line x1="-150" x2="150" y1="0" y2="0" stroke="#fff" strokeWidth="0.6" />
            {PITCH_LADDER.map((deg) => {
              const y = -deg * PITCH_SCALE;
              const major = deg % 10 === 0;
              const half = major ? 10 : 6;
              return (
                <g key={deg}>
                  <line x1={-half} x2={half} y1={y} y2={y} stroke="#fff" strokeWidth="0.5" />
                  {major && (
                    <Label x={-half - 1.5} y={y + 1.2} fontSize="4.4" textAnchor="end">{deg}</Label>
                  )}
                </g>
              );
            })}
          </g>
          <rect x="-50" y="-50" width="100" height="100" fill={`url(#${vignetteId})`} />

          {/* Fixed aircraft: red chevron and wing bars. */}
          <path d="M -9 4 L 0 -1 L 9 4" fill="none" stroke={RED} strokeWidth="1" strokeLinejoin="round" />
          <line x1="-34" x2="-24" y1="0" y2="0" stroke={RED} strokeWidth="1" />
          <line x1="24" x2="34" y1="0" y2="0" stroke={RED} strokeWidth="1" />

          {/* Heading tape. */}
          <rect x="-50" y="-50" width="100" height="8" fill="rgba(255,255,255,0.35)" />
          <g clipPath={`url(#${headingClipId})`}>
            {headingTicks.map((d) => {
              const x = (d - heading) * HEADING_SCALE;
              const norm = ((d % 360) + 360) % 360;
              const labelled = norm % 15 === 0;
              return (
                <g key={d}>
                  <line x1={x} x2={x} y1="-42" y2={labelled ? -44.5 : -43.5} stroke="#fff" strokeWidth="0.4" />
                  {labelled && (
                    <Label x={x} y="-45.3" fontSize="4.4" textAnchor="middle">
                      {CARDINALS[norm] ?? norm}
                    </Label>
                  )}
                </g>
              );
            })}
          </g>
          <line x1="-50" x2="50" y1="-42" y2="-42" stroke="#fff" strokeWidth="0.4" />
          <rect x="-6" y="-49.5" width="12" height="6" fill="#fff" />
          <text x="0" y="-45" fontSize="4.4" textAnchor="middle" fill="#111" fontFamily="var(--font-data)">
            {t ? String(Math.round(heading) % 360).padStart(3, "0") : "---"}
          </text>

          {/* Airspeed (left) and AGL altitude (right) tapes. */}
          <Tape x={-50} width={12} value={airspeed} scale={SPEED_SCALE} step={1} labelEvery={5} side="left" clipId={speedClipId} />
          <Label x="-48.5" y="1.2" fontSize="4.4">{t ? fmt(t.air_speed_ms) : "--"}</Label>
          <Tape x={38} width={12} value={altitude} scale={ALT_SCALE} step={1} labelEvery={5} side="right" clipId={altClipId} />
          <Label x="48.5" y="1.2" fontSize="4.4" textAnchor="end">{t ? fmt(t.relative_alt_m) : "--"}</Label>

          {/* Arm state, only while a link is up. */}
          {connected && <text
            x="0"
            y="-12"
            fontSize="6"
            fontWeight="700"
            textAnchor="middle"
            fill={armed ? "#22C55E" : RED}
            stroke="rgba(0,0,0,0.5)"
            strokeWidth="0.5"
            paintOrder="stroke"
          >
            {armed ? "ARMED" : "DISARMED"}
          </text>}

          {/* Corner status text. */}
          <Label x="-48.5" y="30" fontSize="4.6">AS {fmt(t?.air_speed_ms)}</Label>
          <Label x="-48.5" y="36" fontSize="4.6">GS {fmt(t?.ground_speed_ms)}</Label>
          <Label x="-48.5" y="42" fontSize="4.6">Bat {fmt(t?.battery_voltage, 2)}v {battPct}</Label>
          <Label x="48.5" y="30" fontSize="4.6" textAnchor="end">{t?.flight_mode ?? "--"}</Label>
          <Label x="48.5" y="36" fontSize="4.6" textAnchor="end">
            {fmt(t?.distance_to_wp_m, 0)}&gt;{t?.current_waypoint ?? "--"}
          </Label>
          <Label x="48.5" y="47" fontSize="4.6" textAnchor="end">{gpsText}</Label>
        </g>
      </svg>
    </div>
  );
}

export const AttitudeGauge = memo(AttitudeGaugeInner);
