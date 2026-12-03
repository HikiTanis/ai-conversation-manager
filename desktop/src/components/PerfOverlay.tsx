import { useCallback, useEffect, useState } from "react";
import { whileVisible } from "../liveTelemetry";
import { Icon } from "./Icon";
import type { Language } from "../types";

export interface PerfReport {
  running: boolean;
  frames: number;
  fps: number;
  avgMs: number;
  p95Ms: number;
  droppedPct: number;
}

const initialReport: PerfReport = {
  running: false,
  frames: 0,
  fps: 0,
  avgMs: 0,
  p95Ms: 0,
  droppedPct: 0,
};

/**
 * Global cross-page frame-time profiler hook.
 * Mounted in App.tsx so users can measure real FPS / P95 frame times while
 * streaming on Cockpit, scrolling long transcripts, or displaying Orb/Popover/Taskbar.
 */
export function usePerfProfiler() {
  const [perf, setPerf] = useState<PerfReport>(initialReport);
  const [resetTick, setResetTick] = useState(0);

  useEffect(() => {
    if (!perf.running) return;
    const samples: number[] = [];
    let frames = 0;
    return whileVisible(() => {
      let last: number | null = null;
      let raf: number;
      function step(now: number) {
        if (last !== null && now > last) {
          samples[frames % 240] = now - last;
          frames += 1;
          if (frames % 12 === 0) {
            const sorted = [...samples].sort((a, b) => a - b);
            const avg =
              samples.reduce((sum, v) => sum + v, 0) / samples.length;
            const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1] ?? avg;
            const dropped =
              samples.filter((v) => v > 16.7).length / samples.length;
            setPerf({
              running: true,
              frames,
              fps: Math.round(10000 / avg) / 10,
              avgMs: Math.round(avg * 10) / 10,
              p95Ms: Math.round(p95 * 10) / 10,
              droppedPct: Math.round(dropped * 1000) / 10,
            });
          }
        }
        last = now;
        raf = requestAnimationFrame(step);
      }
      raf = requestAnimationFrame(step);
      return () => cancelAnimationFrame(raf);
    });
  }, [perf.running, resetTick]);

  const toggle = useCallback(() => {
    setPerf((p) =>
      p.running
        ? { ...p, running: false }
        : { ...initialReport, running: true },
    );
  }, []);

  const reset = useCallback(() => {
    setPerf((p) => ({ ...initialReport, running: p.running }));
    setResetTick((n) => n + 1);
  }, []);

  const stop = useCallback(() => {
    setPerf((p) => ({ ...p, running: false }));
  }, []);

  return { perf, toggle, reset, stop };
}

export function PerfOverlay({
  report,
  pageLabel,
  lang,
  onReset,
  onStop,
}: {
  report: PerfReport;
  pageLabel: string;
  lang: Language;
  onReset: () => void;
  onStop: () => void;
}) {
  if (!report.running) return null;
  const t = (zh: string, en: string) => (lang === "zh" ? zh : en);
  const healthy = report.frames === 0 || report.p95Ms <= 16.7;
  const warn = report.frames > 0 && report.p95Ms > 16.7 && report.p95Ms <= 25;

  return (
    <aside
      className="perf-overlay glass-chrome num"
      role="status"
      aria-label={t("全局帧耗时监测", "Global Frame-Time Profiler")}
    >
      <span
        className={`perf-dot ${healthy ? "good" : warn ? "warn" : "bad"}`}
      />
      <span className="perf-scene">{pageLabel}</span>
      <span className="perf-sep" />
      <span>
        <strong>{report.frames > 0 ? report.fps.toFixed(1) : "—"}</strong>{" "}
        <small>FPS</small>
      </span>
      <span>
        <small>Avg</small>{" "}
        <strong>{report.frames > 0 ? `${report.avgMs}ms` : "—"}</strong>
      </span>
      <span>
        <small>P95</small>{" "}
        <strong>{report.frames > 0 ? `${report.p95Ms}ms` : "—"}</strong>
      </span>
      <span>
        <small>&gt;16.7ms</small>{" "}
        <strong>{report.frames > 0 ? `${report.droppedPct}%` : "—"}</strong>
      </span>
      <button
        type="button"
        className="perf-mini-btn"
        title={t("重置采样", "Reset samples")}
        onClick={onReset}
      >
        <Icon name="refresh" />
      </button>
      <button
        type="button"
        className="perf-mini-btn"
        title={t("停止监测", "Stop profiler")}
        onClick={onStop}
      >
        ✕
      </button>
    </aside>
  );
}
