"use client";

import { useEffect, useRef, useState } from "react";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const POLL_MS = 1000;
const MAX_LINES = 500;

interface PipelineLine {
  seq: number;
  at: number;
  tag: "FW" | "RELAY" | "SWARM" | "COPTER" | "WARN" | "INFO";
  text: string;
}

interface PipelineLogResponse {
  boot: string;
  last_seq: number;
  lines: PipelineLine[];
}

const clock = (at: number) => new Date(at * 1000).toLocaleTimeString("id-ID", { hour12: false });

/** Read-only terminal view of the fixed-wing → base station → copter pipeline (GET /api/swarm/pipeline-log). */
export function PipelineCli() {
  const [lines, setLines] = useState<PipelineLine[]>([]);
  const [offline, setOffline] = useState(false);
  const screen = useRef<HTMLDivElement>(null);
  const follow = useRef(true);

  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    let boot = "";
    let after = 0;
    const poll = async () => {
      try {
        const response = await fetch(`${API}/api/swarm/pipeline-log?after=${after}`);
        if (!response.ok) throw new Error(String(response.status));
        const body = await response.json() as PipelineLogResponse;
        if (disposed) return;
        if (body.boot !== boot) {
          // Backend restarted: its sequence starts over, so start the view over too.
          const restarted = boot !== "";
          boot = body.boot;
          after = 0;
          const fresh = await fetch(`${API}/api/swarm/pipeline-log?after=0`).then((r) => r.json() as Promise<PipelineLogResponse>);
          if (disposed) return;
          const marker: PipelineLine[] = restarted
            ? [{ seq: 0, at: Date.now() / 1000, tag: "INFO", text: "Backend restart: log dimulai ulang" }] : [];
          setLines([...marker, ...fresh.lines].slice(-MAX_LINES));
          after = fresh.last_seq;
        } else if (body.lines.length) {
          setLines((current) => [...current, ...body.lines].slice(-MAX_LINES));
          after = body.last_seq;
        }
        setOffline(false);
      } catch {
        if (!disposed) setOffline(true);
      } finally {
        if (!disposed) timer = setTimeout(poll, POLL_MS);
      }
    };
    timer = setTimeout(poll, 0);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    const element = screen.current;
    if (element && follow.current) element.scrollTop = element.scrollHeight;
  }, [lines]);

  return <section className="pipeline-cli" aria-label="Log FW ke copter">
    <header className="pipeline-cli-header">
      <strong>FW → COPTER CLI</strong>
      <span className={offline ? "is-offline" : ""}>{offline ? "backend tidak terjangkau" : "live"}</span>
      <button type="button" className="operations-button" onClick={() => setLines([])}>Bersihkan</button>
    </header>
    <div ref={screen} className="pipeline-cli-screen" role="log" aria-live="polite"
      onScroll={(event) => {
        const el = event.currentTarget;
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;  // stick to the bottom unless scrolled up
      }}>
      {lines.length === 0
        ? <p className="pipeline-cli-empty">Menunggu aktivitas fixed-wing / copter…</p>
        : lines.map((line) => <div key={`${line.seq}-${line.at}`} className="pipeline-cli-line">
            <time>{clock(line.at)}</time>
            <span className={`pipeline-cli-tag is-${line.tag.toLowerCase()}`}>{line.tag}</span>
            <span className="pipeline-cli-text">{line.text}</span>
          </div>)}
    </div>
  </section>;
}
