"use client";
import { memo, useState, type CSSProperties } from "react";
import type { TelemetryData, MavlinkStatus, MetricConfig } from "@/types/telemetry";
import { useGCSStore } from "@/hooks/useGCSStore";
import { UAV_AGENT_BY_ID } from "@/config/agents";
import { AVAILABLE_METRICS } from "@/config/metrics";
import { formatMetricValue, formatNumber } from "@/utils/telemetryFormatters";
import { MavlinkHeader } from "./MavlinkHeader";
import { ModeSelector, PLANE_FLIGHT_MODES } from "./ModeSelector";
import { MetricCell } from "./CopterTelemetryPanel";
import { AttitudeGauge } from "./AttitudeGauge";

const MENU_HEIGHT = 90;
const MENU_WIDTH = 140;

interface TelemetryStatsProps {
  telemetry: TelemetryData | null;
  mavlinkStatus: MavlinkStatus;
  panelId: 1 | 2;
}

/**
 * Fixed-wing data panel. Same card as the copter panel, but the primary block
 * carries what a plane is flown by (airspeed, altitude, climb) and the compass
 * shows the plane icon.
 */
function TelemetryStatsInner({ telemetry, mavlinkStatus, panelId }: TelemetryStatsProps) {
  const t = telemetry;
  const agent = UAV_AGENT_BY_ID[panelId];
  const { uavMetrics, setUAVMetrics } = useGCSStore();
  const metrics = uavMetrics[panelId] || [];
  const panelStyle = {
    "--agent-accent": agent.color,
    "--agent-accent-rgb": agent.colorRgb,
  } as CSSProperties;

  const battery = t
    ? `${formatNumber(t.battery_voltage, 1, "V")} / ${
        Number.isFinite(t.battery_remaining_pct)
          ? `${t.battery_remaining_pct}%`
          : "--%"
      }`
    : "--.-V / --%";
  const waypoint = t
    ? `${t.current_waypoint ?? "--"}/${t.total_waypoints ?? "--"}`
    : "--/--";
  const airspeed = formatMetricValue(t?.air_speed_ms, "number", 1, " m/s");
  const altitude = formatMetricValue(t?.relative_alt_m, "number", 1, " m");
  const climb = formatMetricValue(t?.climb_rate_ms, "number", 1, " m/s");

  const [contextMenu, setContextMenu] = useState<{ visible: boolean; x: number; y: number; index: number; flipUp: boolean; flipLeft: boolean } | null>(null);
  const [showMetricModal, setShowMetricModal] = useState(false);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState("");

  const handleContextMenu = (e: React.MouseEvent, index: number) => {
    e.preventDefault();
    const gridRect = e.currentTarget.closest(".copter-metrics-grid")?.getBoundingClientRect();
    if (!gridRect) return;
    const clip = e.currentTarget.closest(".copter-telemetry-panel, .baris-pesawat-monitoring")?.getBoundingClientRect();

    setContextMenu({
      visible: true,
      x: e.clientX - gridRect.left,
      y: e.clientY - gridRect.top,
      // Open upward/leftward when the click is too close to the clipping panel edge.
      flipUp: e.clientY > (clip?.bottom ?? window.innerHeight) - MENU_HEIGHT,
      flipLeft: e.clientX > (clip?.right ?? window.innerWidth) - MENU_WIDTH,
      index,
    });
  };

  const closeContextMenu = () => setContextMenu(null);

  const handleDeleteMetric = () => {
    if (contextMenu) {
      const newMetrics = [...metrics];
      newMetrics.splice(contextMenu.index, 1);
      setUAVMetrics(panelId, newMetrics);
    }
    closeContextMenu();
  };

  const handleEditMetric = () => {
    if (contextMenu) {
      setEditingIndex(contextMenu.index);
      setSearchQuery("");
      setShowMetricModal(true);
    }
    closeContextMenu();
  };

  const handleAddMetric = () => {
    setEditingIndex(null);
    setSearchQuery("");
    setShowMetricModal(true);
  };

  const handleSelectMetric = (template: Omit<MetricConfig, "id">) => {
    const newMetrics = [...metrics];
    const newMetric: MetricConfig = { ...template, id: Math.random().toString(36).substring(7) };

    if (editingIndex !== null) {
      newMetric.accent = newMetrics[editingIndex].accent;
      newMetrics[editingIndex] = newMetric;
    } else {
      newMetrics.push(newMetric);
    }

    setUAVMetrics(panelId, newMetrics);
    setShowMetricModal(false);
  };

  return (
    <section
      className="telem-panel copter-telemetry-panel fixed-wing-panel"
      id={`telem-panel-${panelId}`}
      style={panelStyle}
      onClick={closeContextMenu}
    >
      <MavlinkHeader panelId={panelId} mavlinkStatus={mavlinkStatus} />

      <div className="copter-primary-data">
        <AttitudeGauge telemetry={t} mavlinkStatus={mavlinkStatus} />
        <div className="copter-primary-grid">
          <ModeSelector
            panelId={panelId}
            currentMode={t?.flight_mode || "--"}
            isConnected={mavlinkStatus === "ARMED" || mavlinkStatus === "DISARMED"}
            availableModes={PLANE_FLIGHT_MODES}
          />
          <MetricCell label="BATTERY" value={battery} />
          <MetricCell label="ASPD" value={airspeed} accent />
          <MetricCell label="WP" value={waypoint} accent />
          <MetricCell label="ALT AGL" value={altitude} />
          <MetricCell label="VSPD" value={climb} />
        </div>
      </div>

      <div className="copter-metrics-grid" style={{ position: "relative" }}>
        {metrics.map((metric, index) => {
          const rawValue = telemetry?.[metric.telemetryKey];
          const displayValue = formatMetricValue(rawValue, metric.format, metric.decimals, metric.suffix);
          return (
            <div key={metric.id} onContextMenu={(e) => handleContextMenu(e, index)}>
              <MetricCell label={metric.label} value={displayValue} accent={metric.accent} />
            </div>
          );
        })}

        <button className="copter-metric-add-btn" onClick={handleAddMetric}>
          + TAMBAH DATA
        </button>

        {contextMenu?.visible && (
          <div
            className="metric-context-menu"
            style={{
              top: contextMenu.y,
              left: contextMenu.x,
              transform: `translate(${contextMenu.flipLeft ? "-100%" : "0"}, ${contextMenu.flipUp ? "-100%" : "0"})`,
            }}
          >
            <button onClick={handleEditMetric}>Ubah Data</button>
            <button onClick={handleDeleteMetric} className="delete-opt">Hapus Data</button>
          </div>
        )}
      </div>

      {showMetricModal && (
        <div className="metric-modal-overlay" onClick={() => setShowMetricModal(false)}>
          <div className="metric-modal" onClick={(e) => e.stopPropagation()}>
            <div className="metric-modal-header">
              <h3>{editingIndex !== null ? "Ubah Data Metrik" : "Tambah Data Metrik"}</h3>
              <button className="metric-modal-close" onClick={() => setShowMetricModal(false)}>✕</button>
            </div>

            <div style={{ padding: "0 12px 12px", borderBottom: "1px solid rgba(255, 255, 255, 0.1)" }}>
              <input
                type="text"
                placeholder="Cari metrik (e.g. ALT, BATT, YAW)..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                style={{
                  width: "100%",
                  padding: "8px 12px",
                  borderRadius: "6px",
                  border: "1px solid rgba(255, 255, 255, 0.2)",
                  background: "rgba(0,0,0,0.5)",
                  color: "white",
                  outline: "none"
                }}
                autoFocus
              />
            </div>

            <div className="metric-modal-list">
              {AVAILABLE_METRICS
                .filter(m => m.label.toLowerCase().includes(searchQuery.toLowerCase()) || m.telemetryKey.toLowerCase().includes(searchQuery.toLowerCase()))
                .map((template) => (
                <button
                  key={template.telemetryKey}
                  className="metric-modal-item"
                  onClick={() => handleSelectMetric(template)}
                >
                  <span className="metric-label">{template.label}</span>
                  <span className="metric-key">{template.telemetryKey}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

export const TelemetryStats = memo(TelemetryStatsInner);
