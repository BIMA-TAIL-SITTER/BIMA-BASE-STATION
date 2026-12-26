
"use client";

import { useState, useCallback } from "react";
import type { UAVId } from "@/types/telemetry";
import { useUavControl } from "@/hooks/useUavControl";

/** ArduCopter flight modes */
export const COPTER_FLIGHT_MODES = [
  "STABILIZE",
  "ACRO",
  "ALT_HOLD",
  "AUTO",
  "GUIDED",
  "LOITER",
  "RTL",
  "CIRCLE",
  "LAND",
  "DRIFT",
  "SPORT",
  "FLIP",
  "AUTOTUNE",
  "POSHOLD",
  "BRAKE",
  "THROW",
  "AVOID_ADSB",
  "GUIDED_NOGPS",
  "SMART_RTL",
  "FLOWHOLD",
  "FOLLOW",
  "ZIGZAG",
  "SYSTEMID",
  "AUTOROTATE",
  "AUTO_RTL",
];

/** ArduPlane and QuadPlane flight modes */
export const PLANE_FLIGHT_MODES = [
  "MANUAL",
  "CIRCLE",
  "STABILIZE",
  "TRAINING",
  "ACRO",
  "FLY_BY_WIRE_A",
  "FLY_BY_WIRE_B",
  "CRUISE",
  "AUTOTUNE",
  "AUTO",
  "RTL",
  "LOITER",
  "TAKEOFF",
  "AVOID_ADSB",
  "GUIDED",
  "QSTABILIZE",
  "QHOVER",
  "QLOITER",
  "QLAND",
  "QRTL",
  "QAUTOTUNE",
  "QACRO",
  "THERMAL",
];

/** ArduCopter custom_mode mapping */
const COPTER_MODE_MAP: Record<number, string> = {
  0: "STABILIZE",
  1: "ACRO",
  2: "ALT_HOLD",
  3: "AUTO",
  4: "GUIDED",
  5: "LOITER",
  6: "RTL",
  7: "CIRCLE",
  9: "LAND",
  11: "DRIFT",
  13: "SPORT",
  14: "FLIP",
  15: "AUTOTUNE",
  16: "POSHOLD",
  17: "BRAKE",
  18: "THROW",
  19: "AVOID_ADSB",
  20: "GUIDED_NOGPS",
  21: "SMART_RTL",
  22: "FLOWHOLD",
  23: "FOLLOW",
  24: "ZIGZAG",
  25: "SYSTEMID",
  26: "AUTOROTATE",
  27: "AUTO_RTL",
};

/** ArduPlane custom_mode mapping */
const PLANE_MODE_MAP: Record<number, string> = {
  0: "MANUAL",
  1: "CIRCLE",
  2: "STABILIZE",
  3: "TRAINING",
  4: "ACRO",
  5: "FLY_BY_WIRE_A",
  6: "FLY_BY_WIRE_B",
  7: "CRUISE",
  8: "AUTOTUNE",
  10: "AUTO",
  11: "RTL",
  12: "LOITER",
  13: "TAKEOFF",
  14: "AVOID_ADSB",
  15: "GUIDED",
  17: "QSTABILIZE",
  18: "QHOVER",
  19: "QLOITER",
  20: "QLAND",
  21: "QRTL",
  22: "QAUTOTUNE",
  23: "QACRO",
  24: "THERMAL",
};

interface ModeSelectorProps {
  panelId: UAVId;
  currentMode: string;
  isConnected: boolean;
  availableModes: string[];
}

/**
 * Automatically detects vehicle type from available modes.
 * MANUAL / FBWA / QHOVER indicate ArduPlane.
 */
function detectVehicleType(
  availableModes: string[]
): "copter" | "plane" {
  const planeIndicators = [
    "MANUAL",
    "TRAINING",
    "FLY_BY_WIRE_A",
    "FLY_BY_WIRE_B",
    "FBWA",
    "FBWB",
    "CRUISE",
    "QHOVER",
    "QSTABILIZE",
  ];

  const modes = availableModes.map((mode) =>
    mode.toUpperCase()
  );

  return modes.some((mode) =>
    planeIndicators.includes(mode)
  )
    ? "plane"
    : "copter";
}

