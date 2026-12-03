import { useEffect, useId, useMemo, useState } from "react";
import { useLiveSeries, whileVisible } from "../liveTelemetry";
import type { Gateway, Language, LiveTickPoint } from "../types";

/**
 * Shared concentric iOS 26 convex crystal glass speedometer dial.
 * Used across Cockpit Dual-Glass Hero and Compact Live Popover.
 */
export function GlassSpeedDial({
  speed,
  active,
  statusText,
  size = "md",
  centerValue,
  unit,
}: {
  speed: number | null;
  active: boolean;
  statusText: string;
  size?: "sm" | "md" | "lg";
  centerValue?: string | null;
  unit?: string;
}) {
  const gradId = useId();
  const totalTicks = 32;
  const ratio = Math.min(1, Math.max(0, (speed ?? 0) / 120));
  const litTicks = active ? Math.round(ratio * totalTicks) : 0;

  return (
    <div
      className={`glass-dial glass-dial-${size} ${active ? "active" : ""}`}
      aria-hidden="true"
    >
      <svg className="orb-ticks" viewBox="0 0 100 100">
        <defs>
          <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#10b981" />
            <stop offset="52%" stopColor="#007aff" />
            <stop offset="100%" stopColor="#8b5cf6" />
          </linearGradient>
        </defs>
        {Array.from({ length: totalTicks }, (_, i) => {
          const angle = (-215 + (i / (totalTicks - 1)) * 250) * (Math.PI / 180);
          const lit = i < litTicks;
          return (
            <line
              key={i}
              x1={50 + Math.cos(angle) * 36.5}
              y1={50 + Math.sin(angle) * 36.5}
              x2={50 + Math.cos(angle) * 43.5}
              y2={50 + Math.sin(angle) * 43.5}
              stroke={lit ? `url(#${gradId})` : "currentColor"}
              strokeOpacity={lit ? 0.96 : 0.2}
              strokeWidth={lit ? "2.4" : "2.1"}
              strokeLinecap="round"
            />
          );
        })}
      </svg>
      <div className="glass-dial-core num">
        {centerValue !== undefined ? (
          <>
            <strong className="glass-dial-val">{centerValue ?? "—"}</strong>
            {unit && <span className="glass-dial-unit">{unit}</span>}
            <span className="glass-dial-sub">{statusText}</span>
          </>
        ) : (
          <span className="pop-dial-center">{statusText}</span>
        )}
      </div>
    </div>
  );
}

/**
 * Shared 1/2/5-minute real-time output speed curve.
 * Preserves honest null/idle gaps (>5s or missing tok/s never draw fake zeros)
 * and renders crisp crosshair hover inspection.
 */
