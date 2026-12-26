"use client";

import { COPTER_IDS, UAV_AGENT_BY_ID } from "@/config/agents";
import { useReplay } from "@/hooks/useReplay";

function formatClock(date: Date | null): string {
  if (!date) return "--:--:--";
  return date.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/** Prev / play-pause / next / speed / exit, shown in the top bar while replaying. */
export function ReplayHeaderControls() {
  const replay = useReplay();
  if (!replay.active) return null;

  const atStart = replay.index <= 0;
  const atEnd = replay.index >= replay.frames.length - 1;

  return (
    <div className="replay-controls" role="group" aria-label="Kontrol replay log">
      <span className="replay-controls__badge">REPLAY</span>
      <button type="button" className="replay-controls__btn" onClick={replay.prev} disabled={atStart}
        title="Sampel sebelumnya" aria-label="Sampel sebelumnya">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <rect x="2" y="3" width="2" height="10" rx="0.5" />
          <path d="M13 3.5v9a.5.5 0 0 1-.78.42L5.5 8.4a.5.5 0 0 1 0-.8l6.72-4.52a.5.5 0 0 1 .78.42Z" />
        </svg>
      </button>
      <button type="button" className="replay-controls__btn replay-controls__btn--primary" onClick={replay.togglePlay}
        title={replay.playing ? "Pause" : "Play"} aria-label={replay.playing ? "Pause" : "Play"}>
        {replay.playing ? (
          <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            <rect x="3" y="2.5" width="3.5" height="11" rx="1" />
            <rect x="9.5" y="2.5" width="3.5" height="11" rx="1" />
          </svg>
        ) : (
          <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            <path d="M4 2.8v10.4a.6.6 0 0 0 .92.5l8.1-5.2a.6.6 0 0 0 0-1L4.92 2.3A.6.6 0 0 0 4 2.8Z" />
          </svg>
        )}
      </button>
      <button type="button" className="replay-controls__btn" onClick={replay.next} disabled={atEnd}
        title="Sampel berikutnya" aria-label="Sampel berikutnya">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <rect x="12" y="3" width="2" height="10" rx="0.5" />
          <path d="M3 3.5v9a.5.5 0 0 0 .78.42l6.72-4.52a.5.5 0 0 0 0-.8L3.78 3.08A.5.5 0 0 0 3 3.5Z" />
        </svg>
      </button>
      <button type="button" className="replay-controls__btn replay-controls__speed" onClick={replay.cycleSpeed}
        title="Ubah kecepatan replay">
        {replay.speed}×
      </button>
      <button type="button" className="replay-controls__btn replay-controls__exit" onClick={replay.stop}
        title="Keluar dari replay, kembali ke data live">
        Exit
      </button>
    </div>
  );
}

/** Timestamp and scrubber floating over the map, just below the top bar. */
export function ReplayTimeline() {
  const replay = useReplay();
  const frame = replay.frame;
  if (!replay.active || !frame) return null;

  const first = replay.frames[0]?.time;
  const elapsed = first && frame.time ? frame.time.getTime() - first.getTime() : replay.index * 1000;
  const last = replay.frames[replay.frames.length - 1]?.time;
  const total = first && last ? last.getTime() - first.getTime() : (replay.frames.length - 1) * 1000;
  const swarmNotes = COPTER_IDS
    .map((slot) => ({ slot, uav: frame.swarmUavs[slot] }))
    .filter(({ uav }) => uav?.phase);

  return (
    <div className="replay-timeline" role="region" aria-label="Posisi replay">
      <div className="replay-timeline__row">
        <span className="replay-timeline__clock">{formatClock(frame.time)}</span>
        <span className="replay-timeline__elapsed">{formatElapsed(elapsed)} / {formatElapsed(total)}</span>
        <span className="replay-timeline__session" title={replay.sessionId ?? undefined}>
          {replay.sessionName || replay.sessionId}
        </span>
      </div>
      <input
        type="range"
        className="replay-timeline__scrubber"
        min={0}
        max={replay.frames.length - 1}
        value={replay.index}
        onChange={(event) => replay.seek(Number(event.target.value))}
        aria-label="Geser posisi replay"
      />
      <div className="replay-timeline__row replay-timeline__meta">
        <span>Sampel {replay.index + 1} / {replay.frames.length}</span>
        {frame.swarmPhase && <span>Swarm: <strong>{frame.swarmPhase}</strong></span>}
        {swarmNotes.map(({ slot, uav }) => (
          <span key={slot} className={uav?.error ? "replay-timeline__warn" : undefined} title={uav?.error ?? undefined}>
            {UAV_AGENT_BY_ID[slot].shortLabel}: {uav?.phase}{uav?.apfRole === "HOLD" ? " (yield)" : ""}
          </span>
        ))}
        {frame.separationM !== null && <span>Sep {frame.separationM.toFixed(1)} m</span>}
        {replay.skippedRows > 0 && (
          <span className="replay-timeline__warn">{replay.skippedRows} baris tidak lengkap dilewati</span>
        )}
      </div>
    </div>
  );
}
