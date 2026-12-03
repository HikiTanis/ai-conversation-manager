import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Button } from "./components/ui";
import { EffortSignalBars } from "./components/EffortSignalBars";
import { Icon } from "./components/Icon";
import {
  formatTokens,
  formatUsd,
  provenanceLabel,
  providerColors,
  providerNames,
  providers,
  type DailyHistoryPoint,
  type Gateway,
  type HistoryRangeKey,
  type Language,
  type Provider,
  type UsageHistoryReport,
} from "./types";

const RANGE_OPTIONS: { key: HistoryRangeKey; zh: string; en: string }[] = [
  { key: "today", zh: "今天", en: "Today" },
  { key: "yesterday", zh: "昨天", en: "Yesterday" },
  { key: "7d", zh: "7 天", en: "7D" },
  { key: "30d", zh: "30 天", en: "30D" },
  { key: "90d", zh: "90 天", en: "90D" },
  { key: "year", zh: "今年", en: "YTD" },
  { key: "all", zh: "全部", en: "All" },
];

const MODEL_COLORS = [
  "#6366f1",
  "#079875",
  "#d97757",
  "#0ea5e9",
  "#ec4899",
  "#8b5cf6",
];

function smoothPath(pts: { x: number; y: number }[]) {
  if (pts.length === 0) return "";
  if (pts.length === 1) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

/**
 * Honest sparkline: preserves null/undefined gaps by splitting into separate
 * contiguous smooth cubic Bezier segments rather than interpolating or filling 0.
 */
export function MiniSparkline({
  values,
}: {
  values: (number | null | undefined)[];
}) {
  const gradId = useId();
  const w = 180;
  const h = 26;
  const valid = values.filter(
    (v): v is number => typeof v === "number" && Number.isFinite(v),
  );
  if (!valid.length) {
    return <svg className="kpi-spark" viewBox={`0 0 ${w} ${h}`} />;
  }
  const max = Math.max(...valid, 1);
  const step = values.length > 1 ? w / (values.length - 1) : w;
  const segments: { x: number; y: number }[][] = [];
  let cur: { x: number; y: number }[] = [];

  values.forEach((v, i) => {
    if (typeof v === "number" && Number.isFinite(v)) {
      const x = values.length === 1 ? w / 2 : i * step;
      const y = h - 3 - (Math.max(0, v) / max) * (h - 7);
      cur.push({ x, y });
    } else if (cur.length) {
      segments.push(cur);
      cur = [];
    }
  });
  if (cur.length) segments.push(cur);

  return (
    <svg className="kpi-spark" viewBox={`0 0 ${w} ${h}`}>
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.22" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      {segments.map((seg, idx) => {
        if (seg.length === 1) {
          return (
            <circle
              key={idx}
              cx={seg[0].x}
              cy={seg[0].y}
              r="2"
              fill="currentColor"
            />
          );
        }
        const lineD = smoothPath(seg);
        const areaD = `${lineD} L ${seg[seg.length - 1].x.toFixed(1)} ${h} L ${seg[0].x.toFixed(1)} ${h} Z`;
        return (
          <g key={idx}>
            <path d={areaD} fill={`url(#${gradId})`} />
            <path
              d={lineD}
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </g>
        );
      })}
    </svg>
  );
}

/**
 * Mini vertical request-count pulse bars driven strictly by `daily.map(d => d.requests)`.
 */
export function MiniRequestPulseBars({
  daily,
}: {
  daily: DailyHistoryPoint[];
}) {
  const slice = daily.slice(-24);
  const maxReqs = Math.max(...slice.map((d) => d.requests), 1);
  return (
    <div
      className="mini-pulse-bars"
      aria-label="Daily request pulse bars"
    >
      {slice.map((d) => {
        const pct = d.requests > 0 ? Math.max(12, Math.round((d.requests / maxReqs) * 100)) : 6;
        return (
          <span
            key={d.date}
            className={`mini-pulse-bar ${d.requests > 0 ? "has-data" : ""}`}
            style={{ height: `${pct}%` }}
            title={`${d.label}: ${d.requests} calls`}
          />
        );
      })}
    </div>
  );
}