export function LiveSpeedChart({
  api,
  lang = "zh",
  compact = false,
  title,
}: {
  api: Gateway;
  lang?: Language;
  compact?: boolean;
  title?: string;
}) {
  const t = (zh: string, en: string) => (lang === "zh" ? zh : en);
  const gradId = useId();
  const series = useLiveSeries(api);
  const [windowMins, setWindowMins] = useState<1 | 2 | 5>(2);
  const [hoveredTime, setHoveredTime] = useState<number | null>(null);
  const [clock, setClock] = useState(Date.now);

  const chartW = compact ? 320 : 440;
  const chartH = compact ? 74 : 96;
  const padY = 8;
  const baseLineY = chartH - 6;

  const lastSampleAt = series.at(-1)?.timestampMs;
  useEffect(() => {
    if (lastSampleAt == null) return;
    const expiresAt = lastSampleAt + windowMins * 60_000;
    return whileVisible(() => {
      let timer: ReturnType<typeof setTimeout>;
      function advance() {
        const now = Date.now();
        setClock(now);
        if (now < expiresAt)
          timer = setTimeout(advance, Math.min(5_000, expiresAt - now + 1));
      }
      timer = setTimeout(advance, 5_000);
      return () => clearTimeout(timer);
    });
  }, [lastSampleAt, windowMins]);

  const chart = useMemo(() => {
    const end = Math.max(clock, Date.now(), series.at(-1)?.timestampMs ?? 0);
    const duration = windowMins * 60_000;
    const start = end - duration;
    const points = series.filter((p) => p.timestampMs >= start);
    const maxY = Math.max(50, ...points.map((p) => p.tokPerSec ?? 0));
    const segments: { x: number; y: number }[][] = [];
    let segment: { x: number; y: number }[] = [];
    let previousTime = 0;

    for (const point of points) {
      if (point.tokPerSec == null || point.timestampMs - previousTime > 5_000) {
        if (segment.length) segments.push(segment);
        segment = [];
      }
      if (point.tokPerSec != null) {
        segment.push({
          x: ((point.timestampMs - start) / duration) * chartW,
          y: baseLineY - (point.tokPerSec / maxY) * (chartH - padY - 6),
        });
      }
      previousTime = point.timestampMs;
    }
    if (segment.length) segments.push(segment);
    return { points, maxY, start, duration, segments };
  }, [series, windowMins, clock, chartW, chartH, baseLineY]);

  const { points, maxY, start, duration, segments } = chart;
  const hoveredPt =
    hoveredTime == null
      ? null
      : points.find((point) => point.timestampMs === hoveredTime) ?? null;
  const hoveredCoord = useMemo(() => {
    if (!hoveredPt) return null;
    const x = ((hoveredPt.timestampMs - start) / duration) * chartW;
    const y =
      hoveredPt.tokPerSec != null
        ? baseLineY - (hoveredPt.tokPerSec / maxY) * (chartH - padY - 6)
        : null;
    return { x, y };
  }, [hoveredPt, start, duration, chartW, baseLineY, maxY, chartH]);

  return (
    <div className={compact ? "pop-section" : "hero-chart-panel"}>
      <div className="pop-sec-head">
        <span className="chart-head-title">
          <strong>{title ?? t("实时曲线", "Live Stream")}</strong>
          {!compact && (
            <small className="muted">
              {" "}
              · {t("断线/空闲留白", "Gaps preserved")}
            </small>
          )}
        </span>
        <div className="segmented pop-mini-seg">
          {([1, 2, 5] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={windowMins === m}
              onClick={() => setWindowMins(m)}
            >
              {m} {t("分", "m")}
            </button>
          ))}
        </div>
      </div>

      <div
        className={`pop-chart-wrap ${compact ? "" : "hero-chart-wrap"}`}
        onMouseLeave={() => setHoveredTime(null)}
        onMouseMove={(e) => {
          if (!points.length) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const frac = Math.min(
            1,
            Math.max(0, (e.clientX - rect.left) / rect.width),
          );
          const time = start + frac * duration;
          const nearest = points.reduce<LiveTickPoint | null>((best, point) => {
            const distance = Math.abs(point.timestampMs - time);
            return distance <= 2_500 &&
              (!best || distance < Math.abs(best.timestampMs - time))
              ? point
              : best;
          }, null);
          setHoveredTime(nearest?.timestampMs ?? null);
        }}
      >
        <small className="pop-chart-max num">{Math.round(maxY)}</small>
        {hoveredPt && (
          <span className="pop-chart-pill num">
            {hoveredPt.label} ·{" "}
            {hoveredPt.tokPerSec != null
              ? `≈${hoveredPt.tokPerSec.toFixed(1)} tok/s`
              : "—"}
          </span>
        )}
        {segments.length === 0 && (
          <span className="chart-empty-hint">
            {t("暂无实时输出采样（空闲留白）", "No active stream samples")}
          </span>
        )}
        <svg className="pop-chart-svg" viewBox={`0 0 ${chartW} ${chartH}`}>
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#10b981" stopOpacity="0.34" />
              <stop offset="100%" stopColor="#10b981" stopOpacity="0.01" />
            </linearGradient>
          </defs>
          {/* Subtle baseline */}
          <line
            x1="0"
            x2={chartW}
            y1={baseLineY}
            y2={baseLineY}
            stroke="currentColor"
            strokeOpacity="0.1"
            strokeWidth="1"
          />
          {segments.map((segment, i) => {
            const first = segment[0];
            if (segment.length === 1) {
              return (
                <circle
                  key={i}
                  cx={first.x}
                  cy={first.y}
                  r="2.4"
                  fill="#10b981"
                />
              );
            }
            const last = segment[segment.length - 1];
            const coords = segment
              .map((p) => p.x.toFixed(1) + "," + p.y.toFixed(1))
              .join(" ");
            return (
              <g key={i}>
                <polygon
                  points={`${first.x.toFixed(1)},${baseLineY} ${coords} ${last.x.toFixed(1)},${baseLineY}`}
                  fill={`url(#${gradId})`}
                />
                <polyline
                  points={coords}
                  fill="none"
                  stroke="#10b981"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </g>
            );
          })}
          {hoveredCoord && (
            <g pointerEvents="none">
              <line
                x1={hoveredCoord.x}
                x2={hoveredCoord.x}
                y1={4}
                y2={baseLineY}
                stroke="var(--color-accent)"
                strokeOpacity="0.55"
                strokeWidth="1"
                strokeDasharray="2.5 2.5"
              />
              {hoveredCoord.y !== null && (
                <>
                  <circle
                    cx={hoveredCoord.x}
                    cy={hoveredCoord.y}
                    r="5.5"
                    fill="#10b981"
                    fillOpacity="0.24"
                  />
                  <circle
                    cx={hoveredCoord.x}
                    cy={hoveredCoord.y}
                    r="2.6"
                    fill="#10b981"
                  />
                </>
              )}
            </g>
          )}
        </svg>
      </div>
    </div>
  );
}
