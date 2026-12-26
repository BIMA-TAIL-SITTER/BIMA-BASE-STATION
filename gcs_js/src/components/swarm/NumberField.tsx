"use client";

import { useState } from "react";

interface NumberFieldProps {
  label: string;
  value: number | null;
  onChange: (value: number | null) => void;
  min?: number;
  max?: number;
  step?: number | "any";
  /** Short unit shown inside the box, right-aligned (m, °, m/s, %). */
  unit?: string;
  /** Longer explanation, shown as the label's tooltip. */
  hint?: string;
  /** Empty input commits null (e.g. "auto"). */
  allowEmpty?: boolean;
  placeholder?: string;
  disabled?: boolean;
}

/** Number input that keeps partial text while typing and only commits in-range values. */
export function NumberField({ label, value, onChange, min, max, step = "any", unit, hint, allowEmpty, placeholder, disabled }: NumberFieldProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const parsed = draft === null ? null : Number(draft);
  const invalid = draft !== null && !(draft === "" && allowEmpty)
    && (draft === "" || !Number.isFinite(parsed) || (min !== undefined && parsed! < min) || (max !== undefined && parsed! > max));
  return <label className="operations-field number-field" title={hint}>
    <span className="number-field-label">{label}</span>
    <span className={`number-field-box ${unit ? "has-unit" : ""}`}>
      <input type="number" inputMode="decimal" step={step} min={min} max={max} placeholder={placeholder} disabled={disabled}
        aria-invalid={invalid || undefined}
        value={draft ?? (value === null ? "" : String(value))}
        onChange={(event) => {
          const text = event.target.value;
          setDraft(text);
          if (text === "" && allowEmpty) onChange(null);
          else if (text !== "") {
            const next = Number(text);
            if (Number.isFinite(next) && (min === undefined || next >= min) && (max === undefined || next <= max)) onChange(next);
          }
        }}
        onBlur={() => setDraft(null)} />
      {unit && <span className="number-field-unit" aria-hidden="true">{unit}</span>}
    </span>
  </label>;
}
