import { useContext, useMemo, useState } from "react";
import { Button } from "./components/ui";
import { CurrentLive, formatLiveRate, measuredRate } from "./liveTelemetry";
import { GlassSpeedDial, LiveSpeedChart } from "./components/LiveCharts";
import { Icon } from "./components/Icon";
import type { VaultTarget } from "./App";
import {
  formatTokens,
  formatUsd,
  provenanceLabel,
  providerColors,
  providerNames,
  type Gateway,
  type Language,
  type Provider,
  type SessionTelemetryDetail,
  type SessionTelemetrySummary,
  type TelemetrySnapshot,
} from "./types";

export function CockpitView({
  lang,
  api,
  snapshot,
  loading,
  error,
  detail,
  detailLoading,
  onRefresh,
  onSelectSession,
  onCloseDetail,
  onOpenTranscript,
  onNavigateToVault,
  onToggleHud,
  onOpenSettings,
}: {
  lang: Language;
  api: Gateway;
  snapshot: TelemetrySnapshot | null;
  loading: boolean;
  error: string;
  detail: SessionTelemetryDetail | null;
  detailLoading: boolean;
  onRefresh: () => void;
  onSelectSession: (session: SessionTelemetrySummary) => void;
  onCloseDetail: () => void;
  onOpenTranscript: (session: SessionTelemetrySummary) => void;
  onNavigateToVault: (target: VaultTarget) => void;
  onToggleHud: () => void;
  onOpenSettings: () => void;
}) {
  const t = (zh: string, en: string) => (lang === "zh" ? zh : en);
  const [providerFilter, setProviderFilter] = useState<string>("all");
  const [showAllSessions, setShowAllSessions] = useState(false);
  const [detailTab, setDetailTab] = useState<"calls" | "tools">("calls");

  const filteredSessions = useMemo(() => {
    if (!snapshot) return [];
    if (providerFilter === "all") return snapshot.sessions;
    return snapshot.sessions.filter((s) => s.provider === providerFilter);
  }, [snapshot, providerFilter]);

  const displayedSessions = useMemo(
    () => (showAllSessions ? filteredSessions : filteredSessions.slice(0, 8)),
    [filteredSessions, showAllSessions],
  );

  // Single-source-of-truth auditable numbers for the Concentric Token & Cache Ring
  const ringMetrics = useMemo(() => {
    if (!snapshot) return null;
    const totalIn = snapshot.totalInputTokens;
    const totalOut = snapshot.totalOutputTokens;
    const totalAll = totalIn + totalOut;
    const cacheRead = Math.min(totalIn, snapshot.totalCacheReadTokens);
    const cachePct = totalIn > 0 ? (cacheRead / totalIn) * 100 : null;
    const inRatio = totalAll > 0 ? totalIn / totalAll : 0;
    const outRatio = totalAll > 0 ? totalOut / totalAll : 0;
    const outerCirc = 2 * Math.PI * 46;
    const innerCirc = 2 * Math.PI * 33;
    return {
      totalIn,
      totalOut,
      totalAll,
      cacheRead,
      cachePct,
      outerCirc,
      innerCirc,
      inDash: inRatio * outerCirc,
      outDash: outRatio * outerCirc,
      cacheDash: cachePct !== null ? (cachePct / 100) * innerCirc : 0,
    };
  }, [snapshot]);

  // Single-source-of-truth Harness share ribbon
  const harnessShares = useMemo(() => {
    if (!snapshot) return [];
    const items = snapshot.providerRollups
      .map((r) => ({
        ...r,
        totalTokens: r.inputTokens + r.outputTokens,
      }))
      .filter((r) => r.totalTokens > 0)
      .sort((a, b) => b.totalTokens - a.totalTokens);
    const grand = items.reduce((sum, x) => sum + x.totalTokens, 0);
    return items.map((x) => ({
      ...x,
      sharePct: grand > 0 ? (x.totalTokens / grand) * 100 : 0,
    }));
  }, [snapshot]);

  const topProjects = useMemo(
    () => (snapshot?.projectAttributions || []).slice(0, 5),
    [snapshot],
  );
  const maxProjectTokens = useMemo(
    () => Math.max(...topProjects.map((p) => p.totalTokens), 1),
    [topProjects],
  );
  const maxSessionTokens = useMemo(
    () =>
      Math.max(
        ...displayedSessions.map((s) => s.inputTokens + s.outputTokens),
        1,
      ),
    [displayedSessions],
  );

  if (loading && !snapshot) {
    return (
      <section className="cockpit-page">
        <LiveHero
          api={api}
          snapshot={null}
          lang={lang}
          onNavigateToVault={onNavigateToVault}
          onSelectSession={onSelectSession}
          onToggleHud={onToggleHud}
          onRefresh={onRefresh}
        />
        <div className="empty" role="status">
          {t("正在汇总本机各 Harness 实测用量…", "Aggregating local harness telemetry…")}
        </div>
      </section>
    );
  }

  if (error && !snapshot) {
    return (
      <section className="cockpit-page">
        <div className="empty error" role="alert">
          <strong>{t("遥测读取失败", "Could not load telemetry")}</strong>
          <p>{error}</p>
          <Button onClick={onRefresh}>{t("重试", "Retry")}</Button>
        </div>
      </section>
    );
  }

  if (!snapshot || !ringMetrics) return null;

  const scannedCount = snapshot.scannedSessions ?? snapshot.sessions.length;
  const scopeNote =
    snapshot.scanScopeNote ||
    t(
      `基于近期扫描的 ${scannedCount} 条会话汇总（全历史请看用量历史）`,
      `Aggregated from ${scannedCount} recently scanned sessions (see Usage History for all-time)`,
    );
  const measuredQuotas = snapshot.subscriptionQuotas.filter(
    (q) => q.usedPercent !== null && q.usedPercent !== undefined,
  );
  const missingQuotas = snapshot.subscriptionQuotas.filter(
    (q) => q.usedPercent === null || q.usedPercent === undefined,
  );

  return (
    <section className="cockpit-page">
      {/* Layer 1: Dual-Glass Live Telemetry Hero */}
      <LiveHero
        api={api}
        snapshot={snapshot}
        lang={lang}
        onNavigateToVault={onNavigateToVault}
        onSelectSession={onSelectSession}
        onToggleHud={onToggleHud}
        onRefresh={onRefresh}
      />

      {!snapshot.telemetryEnabled && (
        <div className="info-banner">
          <Icon name="shield" />
          <span>
            {t(
              "本地用量监控已关闭。你可以在「隐私与外观」中独立开启用量监控，而无需开启正文全文索引。",
              "Local usage telemetry is disabled. Enable it independently of content indexing in Privacy & Glass.",
            )}
          </span>
          <Button onClick={onOpenSettings}>{t("前往设置", "Open Settings")}</Button>
        </div>
      )}

      {/* Layer 2: 3 Visual-First Telemetry Bento Cards (Auditable Single-Source Geometry) */}
      <div className="cockpit-visual-bento">
        {/* Card A: Concentric Token & Cache Hit Ring */}
        <article className="panel-card visual-bento-card">
          <div className="panel-head">
            <h3>{t("近期 Token 构成与缓存", "Recent Tokens & Cache")}</h3>
            <span className="prov-tag" title={scopeNote}>
              <i
                className={`prov-dot prov-dot-${snapshot.totalModelCalls > 0 ? "measured" : "unavailable"}`}
              />
              {t(`近期 ${scannedCount} 会话`, `${scannedCount} scanned`)} ⓘ
            </span>
          </div>

          <div className="donut-card-body">
            <div className="concentric-ring-wrap">
              <svg
                viewBox="0 0 116 116"
                className="concentric-ring-svg"
                aria-label={t("Token 构成与缓存命中环图", "Token and cache hit ring")}
              >
                {/* Outer Ring Track */}
                <circle
                  cx="58"
                  cy="58"
                  r="46"
                  fill="none"
                  stroke="currentColor"
                  strokeOpacity="0.1"
                  strokeWidth="9"
                />
                {ringMetrics.totalAll > 0 && (
                  <>
                    <circle
                      cx="58"
                      cy="58"
                      r="46"
                      fill="none"
                      stroke="#3b82f6"
                      strokeWidth="9"
                      strokeLinecap="round"
                      strokeDasharray={`${Math.max(0, ringMetrics.inDash - 2).toFixed(1)} ${ringMetrics.outerCirc.toFixed(1)}`}
                    />
                    <circle
                      cx="58"
                      cy="58"
                      r="46"
                      fill="none"
                      stroke="#10b981"
                      strokeWidth="9"
                      strokeLinecap="round"
                      strokeDasharray={`${Math.max(2, ringMetrics.outDash).toFixed(1)} ${ringMetrics.outerCirc.toFixed(1)}`}
                      strokeDashoffset={(-ringMetrics.inDash).toFixed(1)}
                    />
                  </>
                )}
                {/* Inner Ring: Exact Cache Hit Ratio */}
                <circle
                  cx="58"
                  cy="58"
                  r="33"
                  fill="none"
                  stroke="currentColor"
                  strokeOpacity="0.09"
                  strokeWidth="7.5"
                />
                {ringMetrics.cachePct !== null && (
                  <circle
                    cx="58"
                    cy="58"
                    r="33"
                    fill="none"
                    stroke="#8b5cf6"
                    strokeWidth="7.5"
                    strokeLinecap="round"
                    strokeDasharray={`${ringMetrics.cacheDash.toFixed(1)} ${ringMetrics.innerCirc.toFixed(1)}`}
                  />
                )}
              </svg>
              <div className="ring-center num">
                <strong>
                  {ringMetrics.cachePct !== null
                    ? `${ringMetrics.cachePct.toFixed(1)}%`
                    : "—"}
                </strong>
                <small className="muted">{t("缓存命中", "Cache")}</small>
              </div>
            </div>

            <div className="donut-metrics num">
              <div>
                <small className="muted">{t("扫描范围总消耗", "Scanned Total")}</small>
                <div className="kpi-value">{formatTokens(ringMetrics.totalAll)}</div>
              </div>
              <div className="donut-legend-grid">
                <span className="legend-dot-row">
                  <i className="dot" style={{ backgroundColor: "#3b82f6" }} />
                  {t("入", "In")} {formatTokens(ringMetrics.totalIn)}
                </span>
                <span className="legend-dot-row">
                  <i className="dot" style={{ backgroundColor: "#10b981" }} />
                  {t("出", "Out")} {formatTokens(ringMetrics.totalOut)}
                </span>
                <span className="legend-dot-row">
                  <i className="dot" style={{ backgroundColor: "#8b5cf6" }} />
                  {t("缓存", "Cache")} {formatTokens(ringMetrics.cacheRead)}
                </span>
                <span
                  className="legend-dot-row api-est-inline"
                  title={t(
                    "按公开 API 单价折算；订阅制额度见右侧独立仪表",
                    "Estimated from public API list prices; subscription quotas shown separately",
                  )}
                >
                  {t("API 折算金额", "API Est.")}{" "}
                  <strong>
                    {snapshot.totalApiEstimatedUsd != null &&
                    snapshot.costProvenance === "estimated"
                      ? "≈"
                      : ""}
                    {formatUsd(snapshot.totalApiEstimatedUsd)}
                  </strong>
                </span>
              </div>
            </div>
          </div>

          <div className="bento-foot num muted">
            <span>
              {snapshot.totalModelCalls} {t("次模型响应", "model calls")}
            </span>
            <span>
              {snapshot.totalToolCalls} {t("次工具调用", "tool calls")}
            </span>
          </div>
        </article>

        {/* Card B: Harness Share Ribbon + Circular Subscription Quota Gauges */}
        <article className="panel-card visual-bento-card">
          <div className="panel-head">
            <h3>{t("多源占比 & 订阅额度（独立于 API 估算）", "Harness Share & Subscription Quotas")}</h3>
            <span className="prov-tag num">
              <i className="prov-dot prov-dot-measured" />
              {snapshot.harnesses.filter((h) => h.detected).length} /{" "}
              {snapshot.harnesses.length}
            </span>
          </div>

          {/* Segmented Proportional Harness Ribbon */}
          <div className="ribbon-block">
            <div className="ribbon-track" aria-label={t("各来源 Token 占比条", "Harness token share bar")}>
              {harnessShares.length === 0 ? (
                <div className="ribbon-empty" />
              ) : (
                harnessShares.map((h) => (
                  <div
                    key={h.provider}
                    className="ribbon-seg"
                    style={{
                      width: `${Math.max(3, h.sharePct)}%`,
                      backgroundColor:
                        providerColors[h.provider as Provider] || "#6366f1",
                    }}
                    title={`${providerNames[h.provider as Provider] || h.provider}: ${h.sharePct.toFixed(1)}% · ${formatTokens(h.totalTokens)}${h.apiEstimatedUsd != null ? ` · ≈${formatUsd(h.apiEstimatedUsd)}` : ""}`}
                  />
                ))
              )}
            </div>
            <div className="ribbon-legend num">
              {harnessShares.slice(0, 4).map((h) => (
                <span key={h.provider} className="legend-dot-row">
                  <i
                    className="dot"
                    style={{
                      backgroundColor:
                        providerColors[h.provider as Provider] || "#6366f1",
                    }}
                  />
                  <span>{providerNames[h.provider as Provider] || h.provider}</span>
                  <strong className="muted">{h.sharePct.toFixed(0)}%</strong>
                </span>
              ))}
            </div>
          </div>

          {/* Circular Mini Arc Gauges for Subscription Quotas */}
          <div className="quota-arcs-grid">
            {measuredQuotas.map((q, idx) => {
              const pct = Math.min(100, Math.max(0, q.usedPercent ?? 0));
              const circ = 2 * Math.PI * 17;
              const dash = (pct / 100) * circ;
              const color =
                providerColors[q.provider as Provider] || "var(--color-accent)";
              return (
                <div
                  key={idx}
                  className="quota-arc-tile"
                  title={`${q.sourceLabel} · ${q.windowLabel}${q.resetsAt ? ` · 重置于 ${q.resetsAt}` : ""} · ${q.note}`}
                >
                  <svg viewBox="0 0 44 44" className="quota-arc-svg">
                    <circle
                      cx="22"
                      cy="22"
                      r="17"
                      fill="none"
                      stroke="currentColor"
                      strokeOpacity="0.12"
                      strokeWidth="4.5"
                    />
                    <circle
                      cx="22"
                      cy="22"
                      r="17"
                      fill="none"
                      stroke={color}
                      strokeWidth="4.5"
                      strokeLinecap="round"
                      strokeDasharray={`${dash.toFixed(1)} ${circ.toFixed(1)}`}
                    />
                  </svg>
                  <div className="quota-arc-copy num">
                    <strong>{pct.toFixed(0)}%</strong>
                    <small className="muted">
                      {providerNames[q.provider as Provider] || q.sourceLabel} ·{" "}
                      {q.windowLabel}
                    </small>
                  </div>
                </div>
              );
            })}

            {missingQuotas.map((q, idx) => (
              <button
                key={`miss-${idx}`}
                type="button"
                className="quota-arc-tile quota-arc-missing"
                title={q.note}
                onClick={onOpenSettings}
              >
                <span className="quota-arc-empty">—</span>
                <div className="quota-arc-copy">
                  <strong>{q.sourceLabel}</strong>
                  <small className="accent-text">
                    {t("+ 配置状态栏额度", "+ Bind statusline")}
                  </small>
                </div>
              </button>
            ))}
          </div>
        </article>

        {/* Card C: Top 5 Projects Multi-Harness Stacked Horizontal Bars */}
        <article className="panel-card visual-bento-card">
          <div className="panel-head">
            <h3>{t("项目消耗排行（按工作区）", "Top Projects by Usage")}</h3>
            <small className="muted">{t("点击直达项目", "Click to open")}</small>
          </div>
          {topProjects.length === 0 ? (
            <p className="muted">
              {t("暂无项目级统计数据", "No project telemetry yet")}
            </p>
          ) : (
            <div className="project-bars-list num">
              {topProjects.map((p, idx) => {
                const widthPct = Math.max(
                  6,
                  (p.totalTokens / maxProjectTokens) * 100,
                );
                const segments = p.providerTokens
                  ? Object.entries(p.providerTokens)
                      .filter(([, tok]) => tok > 0)
                      .sort((a, b) => b[1] - a[1])
                  : p.providers.map((prov) => [prov, p.totalTokens / Math.max(1, p.providers.length)] as const);
                const segSum = segments.reduce((s, [, tok]) => s + tok, 0) || 1;
                return (
                  <button
                    key={idx}
                    type="button"
                    className="project-bar-row"
                    title={`${p.projectPath || p.projectTitle} · ${p.sessionCount} ${t("会话", "sessions")} · ${p.modelCalls} ${t("次响应", "calls")}`}
                    onClick={() =>
                      onNavigateToVault({
                        projectPath: p.projectPath,
                        projectTitle: p.projectTitle,
                      })
                    }
                  >
                    <div className="project-bar-head">
                      <strong className="project-bar-name">{p.projectTitle}</strong>
                      <span className="muted">
                        {formatTokens(p.totalTokens)} ·{" "}
                        {p.apiEstimatedUsd != null ? `≈${formatUsd(p.apiEstimatedUsd)}` : "—"}
                      </span>
                    </div>
                    <div className="project-bar-track">
                      <div
                        className="project-bar-fill-wrap"
                        style={{ width: `${widthPct}%` }}
                      >
                        {segments.map(([prov, tok]) => (
                          <div
                            key={prov}
                            className="project-bar-seg"
                            style={{
                              width: `${(tok / segSum) * 100}%`,
                              backgroundColor:
                                providerColors[prov as Provider] || "#6366f1",
                            }}
                          />
                        ))}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
          <div className="bento-foot muted">
            <span>{snapshot.deduplicationNotes[0] || ""}</span>
          </div>
        </article>
      </div>

      {/* Layer 3: Concise Recent Activity Pulse (Top 8 + Side Detail Inspector) */}
      <div className={`cockpit-sessions-wrap ${detail ? "has-detail" : ""}`}>
        <section className="panel-card sessions-telemetry-card">
          <div className="panel-head">
            <div className="row" style={{ flexWrap: "wrap" }}>
              <h3>
                {t("最近活跃脉冲", "Recent Activity Pulse")} ({filteredSessions.length})
              </h3>
              <div className="filter-pills">
                <button
                  type="button"
                  className={providerFilter === "all" ? "pill active" : "pill"}
                  onClick={() => setProviderFilter("all")}
                >
                  {t("全部", "All")}
                </button>
                {snapshot.providerRollups.map((pr) => (
                  <button
                    key={pr.provider}
                    type="button"
                    className={
                      providerFilter === pr.provider ? "pill active" : "pill"
                    }
                    onClick={() => setProviderFilter(pr.provider)}
                  >
                    <i
                      className="dot"
                      style={{
                        backgroundColor:
                          providerColors[pr.provider as Provider] || "#6366f1",
                      }}
                    />
                    {providerNames[pr.provider as Provider] || pr.provider} (
                    {pr.sessionCount})
                  </button>
                ))}
              </div>
            </div>
            <Button
              variant="text"
              onClick={() => onNavigateToVault({})}
            >
              {t("查看全部对话 →", "All conversations →")}
            </Button>
          </div>

          {displayedSessions.length === 0 ? (
            <p className="empty">
              {t("当前筛选下暂无会话用量记录", "No session records for this filter")}
            </p>
          ) : (
            <>
              <div className="telemetry-session-list">
                {displayedSessions.map((s) => {
                  const selected =
                    detail?.summary.provider === s.provider &&
                    detail?.summary.sessionId === s.sessionId;
                  const sTotal = s.inputTokens + s.outputTokens;
                  const barPct = Math.max(4, (sTotal / maxSessionTokens) * 100);
                  return (
                    <div
                      key={`${s.provider}:${s.sessionId}`}
                      className={`telemetry-session-row pulse-row ${selected ? "selected" : ""}`}
                    >
                      <button
                        type="button"
                        className="pulse-main-btn"
                        onClick={() => onSelectSession(s)}
                      >
                        <div className="ts-left">
                          <div className="ts-title-row">
                            <span className="source-badge">
                              <i
                                className="dot"
                                style={{
                                  backgroundColor: providerColors[s.provider],
                                }}
                              />
                              {providerNames[s.provider]}
                            </span>
                            {s.activeRecently && (
                              <span className="live-chip">
                                {t("近期活跃", "Recent")}
                              </span>
                            )}
                            <strong className="ts-title" title={s.title}>
                              {s.title}
                            </strong>
                          </div>
                          <small className="muted">
                            {s.projectTitle}
                            {s.model ? ` · ${s.model}` : ""} · {s.updatedAt} ·{" "}
                            {s.modelCalls} {t("次模型响应", "calls")} (
                            {s.visibleReplies} {t("可见回复", "visible")}) ·{" "}
                            {s.toolCallCount} {t("次工具", "tools")}
                          </small>
                        </div>
                        <div className="pulse-intensity" aria-hidden="true">
                          <div
                            className="pulse-intensity-fill"
                            style={{
                              width: `${barPct}%`,
                              backgroundColor: providerColors[s.provider],
                            }}
                          />
                        </div>
                        <div className="ts-right num">
                          <strong>{formatTokens(sTotal)}</strong>
                          <div className="ts-sub">
                            {s.avgTokPerSec !== null &&
                            s.avgTokPerSec !== undefined ? (
                              <span className="prov-tag">
                                <i
                                  className={`prov-dot prov-dot-${s.speedProvenance}`}
                                />
                                {s.speedProvenance === "estimated" ? "≈" : ""}
                                {s.avgTokPerSec.toFixed(1)} tok/s
                              </span>
                            ) : (
                              <span
                                className="muted ts-na"
                                title={t(
                                  "缺少逐段输出时间，速率暂无数据",
                                  "Speed unavailable",
                                )}
                              >
                                —
                              </span>
                            )}
                            <span className="ts-cost">
                              {s.apiEstimatedUsd != null &&
                              s.costProvenance === "estimated"
                                ? "≈"
                                : ""}
                              {formatUsd(s.apiEstimatedUsd)}
                            </span>
                          </div>
                        </div>
                      </button>
                      <Button
                        variant="text"
                        className="pulse-open-btn"
                        title={t("直接打开原文对话", "Open transcript")}
                        onClick={() => onOpenTranscript(s)}
                      >
                        {t("原文", "Read")}
                      </Button>
                    </div>
                  );
                })}
              </div>
              {filteredSessions.length > 8 && (
                <Button
                  variant="text"
                  onClick={() => setShowAllSessions((v) => !v)}
                  style={{ alignSelf: "flex-start" }}
                >
                  {showAllSessions
                    ? t("收起至前 8 条 ∧", "Show top 8 ∧")
                    : t(
                        `展开全部 ${filteredSessions.length} 条近期记录 ∨`,
                        `Show all ${filteredSessions.length} recent sessions ∨`,
                      )}
                </Button>
              )}
            </>
          )}
        </section>

        {(detail || detailLoading) && (
          <aside className="panel-card detail-inspector">
            {detailLoading && !detail ? (
              <div className="empty">
                {t("正在加载会话用量与工具明细…", "Loading telemetry details…")}
              </div>
            ) : detail ? (
              <>
                <div className="inspector-head">
                  <div>
                    <span className="source-badge">
                      <i
                        className="dot"
                        style={{
                          backgroundColor:
                            providerColors[detail.summary.provider],
                        }}
                      />
                      {providerNames[detail.summary.provider]} ·{" "}
                      {detail.summary.sourceOrigin}
                    </span>
                    <h3 title={detail.summary.title}>{detail.summary.title}</h3>
                  </div>
                  <Button variant="text" onClick={onCloseDetail}>
                    ✕
                  </Button>
                </div>

                <div className="inspector-actions">
                  <Button
                    variant="primary"
                    onClick={() => onOpenTranscript(detail.summary)}
                  >
                    <Icon name="external" />
                    {t("打开原文对话", "Open Transcript")}
                  </Button>
                  <Button
                    onClick={() =>
                      onNavigateToVault({
                        projectPath: detail.summary.projectPath,
                        projectTitle: detail.summary.projectTitle,
                        provider: detail.summary.provider,
                        sessionId: detail.summary.sessionId,
                      })
                    }
                  >
                    <Icon name="folder" />
                    {t("在全部对话中定位", "Locate in Vault")}
                  </Button>
                </div>

                <div className="inspector-metrics num">
                  <div>
                    <span className="muted">
                      {t("输入 / 输出", "In / Out")} (
                      {provenanceLabel(detail.summary.tokenProvenance, lang)})
                    </span>
                    <strong>
                      {formatTokens(detail.summary.inputTokens)} /{" "}
                      {formatTokens(detail.summary.outputTokens)}
                    </strong>
                  </div>
                  <div>
                    <span className="muted">{t("缓存读取", "Cache Read")}</span>
                    <strong>{formatTokens(detail.summary.cacheReadTokens)}</strong>
                  </div>
                  <div>
                    <span className="muted">
                      {t("API 估算", "API Est.")} (
                      {provenanceLabel(detail.summary.costProvenance, lang)})
                    </span>
                    <strong>{formatUsd(detail.summary.apiEstimatedUsd)}</strong>
                  </div>
                  <div>
                    <span className="muted">
                      TTFT (
                      {provenanceLabel(detail.summary.ttftProvenance, lang)})
                    </span>
                    <strong>
                      {detail.summary.ttftMs !== null &&
                      detail.summary.ttftMs !== undefined
                        ? `${detail.summary.ttftMs} ms`
                        : t("暂无数据", "Unavailable")}
                    </strong>
                  </div>
                </div>

                {detail.summary.notes.length > 0 && (
                  <div className="inspector-notes">
                    {detail.summary.notes.map((n, i) => (
                      <small key={i}>• {n}</small>
                    ))}
                  </div>
                )}

                <div className="segmented inspector-tabs">
                  <Button
                    aria-pressed={detailTab === "calls"}
                    onClick={() => setDetailTab("calls")}
                  >
                    {t("模型响应", "Model Calls")} ({detail.modelCalls.length})
                  </Button>
                  <Button
                    aria-pressed={detailTab === "tools"}
                    onClick={() => setDetailTab("tools")}
                  >
                    {t("工具调用", "Tool Calls")} ({detail.toolCalls.length})
                  </Button>
                </div>

                <div className="inspector-scroll">
                  {detailTab === "calls" ? (
                    detail.modelCalls.length === 0 ? (
                      <p className="muted">
                        {t("无模型调用明细", "No model call details")}
                      </p>
                    ) : (
                      detail.modelCalls.map((c) => (
                        <div key={c.index} className="trace-item num">
                          <div className="trace-top">
                            <strong>
                              #{c.index} · {c.model || detail.summary.provider}
                            </strong>
                            <span
                              className={`chip ${c.hasVisibleReply ? "chip-accent" : "chip-subtle"}`}
                            >
                              {c.hasVisibleReply
                                ? t("可见回复", "Visible")
                                : t("中间推理/工具", "Step")}
                            </span>
                          </div>
                          <small className="muted">
                            {c.timestamp} · {t("入", "In")}{" "}
                            {formatTokens(c.inputTokens)} / {t("出", "Out")}{" "}
                            {formatTokens(c.outputTokens)} · {t("缓存", "Cache")}{" "}
                            {formatTokens(c.cacheReadTokens)}
                            {c.tokPerSec ? ` · ${c.tokPerSec} tok/s` : ""}
                            {c.apiEstimatedUsd
                              ? ` · ${formatUsd(c.apiEstimatedUsd)}`
                              : ""}
                          </small>
                          {c.toolNames.length > 0 && (
                            <div className="trace-tools">
                              {c.toolNames.map((tn, i) => (
                                <span key={i} className="tool-chip">
                                  ⚙ {tn}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      ))
                    )
                  ) : detail.toolCalls.length === 0 ? (
                    <p className="muted">
                      {t("此会话无工具调用记录", "No tool calls recorded")}
                    </p>
                  ) : (
                    detail.toolCalls.map((tc) => (
                      <div key={tc.index} className="trace-item num">
                        <div className="trace-top">
                          <strong>
                            #{tc.index} ⚙ {tc.name}
                          </strong>
                          <span className="chip chip-subtle">
                            {tc.status}
                            {tc.durationMs !== null &&
                            tc.durationMs !== undefined
                              ? ` · ${tc.durationMs}ms`
                              : ""}
                          </span>
                        </div>
                        <small className="muted">{tc.timestamp}</small>
                        {tc.summary && (
                          <code className="trace-args">{tc.summary}</code>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </>
            ) : null}
          </aside>
        )}
      </div>
    </section>
  );
}

function LiveHero({
  api,
  snapshot,
  lang,
  onNavigateToVault,
  onSelectSession,
  onToggleHud,
  onRefresh,
}: {
  api: Gateway;
  snapshot: TelemetrySnapshot | null;
  lang: Language;
  onNavigateToVault: (target: VaultTarget) => void;
  onSelectSession: (session: SessionTelemetrySummary) => void;
  onToggleHud: () => void;
  onRefresh: () => void;
}) {
  const current = useContext(CurrentLive);
  const live =
    snapshot?.telemetryEnabled === false
      ? snapshot.live
      : current ?? snapshot?.live;
  if (!live) return null;
  const speed = measuredRate(live);
  const formattedRate = formatLiveRate(live);
  const t = (zh: string, en: string) => (lang === "zh" ? zh : en);
  const dialStatus = live.active
    ? live.activeTool
      ? t("工具", "Tool")
      : t("生成中", "Live")
    : t("空闲", "Idle");

  return (
    <div className="glass-hero dual-glass-hero">
      <div className="hero-left">
        <GlassSpeedDial
          speed={speed}
          active={live.active}
          statusText={dialStatus}
          size="md"
        />
        <div className="hero-copy">
          <div className="hero-eyebrow">
            <span className={`live-dot ${live.active ? "pulsing" : ""}`} />
            <strong>
              {live.active
                ? t("实时流活跃", "Live Stream Active")
                : t("驾驶舱就绪", "Cockpit Ready")}
            </strong>
            <span className="prov-tag">
              <i className={`prov-dot prov-dot-${live.speedProvenance}`} />
              {t("速率", "Speed")}: {provenanceLabel(live.speedProvenance, lang)}
            </span>
            <span className="prov-tag">
              <i className={`prov-dot prov-dot-${live.ttftProvenance}`} />
              TTFT:{" "}
              {live.ttftMs != null
                ? `${live.ttftMs}ms`
                : provenanceLabel(live.ttftProvenance, lang)}
            </span>
          </div>

          <div className="hero-headline">
            <span className="hero-speed num">
              {formattedRate ?? "—"}
              <small> tok/s</small>
            </span>
            <div className="hero-actions">
              {live.sessionId && (
                <Button
                  variant="primary"
                  onClick={() => {
                    const match = snapshot?.sessions.find(
                      (s) =>
                        s.sessionId === live.sessionId &&
                        s.provider === live.provider,
                    );
                    if (match) {
                      onSelectSession(match);
                    } else {
                      onNavigateToVault({
                        provider: live.provider as Provider,
                        sessionId: live.sessionId ?? undefined,
                        openTranscript: true,
                      });
                    }
                  }}
                >
                  <Icon name="activity" />
                  {t("打开当前会话", "Open Active")}
                </Button>
              )}
              <Button
                variant="text"
                onClick={onToggleHud}
                title={t("切换悬浮球", "Toggle Orb")}
              >
                <Icon name="hud" />
              </Button>
              <Button
                variant="text"
                onClick={onRefresh}
                title={t("刷新", "Refresh")}
              >
                <Icon name="refresh" />
              </Button>
            </div>
          </div>

          <div className="hero-meta">
            <strong className="hero-session-title">
              {live.sessionTitle ||
                (live.active ? live.model || live.provider : t("当前无正在生成的流式会话", "No active streaming session"))}
            </strong>
            <small className="muted">
              {live.note}
              {live.activeTool ? ` · ⚙ ${live.activeTool}` : ""}
            </small>
          </div>
        </div>
      </div>

      <div className="hero-right-chart">
        <LiveSpeedChart
          api={api}
          lang={lang}
          title={t("实时输出曲线", "Live Output")}
        />
      </div>
    </div>
  );
}
