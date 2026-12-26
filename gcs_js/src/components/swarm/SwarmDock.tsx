"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { SwarmStatusOverlay } from "@/components/telemetry/SwarmStatusOverlay";
import { FixedWingSwarmPanel } from "./FixedWingSwarmPanel";
import { useFixedWingSwarm } from "./FixedWingSwarmContext";
import { useSwarmMission } from "./SwarmMissionContext";
import { SwarmMissionPanel } from "./SwarmMissionPanel";
import { PipelineCli } from "./PipelineCli";
import type { MavlinkStatus, TelemetryData, UAVRecord } from "@/types/telemetry";

type DockTab = "COPTER" | "FIXED_WING" | "CLI";

const COPTER_RUNNING = ["ACTIVE", "PREPARING", "RESUMING", "ENDING", "HELD", "APPENDING"];

interface SwarmDockProps {
  telemetry: UAVRecord<TelemetryData | null>;
  mavlinkStatuses: UAVRecord<MavlinkStatus>;
}

/** SWARM button at the bottom centre of the map; opens copter and fixed-wing swarm control above it. */
export function SwarmDock({ telemetry, mavlinkStatuses }: SwarmDockProps) {
  const mission = useSwarmMission();
  const fw = useFixedWingSwarm();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<DockTab>("COPTER");

  const { drawing, setDrawing } = fw;
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      // Escape first ends area drawing, then closes the panel. Open dialogs handle their own Escape.
      if (event.key !== "Escape" || document.querySelector("dialog[open]")) return;
      if (drawing) setDrawing(false);
      else setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, drawing, setDrawing]);

  const copterRunning = mission.connected && COPTER_RUNNING.includes(mission.state?.phase ?? "");
  const fwRunning = fw.grid?.routes.some((route) =>
    mavlinkStatuses[route.slot] !== "DISCONNECTED" && telemetry[route.slot]?.flight_mode === "AUTO") ?? false;
  const compact = open && tab === "FIXED_WING" && fw.drawing;

  return <div className="swarm-dock">
    {open && <section id="swarm-dock-panel" className={`swarm-dock-panel ${compact ? "is-compact" : ""}`} aria-label="Kontrol swarm">
      <header className="swarm-dock-header">
        <div className="swarm-dock-tabs" role="tablist" aria-label="Jenis swarm">
          <button type="button" role="tab" aria-selected={tab === "FIXED_WING"} className={tab === "FIXED_WING" ? "is-active" : ""}
            onClick={() => setTab("FIXED_WING")} title={fwRunning ? "Grid FW berjalan (AUTO)" : undefined}>
            FW{fwRunning && <span className="swarm-dock-tab-dot" aria-label="AUTO" />}
          </button>
          <button type="button" role="tab" aria-selected={tab === "COPTER"} className={tab === "COPTER" ? "is-active" : ""}
            onClick={() => setTab("COPTER")} title={copterRunning ? "Misi copter aktif" : undefined}>
            Copter{copterRunning && <span className="swarm-dock-tab-dot" aria-label="aktif" />}
          </button>
          <button type="button" role="tab" aria-selected={tab === "CLI"} className={tab === "CLI" ? "is-active" : ""}
            onClick={() => setTab("CLI")} title="Log FW → copter">
            CLI
          </button>
        </div>
        <Link className="swarm-dock-config" href="/swarm-config">Swarm Config</Link>
        <button type="button" className="swarm-dock-close" aria-label="Tutup panel swarm" onClick={() => setOpen(false)}>×</button>
      </header>
      <div className="swarm-dock-body" role="tabpanel">
        {tab === "CLI" ? <PipelineCli />
          : tab === "COPTER"
          ? <SwarmStatusOverlay collapsible={false} telemetry3={telemetry[3]} telemetry4={telemetry[4]}
              mavlinkStatus3={mavlinkStatuses[3]} mavlinkStatus4={mavlinkStatuses[4]}>
              <SwarmMissionPanel />
            </SwarmStatusOverlay>
          : <FixedWingSwarmPanel telemetry={telemetry} mavlinkStatuses={mavlinkStatuses} />}
      </div>
    </section>}
    <button type="button" className={`swarm-dock-toggle ${open ? "is-open" : ""}`}
      aria-expanded={open} aria-controls="swarm-dock-panel" onClick={() => setOpen(!open)}
      title={open ? "Tutup kontrol swarm" : "Buka kontrol swarm"}>
      SWARM
    </button>
  </div>;
}