function downloadCsv(filename: string, rows: string[][]) {
  const csv = rows
    .map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(","))
    .join("\r\n");
  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function UsageHistoryView({
  lang,
  gateway,
}: {
  lang: Language;
  gateway: Gateway;
}) {
  const t = (zh: string, en: string) => (lang === "zh" ? zh : en);
  const hatchId = useId();
  const stageRef = useRef<HTMLDivElement>(null);
  const [chartW, setChartW] = useState(820);
  const [rangeKey, setRangeKey] = useState<HistoryRangeKey>("30d");
  const [providerFilter, setProviderFilter] = useState<string>("all");
  const [metricTab, setMetricTab] = useState<"output" | "cost" | "input">("output");
  const [showSpeedOverlay, setShowSpeedOverlay] = useState(true);
  const [bottomTab, setBottomTab] = useState<"effort" | "models">("effort");
  const [report, setReport] = useState<UsageHistoryReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [pinnedIdx, setPinnedIdx] = useState<number | null>(null);
  const [hoveredModelIdx, setHoveredModelIdx] = useState<number | null>(null);

  // Responsive 1:1 pixel coordinate measurement via ResizeObserver (zero SVG stretching!)
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const next = Math.max(320, Math.floor(el.getBoundingClientRect().width));
      if (next > 0) setChartW(next);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [report]);

  useEffect(() => {
    if (!gateway.getUsageHistory) return;
    let alive = true;
    setLoading(true);
    setError("");
    setReport(null);
    setHoveredIdx(null);
    setPinnedIdx(null);
    void gateway
      .getUsageHistory(rangeKey, providerFilter)
      .then((res) => {
        if (alive) setReport(res);
      })
      .catch((reason) => {
        if (alive) setError(String(reason));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [gateway, rangeKey, providerFilter]);

  const daily = report?.daily || [];
  const activeIdx = hoveredIdx ?? pinnedIdx;
  const activeDay: DailyHistoryPoint | null =
    activeIdx !== null && daily[activeIdx] ? daily[activeIdx] : null;

  const activeProviders = useMemo(() => {
    const set = new Set<string>();
    for (const d of daily) {
      for (const p of d.byProvider) {
        if (p.outputTokens > 0 || p.requests > 0) set.add(p.provider);
      }
    }
    return [...set];
  }, [daily]);

  const maxBarValue = useMemo(() => {
    if (!daily.length) return 1;
    const vals = daily.map((d) =>
      metricTab === "output"
        ? d.outputTokens
        : metricTab === "cost"
          ? d.apiEstimatedUsd
          : d.inputTokens,
    );
    return Math.max(...vals, 1);
  }, [daily, metricTab]);

  const maxSpeedValue = useMemo(() => {
    if (!daily.length) return 100;
    const vals = daily.map((d) => d.avgTokPerSec ?? 0);
    return Math.max(...vals, 60);
  }, [daily]);

  const cacheHitPct = useMemo(() => {
    if (!report || report.totalInputTokens === 0) return null;
    return Math.min(
      100,
      (report.totalCacheReadTokens / report.totalInputTokens) * 100,
    );
  }, [report]);

  // Activity streak & max output day strictly from the EXACT filtered `daily` array
  const heatmapStats = useMemo(() => {
    let maxOut = 1;
    let bestStreak = 0;
    let curStreak = 0;
    let peakDay: DailyHistoryPoint | null = null;
    for (const d of daily) {
      if (d.outputTokens > maxOut) {
        maxOut = d.outputTokens;
        peakDay = d;
      }
      if (d.requests > 0 || d.outputTokens > 0) {
        curStreak += 1;
        if (curStreak > bestStreak) bestStreak = curStreak;
      } else {
        curStreak = 0;
      }
    }
    return { maxOut, bestStreak, peakDay };
  }, [daily]);

  // Interactive Model Donut slices computed strictly from the EXACT filtered `report.models`
  const modelSlices = useMemo(() => {
    if (!report || !report.models.length) return [];
    const totalOut =
      report.models.reduce((sum, m) => sum + m.outputTokens, 0) || 1;
    const top = report.models.slice(0, 5).map((m, idx) => ({
      name: m.model,
      outputTokens: m.outputTokens,
      inputTokens: m.inputTokens,
      cacheReadTokens: m.cacheReadTokens,
      avgTokPerSec: m.avgTokPerSec,
      apiEstimatedUsd: m.apiEstimatedUsd,
      sharePct: (m.outputTokens / totalOut) * 100,
      color: MODEL_COLORS[idx % MODEL_COLORS.length],
    }));
    if (report.models.length > 5) {
      const rest = report.models.slice(5);
      const restOut = rest.reduce((s, m) => s + m.outputTokens, 0);
      const restIn = rest.reduce((s, m) => s + m.inputTokens, 0);
      const restCache = rest.reduce((s, m) => s + m.cacheReadTokens, 0);
      const restUsd = rest.reduce((s, m) => s + (m.apiEstimatedUsd ?? 0), 0);
      if (restOut > 0) {
        top.push({
          name: t(`其余 ${rest.length} 个模型`, `${rest.length} other models`),
          outputTokens: restOut,
          inputTokens: restIn,
          cacheReadTokens: restCache,
          avgTokPerSec: null,
          apiEstimatedUsd: restUsd > 0 ? restUsd : null,
          sharePct: (restOut / totalOut) * 100,
          color: "#94a3b8",
        });
      }
    }
    return top;
  }, [report, lang]);

  function exportDailyCsv() {
    if (!report) return;
    const header = [
      "Date",
      "Weekday",
      "OutputTokens",
      "InputTokensInclCache",
      "CacheReadTokens",
      "Requests",
      "AvgTokPerSec",
      "ApiEstimatedUSD",
    ];
    const body = report.daily.map((d) => [
      d.date,
      d.weekday,
      String(d.outputTokens),
      String(d.inputTokens),
      String(d.cacheReadTokens),
      String(d.requests),
      d.avgTokPerSec !== null && d.avgTokPerSec !== undefined
        ? String(d.avgTokPerSec)
        : "",
      String(d.apiEstimatedUsd),
    ]);
    downloadCsv(`prismdeck-history-${report.rangeKey}.csv`, [header, ...body]);
  }

  function exportModelsCsv() {
    if (!report) return;
    const header = [
      "Model",
      "Providers",
      "Requests",
      "OutputTokens",
      "InputTokensInclCache",
      "CacheReadTokens",
      "AvgTokPerSec",
      "ApiEstimatedUSD",
    ];
    const body = report.models.map((m) => [
      m.model,
      m.providers.join("|"),
      String(m.requests),
      String(m.outputTokens),
      String(m.inputTokens),
      String(m.cacheReadTokens),
      m.avgTokPerSec !== null && m.avgTokPerSec !== undefined
        ? String(m.avgTokPerSec)
        : "",
      m.apiEstimatedUsd !== null && m.apiEstimatedUsd !== undefined
        ? String(m.apiEstimatedUsd)
        : "",
    ]);
    downloadCsv(`prismdeck-models-${report.rangeKey}.csv`, [header, ...body]);
  }

  const chartH = 264;
  const padL = 50;
  const padR = showSpeedOverlay ? 42 : 16;
  const padT = 18;
  const padB = 30;
  const innerW = Math.max(120, chartW - padL - padR);
  const innerH = chartH - padT - padB;
  const barSlot = daily.length > 0 ? innerW / daily.length : innerW;
  const barW = Math.max(4, Math.min(26, barSlot * 0.54));

  // Memoize static SVG bars & speed curve so hover NEVER rebuilds the entire chart!
  const memoChartLayers = useMemo(() => {
    const nowD = new Date();
    const todayIso = `${nowD.getFullYear()}-${String(nowD.getMonth() + 1).padStart(2, "0")}-${String(nowD.getDate()).padStart(2, "0")}`;
    const maxLabels = Math.max(4, Math.floor(innerW / 56));
    const labelStep = Math.max(1, Math.ceil(daily.length / maxLabels));

    const speedSegments: string[] = [];
    const speedDots: { cx: number; cy: number; key: string; idx: number }[] = [];
    let curSeg: string[] = [];
    if (showSpeedOverlay) {
      daily.forEach((d, idx) => {
        if (
          d.avgTokPerSec !== null &&
          d.avgTokPerSec !== undefined &&
          d.avgTokPerSec > 0
        ) {
          const cx = padL + idx * barSlot + barSlot / 2;
          const cy =
            padT +
            innerH -
            Math.min(1, d.avgTokPerSec / maxSpeedValue) * innerH;
          curSeg.push(`${cx.toFixed(1)},${cy.toFixed(1)}`);
          speedDots.push({ cx, cy, key: d.date, idx });
        } else if (curSeg.length) {
          speedSegments.push(curSeg.join(" "));
          curSeg = [];
        }
      });
      if (curSeg.length) speedSegments.push(curSeg.join(" "));
    }

    return (
      <>
        <defs>
          <pattern
            id={hatchId}
            width="6"
            height="6"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <line
              x1="0"
              y1="0"
              x2="0"
              y2="6"
              stroke="rgba(255,255,255,0.52)"
              strokeWidth="2.2"
            />
          </pattern>
        </defs>

        {/* Gridlines & Crisp 1:1 Axis Labels */}
        {[0, 0.33, 0.66, 1].map((f, idx) => {
          const y = padT + innerH * (1 - f);
          const val = maxBarValue * f;
          const lbl =
            metricTab === "cost"
              ? `$${val.toFixed(0)}`
              : formatTokens(Math.round(val));
          const spdLbl = Math.round(maxSpeedValue * f);
          return (
            <g key={idx}>
              <line
                x1={padL}
                x2={chartW - padR}
                y1={y}
                y2={y}
                className="chart-grid-line"
              />
              <text
                x={padL - 8}
                y={y + 4}
                textAnchor="end"
                className="chart-axis-text"
              >
                {lbl}
              </text>
              {showSpeedOverlay && (
                <text
                  x={chartW - padR + 8}
                  y={y + 4}
                  textAnchor="start"
                  className="chart-axis-text"
                >
                  {spdLbl}
                </text>
              )}
            </g>
          );
        })}

        {/* Rounded-Cap Segmented Stacked Bars with 2px Breathing Gaps */}
        {daily.map((d, idx) => {
          const cx = padL + idx * barSlot + barSlot / 2;
          const x = cx - barW / 2;
          let yCursor = padT + innerH;
          const isToday = d.date === todayIso;
          const showLabel =
            daily.length <= maxLabels ||
            idx % labelStep === 0 ||
            idx === daily.length - 1;
          return (
            <g key={d.date}>
              {d.byProvider.map((slice) => {
                const rawVal =
                  metricTab === "output"
                    ? slice.outputTokens
                    : metricTab === "cost"
                      ? slice.apiEstimatedUsd
                      : slice.inputTokens;
                if (rawVal <= 0) return null;
                const bh = Math.max(3, (rawVal / maxBarValue) * innerH - 1.5);
                yCursor -= bh;
                const rx = Math.min(4, barW / 2);
                const node = (
                  <g key={slice.provider}>
                    <rect
                      x={x}
                      y={yCursor}
                      width={barW}
                      height={bh}
                      rx={rx}
                      fill={
                        providerColors[slice.provider as Provider] || "#6366f1"
                      }
                      opacity={isToday ? 0.72 : 0.88}
                    />
                    {isToday && (
                      <rect
                        x={x}
                        y={yCursor}
                        width={barW}
                        height={bh}
                        rx={rx}
                        fill={`url(#${hatchId})`}
                        pointerEvents="none"
                      />
                    )}
                  </g>
                );
                yCursor -= 1.5;
                return node;
              })}
              {showLabel && (
                <text
                  x={cx}
                  y={chartH - 8}
                  textAnchor="middle"
                  className="chart-axis-text"
                >
                  {d.label}
                </text>
              )}
            </g>
          );
        })}

        {/* Dual-Layer Luminous Gap-Preserving Speed Curve */}
        {showSpeedOverlay && (
          <g pointerEvents="none">
            {speedSegments.map((pts, i) => (
              <g key={i}>
                <polyline
                  fill="none"
                  stroke="#06b6d4"
                  strokeOpacity="0.25"
                  strokeWidth="4.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  points={pts}
                />
                <polyline
                  fill="none"
                  stroke="var(--color-text)"
                  strokeOpacity="0.78"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  points={pts}
                />
              </g>
            ))}
            {speedDots.map((pt) => (
              <circle
                key={pt.key}
                cx={pt.cx}
                cy={pt.cy}
                r="2.6"
                fill="var(--color-text)"
              />
            ))}
          </g>
        )}
      </>
    );
  }, [
    daily,
    metricTab,
    showSpeedOverlay,
    chartW,
    chartH,
    padL,
    padR,
    padT,
    innerW,
    innerH,
    barSlot,
    barW,
    maxBarValue,
    maxSpeedValue,
    hatchId,
  ]);

  const activeHoverCoord = useMemo(() => {
    if (activeIdx === null || !daily[activeIdx]) return null;
    const d = daily[activeIdx];
    const cx = padL + activeIdx * barSlot + barSlot / 2;
    const cy =
      showSpeedOverlay &&
      d.avgTokPerSec !== null &&
      d.avgTokPerSec !== undefined &&
      d.avgTokPerSec > 0
        ? padT + innerH - Math.min(1, d.avgTokPerSec / maxSpeedValue) * innerH
        : null;
    return { cx, cy, slotX: padL + activeIdx * barSlot };
  }, [activeIdx, daily, padL, barSlot, showSpeedOverlay, padT, innerH, maxSpeedValue]);

  const focusedModel =
    hoveredModelIdx !== null ? modelSlices[hoveredModelIdx] ?? null : null;

  return (
    <section className="history-page">
      {/* Header: Inline Colored Source Chips + Range Pills + Export */}
      <div className="history-header">
        <div>
          <h2>{t("用量历史", "Usage History")}</h2>
          <small className="muted num">
            {report
              ? `${report.startDate} – ${report.endDate} · ${report.dayCount} ${t("天", "days")}`
              : t("正在汇总本机历史记录…", "Aggregating local history…")}
          </small>
        </div>

        <div className="history-controls">
          <div className="segmented history-range-pills">
            {RANGE_OPTIONS.map((opt) => (
              <Button
                key={opt.key}
                aria-pressed={rangeKey === opt.key}
                onClick={() => setRangeKey(opt.key)}
              >
                {t(opt.zh, opt.en)}
              </Button>
            ))}
          </div>
          <Button onClick={exportDailyCsv} disabled={!report}>
            <Icon name="download" />
            {t("导出 CSV…", "Export CSV…")}
          </Button>
        </div>
      </div>

      {/* Inline Colored Harness Source Filter Pills (Replaces Clunky Dropdown!) */}
      <div
        className="filter-pills history-source-bar"
        role="group"
        aria-label={t("筛选来源", "Filter provider")}
      >
        <button
          type="button"
          className={`pill ${providerFilter === "all" ? "active" : ""}`}
          aria-pressed={providerFilter === "all"}
          onClick={() => setProviderFilter("all")}
        >
          {t("全部来源", "All harnesses")}
        </button>
        {providers.map((p) => (
          <button
            key={p}
            type="button"
            className={`pill ${providerFilter === p ? "active" : ""}`}
            aria-pressed={providerFilter === p}
            onClick={() => setProviderFilter(p)}
          >
            <i className="dot" style={{ backgroundColor: providerColors[p] }} />
            {providerNames[p]}
          </button>
        ))}
      </div>

      {error ? (
        <p role="alert">{error}</p>
      ) : loading && !report ? (
        <div className="empty" role="status">
          {t("正在计算各 Harness 每日汇总…", "Computing daily harness summaries…")}
        </div>
      ) : report ? (
        <>
          {/* 4 Spacious Hero KPI Cards */}
          <div className="history-kpi-grid-4">
            <article className="glass-card history-kpi">
              <div className="kpi-head">
                <span>{t("输出 token", "Output tokens")}</span>
                {report.outputDeltaPct !== null &&
                  report.outputDeltaPct !== undefined && (
                    <span
                      className={`num ${report.outputDeltaPct >= 0 ? "delta-pos" : "delta-neg"}`}
                    >
                      {report.outputDeltaPct >= 0 ? "+" : ""}
                      {report.outputDeltaPct}%
                    </span>
                  )}
              </div>
              <strong className="history-kpi-val num">
                {formatTokens(report.totalOutputTokens)}
              </strong>
              <MiniSparkline values={daily.map((d) => d.outputTokens)} />
              <div className="kpi-cache-bar-wrap">
                <div className="kpi-cache-track">
                  <div
                    className="kpi-cache-fill"
                    style={{ width: `${cacheHitPct ?? 0}%` }}
                  />
                </div>
                <small className="muted num">
                  {t("输入 token（含缓存）", "Input tokens (incl. cache)")}{" "}
                  {formatTokens(report.totalInputTokens)}
                  {cacheHitPct !== null
                    ? ` · ${t("缓存", "Cache")} ${cacheHitPct.toFixed(0)}%`
                    : ""}
                </small>
              </div>
            </article>

            <article className="glass-card history-kpi">
              <div className="kpi-head">
                <span>{t("请求（模型响应）", "Model calls")}</span>
                <small className="muted num">
                  {t("活跃", "Active")} {report.activeDays}/{report.dayCount}{" "}
                  {t("天", "d")}
                </small>
              </div>
              <strong className="history-kpi-val num">
                {formatTokens(report.totalRequests)}
              </strong>
              <MiniRequestPulseBars daily={daily} />
              <small className="muted num">
                {report.peakInputDay
                  ? `${t("输入峰值日", "Peak input")} ${report.peakInputDay}`
                  : t("按日模型请求脉冲", "Daily model call pulses")}
              </small>
            </article>

            <article className="glass-card history-kpi">
              <div className="kpi-head">
                <span>{t("平均输出", "Avg speed")}</span>
                <span className="prov-tag">
                  <i className={`prov-dot prov-dot-${report.speedProvenance}`} />
                  {provenanceLabel(report.speedProvenance, lang)}
                </span>
              </div>
              <strong className="history-kpi-val num">
                {report.avgTokPerSec !== null &&
                report.avgTokPerSec !== undefined
                  ? `${report.speedProvenance === "estimated" ? "≈" : ""}${Math.round(report.avgTokPerSec)}`
                  : "—"}
                <small className="kpi-unit"> tok/s</small>
              </strong>
              <MiniSparkline values={daily.map((d) => d.avgTokPerSec)} />
              <small className="muted num">
                {report.speedDeltaPct !== null &&
                report.speedDeltaPct !== undefined ? (
                  <span
                    className={
                      report.speedDeltaPct >= 0 ? "delta-pos" : "delta-neg"
                    }
                  >
                    {t("比上一周期", "vs prev")}{" "}
                    {report.speedDeltaPct >= 0 ? "+" : ""}
                    {report.speedDeltaPct}%
                  </span>
                ) : (
                  t("缺失逐段耗时的日期保持留白", "Missing speed days stay blank")
                )}
              </small>
            </article>

            <article className="glass-card history-kpi">
              <div className="kpi-head">
                <span>{t("费用（API 估值）", "Cost (API Est.)")}</span>
                <span className="prov-tag">
                  <i className="prov-dot prov-dot-estimated" />
                  {t("估算", "Est.")}
                </span>
              </div>
              <strong className="history-kpi-val num">
                {report.unpricedRequests > 0 ? "≥" : "≈"}
                US{formatUsd(report.totalApiEstimatedUsd)}
              </strong>
              <MiniSparkline values={daily.map((d) => d.apiEstimatedUsd)} />
              <small className="muted num">
                {t("日均", "Daily avg")} ≈US{formatUsd(report.dailyAvgUsd)}
              </small>
            </article>
          </div>

          {/* Main 1:1 Crisp Stacked Rounded-Cap Bar + Speed Overlay Chart */}
          <div className="glass-card history-chart-card">
            <div className="panel-head">
              <div className="row" style={{ flexWrap: "wrap" }}>
                <div className="segmented">
                  {(
                    [
                      ["output", t("每日输出", "Daily Output")],
                      ["cost", t("费用", "Cost")],
                      ["input", t("输入(含缓存)", "Input")],
                    ] as const
                  ).map(([k, label]) => (
                    <Button
                      key={k}
                      aria-pressed={metricTab === k}
                      onClick={() => setMetricTab(k)}
                    >
                      {label}
                    </Button>
                  ))}
                </div>
                <div className="chart-legend">
                  {activeProviders.map((p) => (
                    <span key={p} className="legend-item">
                      <i
                        className="legend-sq"
                        style={{
                          backgroundColor:
                            providerColors[p as Provider] || "#6366f1",
                        }}
                      />
                      {providerNames[p as Provider] || p}
                    </span>
                  ))}
                </div>
              </div>
              <button
                type="button"
                className={`pill ${showSpeedOverlay ? "active" : ""}`}
                onClick={() => setShowSpeedOverlay((v) => !v)}
              >
                ●— {t("平均输出 · tok/s", "Avg speed · tok/s")}
              </button>
            </div>

            <div
              ref={stageRef}
              className="chart-stage history-stage-tall"
              onMouseLeave={() => setHoveredIdx(null)}
              onMouseMove={(e) => {
                if (!daily.length) return;
                const rect = e.currentTarget.getBoundingClientRect();
                const relX = e.clientX - rect.left - padL;
                if (relX < 0 || relX > innerW) {
                  setHoveredIdx(null);
                  return;
                }
                const idx = Math.min(
                  daily.length - 1,
                  Math.max(0, Math.floor(relX / barSlot)),
                );
                setHoveredIdx(idx);
              }}
              onClick={() => {
                if (hoveredIdx !== null) {
                  setPinnedIdx((cur) => (cur === hoveredIdx ? null : hoveredIdx));
                }
              }}
            >
              <svg
                className="history-svg-crisp"
                width={chartW}
                height={chartH}
                viewBox={`0 0 ${chartW} ${chartH}`}
              >
                {memoChartLayers}
                {/* Lightweight Hover/Pinned Crosshair Overlay (Does NOT rebuild base bars!) */}
                {activeHoverCoord && (
                  <g className="chart-hover-overlay" pointerEvents="none">
                    <rect
                      x={activeHoverCoord.slotX}
                      y={padT}
                      width={barSlot}
                      height={innerH}
                      rx="6"
                      fill="var(--color-accent)"
                      fillOpacity="0.09"
                    />
                    <line
                      x1={activeHoverCoord.cx}
                      x2={activeHoverCoord.cx}
                      y1={padT}
                      y2={padT + innerH}
                      stroke="var(--color-accent)"
                      strokeOpacity="0.55"
                      strokeWidth="1.1"
                      strokeDasharray="3 3"
                    />
                    {activeHoverCoord.cy !== null && (
                      <>
                        <circle
                          cx={activeHoverCoord.cx}
                          cy={activeHoverCoord.cy}
                          r="7"
                          fill="var(--color-accent)"
                          fillOpacity="0.24"
                        />
                        <circle
                          cx={activeHoverCoord.cx}
                          cy={activeHoverCoord.cy}
                          r="3.6"
                          fill="var(--color-accent)"
                        />
                      </>
                    )}
                  </g>
                )}
              </svg>

              {/* Floating Liquid Glass Tooltip (Smart Edge-Avoiding) */}
              {activeDay && activeIdx !== null && (() => {
                const ratio = (activeIdx + 0.5) / Math.max(1, daily.length);
                const flipLeft = ratio > 0.56;
                const posStyle = flipLeft
                  ? { right: `${Math.max(4, Math.min(64, (1 - ratio) * 100 + 3))}%` }
                  : { left: `${Math.max(4, Math.min(64, ratio * 100 + 3))}%` };
                return (
                  <div
                    className="history-tooltip glass-chrome num"
                    style={posStyle}
                  >
                    <strong>
                      {activeDay.date.replace(/-/g, "/")}（{activeDay.weekday}）
                    </strong>
                    <div className="ht-grid">
                      <span className="muted">{t("输出", "Output")}</span>
                      <span>{formatTokens(activeDay.outputTokens)}</span>
                      <span className="muted">{t("输入（含缓存）", "Input")}</span>
                      <span>{formatTokens(activeDay.inputTokens)}</span>
                      <span className="muted">{t("请求", "Calls")}</span>
                      <span>{activeDay.requests}</span>
                      <span className="muted">{t("平均输出", "Avg speed")}</span>
                      <span>
                        {activeDay.avgTokPerSec
                          ? `≈${activeDay.avgTokPerSec} tok/s`
                          : "—"}
                      </span>
                      <span className="muted">{t("费用估值", "API Est.")}</span>
                      <span>
                        {activeDay.unpricedRequests > 0 ? "≥" : "≈"}US
                        {formatUsd(activeDay.apiEstimatedUsd)}
                      </span>
                    </div>
                    {activeDay.topModels.length > 0 && (
                      <div className="ht-models">
                        <small className="muted">{t("主要模型", "Top models")}</small>
                        {activeDay.topModels.map((m) => (
                          <div key={m.model} className="ht-model-row">
                            <span className="ht-mname" title={m.model}>
                              {m.model}
                            </span>
                            <span>
                              {m.sharePct}% ·{" "}
                              {m.apiEstimatedUsd !== null &&
                              m.apiEstimatedUsd !== undefined
                                ? `≈US${formatUsd(m.apiEstimatedUsd)}`
                                : t("价格未知", "Unpriced")}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>
          </div>

          {/* 2-Column Visual Analytics Bento: 1:1 Synced Activity Heatmap + Interactive Model Donut */}
          <div className="history-visual-bento">
            {/* Left: Activity Intensity Heatmap (1:1 synced with filtered `daily`) */}
            <section className="glass-card history-heatmap-card">
              <div className="panel-head">
                <div>
                  <h3>{t("每日活跃热力图", "Daily Activity Heatmap")}</h3>
                  <small className="muted">
                    {t(
                      "与上方主图 1:1 联动 · 悬停或点击高亮对应日期",
                      "1:1 synced with chart above · hover or click to highlight day",
                    )}
                  </small>
                </div>
                <div className="heatmap-legend muted">
                  <span>{t("少", "Less")}</span>
                  <i className="hm-swatch hm-lv-0" />
                  <i className="hm-swatch hm-lv-1" />
                  <i className="hm-swatch hm-lv-2" />
                  <i className="hm-swatch hm-lv-3" />
                  <span>{t("多", "More")}</span>
                </div>
              </div>

              <div
                className="heatmap-grid"
                role="grid"
                aria-label={t("每日活跃热力图", "Daily Activity Heatmap")}
              >
                {daily.map((d, idx) => {
                  const ratio =
                    d.outputTokens > 0
                      ? d.outputTokens / heatmapStats.maxOut
                      : 0;
                  const lv =
                    d.outputTokens === 0 && d.requests === 0
                      ? 0
                      : ratio < 0.28
                        ? 1
                        : ratio < 0.65
                          ? 2
                          : 3;
                  const isActive = activeIdx === idx;
                  return (
                    <button
                      key={d.date}
                      type="button"
                      className={`hm-cell hm-lv-${lv} ${isActive ? "hm-active" : ""}`}
                      aria-label={`${d.date} · ${formatTokens(d.outputTokens)}`}
                      title={`${d.date} (${d.weekday}) · ${t("输出", "Out")} ${formatTokens(d.outputTokens)} · ${d.requests} ${t("请求", "calls")}`}
                      onMouseEnter={() => setHoveredIdx(idx)}
                      onMouseLeave={() => setHoveredIdx(null)}
                      onClick={() =>
                        setPinnedIdx((cur) => (cur === idx ? null : idx))
                      }
                    />
                  );
                })}
              </div>

              <div className="bento-foot num muted">
                <span>
                  {t("最长连续活跃", "Best streak")}:{" "}
                  <strong>
                    {heatmapStats.bestStreak} {t("天", "days")}
                  </strong>
                </span>
                <span>
                  {t("最高产出日", "Peak output")}:{" "}
                  <strong>
                    {heatmapStats.peakDay
                      ? `${heatmapStats.peakDay.label} (${formatTokens(heatmapStats.peakDay.outputTokens)})`
                      : "—"}
                  </strong>
                </span>
              </div>
            </section>

            {/* Right: Interactive Model Share Donut */}
            <section className="glass-card history-donut-card">
              <div className="panel-head">
                <div>
                  <h3>{t("模型消耗占比", "Model Output Share")}</h3>
                  <small className="muted">
                    {t("悬停色段或图例查看详情", "Hover slice or legend for details")}
                  </small>
                </div>
                <span className="muted num">
                  {report.models.length} {t("模型", "models")}
                </span>
              </div>

              {modelSlices.length === 0 ? (
                <p className="empty">
                  {t("当前筛选下暂无模型消耗记录", "No model usage in this filter")}
                </p>
              ) : (
                <div className="model-donut-body">
                  <div className="model-donut-wrap">
                    <svg
                      viewBox="0 0 132 132"
                      className="model-donut-svg"
                      aria-label={t("模型占比环形图", "Model share donut chart")}
                    >
                      {(() => {
                        const circ = 2 * Math.PI * 48;
                        let offset = 0;
                        return modelSlices.map((m, idx) => {
                          const dash = Math.max(
                            2,
                            (m.sharePct / 100) * circ - 2.5,
                          );
                          const currentOffset = offset;
                          offset += (m.sharePct / 100) * circ;
                          return (
                            <circle
                              key={m.name}
                              cx="66"
                              cy="66"
                              r="48"
                              fill="none"
                              stroke={m.color}
                              strokeWidth={hoveredModelIdx === idx ? "18" : "15"}
                              strokeDasharray={`${dash.toFixed(1)} ${circ.toFixed(1)}`}
                              strokeDashoffset={(-currentOffset).toFixed(1)}
                              opacity={
                                hoveredModelIdx === null ||
                                hoveredModelIdx === idx
                                  ? 1
                                  : 0.42
                              }
                              style={{ cursor: "pointer", transition: "opacity 140ms, stroke-width 140ms" }}
                              onMouseEnter={() => setHoveredModelIdx(idx)}
                              onMouseLeave={() => setHoveredModelIdx(null)}
                            />
                          );
                        });
                      })()}
                    </svg>
                    <div className="ring-center num">
                      {focusedModel ? (
                        <>
                          <strong>{focusedModel.sharePct.toFixed(1)}%</strong>
                          <small className="muted">
                            {formatTokens(focusedModel.outputTokens)}
                          </small>
                        </>
                      ) : (
                        <>
                          <strong>{formatTokens(report.totalOutputTokens)}</strong>
                          <small className="muted">{t("总输出", "Output")}</small>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="model-donut-legend num">
                    {modelSlices.map((m, idx) => {
                      const cPct =
                        m.inputTokens > 0
                          ? Math.round((m.cacheReadTokens / m.inputTokens) * 100)
                          : 0;
                      return (
                        <div
                          key={m.name}
                          className={`model-legend-row ${hoveredModelIdx === idx ? "active" : ""}`}
                          onMouseEnter={() => setHoveredModelIdx(idx)}
                          onMouseLeave={() => setHoveredModelIdx(null)}
                        >
                          <span className="legend-dot-row min-w-0">
                            <i
                              className="dot"
                              style={{ backgroundColor: m.color }}
                            />
                            <span className="ht-mname" title={m.name}>
                              {m.name}
                            </span>
                          </span>
                          <span className="muted">
                            {m.sharePct.toFixed(0)}% · {t("缓", "C")} {cPct}%
                            {m.apiEstimatedUsd != null
                              ? ` · ≈${formatUsd(m.apiEstimatedUsd)}`
                              : ""}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>
          </div>

          {/* Bottom Reasoning Intensity & Models Breakdown Table */}
          <div className="glass-card history-bottom-card">
            <div className="panel-head">
              <div className="row">
                <h3>{t("推理强度与模型分布", "Reasoning Effort & Models")}</h3>
                <div className="segmented">
                  <Button
                    aria-pressed={bottomTab === "effort"}
                    onClick={() => setBottomTab("effort")}
                  >
                    {t("推理强度", "Reasoning Effort")}
                  </Button>
                  <Button
                    aria-pressed={bottomTab === "models"}
                    onClick={() => setBottomTab("models")}
                  >
                    {t("模型明细", "Models")} ({report.models.length})
                  </Button>
                </div>
              </div>
              <Button variant="text" onClick={exportModelsCsv}>
                <Icon name="download" />
                {t("导出模型 CSV", "Export Models CSV")}
              </Button>
            </div>

            {bottomTab === "effort" ? (
              <div className="effort-table num">
                <div className="effort-head muted">
                  <span>{t("强度档位", "Tier")}</span>
                  <span>{t("占比分布", "Distribution")}</span>
                  <span className="right">{t("占比", "Share")}</span>
                  <span className="right">{t("请求", "Calls")}</span>
                  <span className="right">{t("输出", "Output")}</span>
                  <span className="right">{t("平均输出", "Avg Speed")}</span>
                </div>
                {report.efforts.map((row) => (
                  <div key={row.level} className="effort-row">
                    <div className="effort-label">
                      <EffortSignalBars level={row.level} />
                      <span>{row.label}</span>
                    </div>
                    <div className="effort-bar-track">
                      <div
                        className={`effort-bar-fill effort-fill-${row.level}`}
                        style={{
                          width: `${Math.max(row.sharePct > 0 ? 1.5 : 0, row.sharePct)}%`,
                        }}
                      />
                    </div>
                    <span className="right muted">{row.sharePct.toFixed(0)}%</span>
                    <span className="right">{row.requests.toLocaleString()}</span>
                    <span className="right">{formatTokens(row.outputTokens)}</span>
                    <span className="right muted">
                      {row.avgTokPerSec ? `≈${Math.round(row.avgTokPerSec)} tok/s` : "—"}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="effort-table num">
                <div className="effort-head muted">
                  <span>{t("模型", "Model")}</span>
                  <span>{t("来源", "Sources")}</span>
                  <span className="right">{t("请求", "Calls")}</span>
                  <span className="right">{t("输出", "Output")}</span>
                  <span className="right">{t("缓存命中", "Cache Hit")}</span>
                  <span className="right">{t("API 估值", "API Est.")}</span>
                </div>
                {report.models.map((m) => {
                  const cachePct =
                    m.inputTokens > 0
                      ? Math.round((m.cacheReadTokens / m.inputTokens) * 100)
                      : 0;
                  return (
                    <div key={m.model} className="effort-row">
                      <strong className="ht-mname" title={m.model}>
                        {m.model}
                      </strong>
                      <span className="muted">
                        {m.providers
                          .map((p) => providerNames[p as Provider] || p)
                          .join(" · ")}
                      </span>
                      <span className="right">{m.requests.toLocaleString()}</span>
                      <span className="right">{formatTokens(m.outputTokens)}</span>
                      <span className="right muted">{cachePct}%</span>
                      <span className="right">
                        {m.apiEstimatedUsd !== null &&
                        m.apiEstimatedUsd !== undefined
                          ? `≈US${formatUsd(m.apiEstimatedUsd)}`
                          : t("价格未知", "Unpriced")}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="history-footer muted">
              <span>
                {report.unpricedRequests > 0
                  ? t(
                      `${report.unpricedRequests} 条请求的模型价格未知，未计入费用估值`,
                      `${report.unpricedRequests} requests had unknown pricing and were excluded from cost`,
                    )
                  : t("全部计费模型已按公开单价折算", "All priced models estimated")}
              </span>
              <span>
                🔒{" "}
                {t(
                  "仅保留本机汇总与各模型每日统计，绝不上传请求或对话内容",
                  "Local daily rollups only; prompts and conversations are never uploaded",
                )}
              </span>
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
}
