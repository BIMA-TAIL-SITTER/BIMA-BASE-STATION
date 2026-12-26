"use client";

import { memo, useState, type CSSProperties } from "react";
import { UAV_AGENT_BY_ID } from "@/config/agents";
import type { MavlinkStatus, TelemetryData, UAVId } from "@/types/telemetry";
import { MavlinkHeader } from "./MavlinkHeader";

import { ModeSelector, COPTER_FLIGHT_MODES } from "./ModeSelector";

const MENU_HEIGHT = 90;
const MENU_WIDTH = 140;

interface CopterTelemetryPanelProps {
  panelId: UAVId;
  telemetry: TelemetryData | null;
  mavlinkStatus: MavlinkStatus;
}

import { formatNumber, formatMetricValue } from "@/utils/telemetryFormatters";

export function CopterCompass({
  heading,
  roll,
  pitch,
  color,
  icon = "/copter.svg",
  className = "",
}: {
  heading: number | undefined;
  roll?: number;
  pitch?: number;
  color: string;
  icon?: string;
  className?: string;
}) {
  const normalizedHeading = heading ?? 0;
  const hasAttitude = roll !== undefined || pitch !== undefined;
  const pitchOffset = Math.max(-40, Math.min(40, pitch ?? 0)) * 1.2;
  const iconStyle = {
    "--copter-color": color,
    WebkitMaskImage: `url('${icon}')`,
    maskImage: `url('${icon}')`,
  } as CSSProperties;

  return (
    <div
      className={`copter-compass ${className}`}
      aria-label={
        heading === undefined
          ? "Heading unavailable"
          : `Roll ${Math.round(roll ?? 0)}, pitch ${Math.round(pitch ?? 0)}, heading ${Math.round(normalizedHeading)} degrees`
      }
    >
      {hasAttitude && (
        // Artificial horizon behind the heading dial: banks with roll, shifts with pitch.
        <div className="copter-compass-horizon" aria-hidden="true">
          <div style={{ transform: `rotate(${-(roll ?? 0)}deg) translateY(${pitchOffset}px)` }} />
        </div>
      )}
      <div
        className="copter-compass-dial"
        style={{ transform: `rotate(${-normalizedHeading}deg)` }}
        aria-hidden="true"
      >
        <span className="copter-cardinal copter-cardinal-n">N</span>
        <span className="copter-cardinal copter-cardinal-e">E</span>
        <span className="copter-cardinal copter-cardinal-s">S</span>
        <span className="copter-cardinal copter-cardinal-w">W</span>
        {Array.from({ length: 12 }, (_, index) => (
          <span
            className="copter-compass-tick"
            key={index}
            style={{ transform: `rotate(${index * 30}deg)` }}
          />
        ))}
      </div>
      <span className="copter-compass-icon" style={iconStyle} aria-hidden="true" />
      <span className="copter-heading-value">
        {heading === undefined
          ? "---\u00b0"
          : `${String(Math.round(normalizedHeading)).padStart(3, "0")}\u00b0`}
      </span>
    </div>
  );
}

export function MetricCell({
  label,
  value,
  accent,
  state,
}: {
  label: string;
  value: string;
  accent?: boolean;
  state?: "armed" | "disarmed";
}) {
  return (
    <div className={`copter-metric ${accent ? "is-accent" : ""} ${state ? `is-${state}` : ""}`}>
      <span className="copter-metric-label">{label}</span>
      <span className="copter-metric-value">{value}</span>
    </div>
  );
}


import { useGCSStore } from "@/hooks/useGCSStore";
import type { MetricConfig } from "@/types/telemetry";
import { AVAILABLE_METRICS } from "@/config/metrics";

function CopterTelemetryPanelInner({
  panelId,
  telemetry,
  mavlinkStatus,
}: CopterTelemetryPanelProps) {
  const agent = UAV_AGENT_BY_ID[panelId];
  const heading = telemetry?.heading_deg ?? telemetry?.yaw_deg;
  const { uavMetrics, setUAVMetrics } = useGCSStore();
  const panelStyle = {
    "--agent-accent": agent.color,
    "--agent-accent-rgb": agent.colorRgb,
  } as CSSProperties;

  const isConnected =
    mavlinkStatus === "ARMED" || mavlinkStatus === "DISARMED";

  const battery = telemetry
    ? `${formatNumber(telemetry.battery_voltage, 1, "V")} / ${
        Number.isFinite(telemetry.battery_remaining_pct)
          ? `${telemetry.battery_remaining_pct}%`
          : "--%"
      }`
    : "--.-V / --%";
  const waypoint = telemetry
    ? `${telemetry.current_waypoint ?? "--"}/${telemetry.total_waypoints ?? "--"}`
    : "--/--";

  // Context Menu State
  const [contextMenu, setContextMenu] = useState<{ visible: boolean; x: number; y: number; index: number; flipUp: boolean; flipLeft: boolean } | null>(null);
  
  // Modal State
  const [showMetricModal, setShowMetricModal] = useState(false);
  const [editingIndex, setEditingIndex] = useState<number | null>(null); // null means adding new
  const [searchQuery, setSearchQuery] = useState("");

  const metrics = uavMetrics[panelId] || [];

  const handleContextMenu = (e: React.MouseEvent, index: number) => {
    e.preventDefault();
    const gridRect = e.currentTarget.closest(".copter-metrics-grid")?.getBoundingClientRect();
    if (!gridRect) return;
    const clip = e.currentTarget.closest(".copter-telemetry-panel, .baris-pesawat-monitoring")?.getBoundingClientRect();
    
    // Position relative to grid container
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
      // Preserve accent status if editing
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
      className="telem-panel copter-telemetry-panel"
      id={`telem-panel-${panelId}`}
      style={panelStyle}
      aria-labelledby={`copter-panel-title-${panelId}`}
      onClick={closeContextMenu} // Close context menu on any click inside panel
    >
      <MavlinkHeader panelId={panelId} mavlinkStatus={mavlinkStatus} />

      <div className="copter-primary-data">
        <CopterCompass
          heading={heading}
          roll={telemetry?.roll_deg ?? 0}
          pitch={telemetry?.pitch_deg ?? 0}
          color={agent.color}
        />
        <div className="copter-primary-grid">
          <ModeSelector
            panelId={panelId}
            currentMode={telemetry?.flight_mode || "--"}
            isConnected={isConnected}
            availableModes={COPTER_FLIGHT_MODES}
          />
          <MetricCell label="BATTERY" value={battery} />
          <MetricCell label="WP" value={waypoint} accent />
        </div>
      </div>

      <div className="copter-metrics-grid" style={{ position: "relative" }}>
        {metrics.map((metric, index) => {
          const rawValue = telemetry?.[metric.telemetryKey];
          const displayValue = formatMetricValue(rawValue, metric.format, metric.decimals, metric.suffix);
          return (
            <div key={metric.id} onContextMenu={(e) => handleContextMenu(e, index)}>
              <MetricCell 
                label={metric.label} 
                value={displayValue} 
                accent={metric.accent} 
              />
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

export const CopterTelemetryPanel = memo(CopterTelemetryPanelInner);