/** Convert MODE_x into the correct vehicle mode name. */
function normalizeMode(
  mode: string,
  vehicleType: "copter" | "plane"
): string {
  const match = mode.trim().toUpperCase().match(/^MODE_(\d+)$/);

  if (!match) return mode;

  const customMode = Number(match[1]);

  const modeMap =
    vehicleType === "plane"
      ? PLANE_MODE_MAP
      : COPTER_MODE_MAP;

  return modeMap[customMode] ?? mode;
}

export function ModeSelector({
  panelId,
  currentMode,
  isConnected,
  availableModes,
}: ModeSelectorProps) {
  const [selectedMode, setSelectedMode] = useState("");
  const [isOpen, setIsOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);

  const [feedback, setFeedback] = useState<{
    text: string;
    type: "success" | "error";
  } | null>(null);

  const control = useUavControl(panelId);

  // Detect Copter or Plane automatically.
  const vehicleType = detectVehicleType(availableModes);

  // Normalize current telemetry mode.
  const displayMode = normalizeMode(
    currentMode,
    vehicleType
  );

  // Normalize dropdown modes too.
  const normalizedModes = availableModes.map((mode) =>
    normalizeMode(mode, vehicleType)
  );

  const handleSetMode = useCallback(async () => {
    if (!selectedMode || selectedMode === displayMode) {
      return;
    }

    setIsLoading(true);
    setFeedback(null);

    try {
      await control.setMode({
        mode: selectedMode,
      });

      setFeedback({
        text: `Mode command sent → ${selectedMode}`,
        type: "success",
      });

      setSelectedMode("");
      setIsOpen(false);
    } catch (err) {
      setFeedback({
        text:
          err instanceof Error
            ? err.message
            : "Set mode failed",
        type: "error",
      });
    } finally {
      setIsLoading(false);

      setTimeout(() => {
        setFeedback(null);
      }, 3000);
    }
  }, [selectedMode, displayMode, control]);

  if (!isConnected) {
    return (
      <div className="copter-metric is-accent">
        <span className="copter-metric-label">
          MODE
        </span>

        <span className="copter-metric-value">
          --
        </span>
      </div>
    );
  }

  return (
    <div
      className="mode-selector-cell"
      onClick={() => setIsOpen((prev) => !prev)}
    >
      <div className="mode-selector-current">
        <span className="copter-metric-label">
          MODE
        </span>

        <span className="copter-metric-value mode-current-value">
          {displayMode || "--"}

          <svg
            className={`mode-chevron ${
              isOpen ? "is-open" : ""
            }`}
            width="8"
            height="8"
            viewBox="0 0 10 10"
          >
            <path
              d="M2 4 L5 7 L8 4"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      </div>

      {isOpen && (
        <div className="mode-dropdown">
          <div className="mode-dropdown-list">
            {normalizedModes.map((mode, index) => {
              const isCurrent = mode === displayMode;

              return (
                <button
                  key={`${availableModes[index]}-${index}`}
                  className={`mode-dropdown-item ${
                    isCurrent ? "is-current" : ""
                  } ${
                    mode === selectedMode
                      ? "is-selected"
                      : ""
                  }`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedMode(mode);
                  }}
                >
                  {mode}

                  {isCurrent && (
                    <span className="mode-current-badge">
                      AKTIF
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {selectedMode &&
            selectedMode !== displayMode && (
              <button
                className="mode-set-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  handleSetMode();
                }}
                disabled={isLoading}
              >
                {isLoading
                  ? "SETTING..."
                  : `SET MODE → ${selectedMode}`}
              </button>
            )}
        </div>
      )}

      {feedback && (
        <div
          className={`mode-feedback mode-feedback-${feedback.type}`}
        >
          {feedback.text}
        </div>
      )}
    </div>
  );
}