import { useWindowDrag } from "./useWindowDrag";
import { useCallback, useContext, useEffect, useMemo, useState } from "react";
import {
  CurrentLive,
  LiveProvider,
  formatLiveRate,
  measuredRate,
  onNativeEvent,
  useWidgetAppearance,
  useWidgetSummary,
} from "./liveTelemetry";
import { isTauri } from "@tauri-apps/api/core";
import { gateway } from "./gateway";
import { demoGateway } from "./demo";
import { EffortSignalBars } from "./components/EffortSignalBars";
import { GlassSpeedDial, LiveSpeedChart } from "./components/LiveCharts";
import { Icon } from "./components/Icon";
import {
  formatTokens,
  formatUsd,
  providerColors,
  providerNames,
  provenanceLabel,
  type AgentTreeItem,
  type Gateway,
  type Provider,
} from "./types";

export interface AgentDisplayRow {
  item: AgentTreeItem;
  depth: number;
  attachedToParent: boolean;
}

/**
 * Organizes sessions into parent -> indented child rows ONLY when a session
 * carries a real `parentId` that matches another session in the same provider.
 * Sessions without a matching parent stay cleanly flat.
 */
export function buildAgentTreeRows(agents: AgentTreeItem[]): AgentDisplayRow[] {
  const byKey = new Map<string, AgentTreeItem>();
  for (const a of agents) {
    byKey.set(`${a.provider}:${a.sessionId}`, a);
  }
  const childrenByParent = new Map<string, AgentTreeItem[]>();
  const roots: AgentTreeItem[] = [];

  for (const a of agents) {
    const parentKey = a.parentId ? `${a.provider}:${a.parentId}` : null;
    if (parentKey && parentKey !== `${a.provider}:${a.sessionId}` && byKey.has(parentKey)) {
      const list = childrenByParent.get(parentKey) ?? [];
      list.push(a);
      childrenByParent.set(parentKey, list);
    } else {
      roots.push(a);
    }
  }

  const out: AgentDisplayRow[] = [];
  const visited = new Set<string>();
  function visit(item: AgentTreeItem, depth: number, attachedToParent: boolean) {
    const key = `${item.provider}:${item.sessionId}`;
    if (visited.has(key)) return;
    visited.add(key);
    out.push({ item, depth: Math.min(depth, 2), attachedToParent });
    const kids = childrenByParent.get(key) ?? [];
    for (const kid of kids) {
      visit(kid, depth + 1, true);
    }
  }
  for (const r of roots) {
    visit(r, 0, false);
  }
  // Any cyclic edge falls back safely as flat
  for (const a of agents) {
    const key = `${a.provider}:${a.sessionId}`;
    if (!visited.has(key)) {
      out.push({ item: a, depth: 0, attachedToParent: false });
    }
  }
  return out;
}

/**
 * Compact Agent-Speed-style Translucent Liquid Glass Popover (`#popover`)
 * Top Glass Speedometer -> 1m/2m/5m Real-time Chart -> Sources & Quota -> Real Agent Tree -> Today + History!
 */
export function PopoverView({ customApi }: { customApi?: Gateway } = {}) {
  const api = customApi ?? (isTauri() ? gateway : demoGateway);
  useWidgetAppearance("popover-mode");
  const snap = useWidgetSummary(api.getTelemetry);
  const readToday = useCallback(
    async () => api.getUsageHistory?.("today", "all"),
    [api],
  );
  const history = useWidgetSummary(readToday);
  const [expanded, setExpanded] = useState(false);
  const [pinned, setPinned] = useState(false);

  useEffect(() => {
    let alive = true;
    void api.getPopoverPinned?.().then((val) => {
      if (alive) setPinned(Boolean(val));
    }).catch(() => {});
    const off = onNativeEvent<boolean>("prism://popover-pin-changed", (val) => {
      if (alive) setPinned(Boolean(val));
    });
    return () => {
      alive = false;
      off();
    };
  }, [api]);

  const treeRows = useMemo(
    () => buildAgentTreeRows(history?.agents || []),
    [history?.agents],
  );
  const shownRows = expanded ? treeRows : treeRows.slice(0, 7);

  const drag = useWindowDrag();
  return (
    <LiveProvider api={api}>
      <div className="popover-shell" {...drag}>
        <PopoverHero
          api={api}
          pinned={pinned}
          onTogglePin={() => {
            const next = !pinned;
            setPinned(next);
            void api.setPopoverPinned?.(next).then((res) => setPinned(Boolean(res))).catch(() => {});
          }}
        />
        <LiveSpeedChart api={api} compact title="实时" />

        {/* Sources + Subscription Quotas */}
        <div className="pop-section">
          <div className="pop-sec-head">
            <strong>来源</strong>
          </div>
          <div className="pop-sources num">
            {(snap?.providerRollups || []).map((r) => {
              const quota = snap?.subscriptionQuotas.find(
                (q) => q.provider === r.provider && q.usedPercent != null,
              );
              return (
                <div key={r.provider} className="pop-source-block">
                  <div className="pop-source-row">
                    <span className="row">
                      <i
                        className="dot"
                        style={{
                          backgroundColor:
                            providerColors[r.provider as Provider] || "#6366f1",
                        }}
                      />
                      <strong>
                        {providerNames[r.provider as Provider] || r.provider}
                      </strong>
                    </span>
                    <span className="muted">
                      {formatTokens(r.outputTokens)} ·{" "}
                      {r.apiEstimatedUsd !== null &&
                      r.apiEstimatedUsd !== undefined
                        ? `≈US${formatUsd(r.apiEstimatedUsd)}`
                        : "本地"}
                    </span>
                  </div>
                  {quota && quota.usedPercent != null && (
                    <div className="pop-quota-mini">
                      <span className="muted">{quota.windowLabel}</span>
                      <div className="quota-bar" style={{ flex: 1 }}>
                        <div
                          className="quota-fill"
                          style={{
                            width: `${Math.min(100, quota.usedPercent ?? 0)}%`,
                            backgroundColor:
                              providerColors[r.provider as Provider] ||
                              "#10b981",
                          }}
                        />
                      </div>
                      <strong>{Math.round(quota.usedPercent ?? 0)}%</strong>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Agent List with Real Parent -> Child Nesting (Flat when no parentId) */}
        <div className="pop-section pop-agents-sec">
          <div className="pop-sec-head">
            <strong>Agent</strong>
            <span className="pop-agent-cols muted">
              <span>性能</span>
              <span>tok/s</span>
            </span>
          </div>
          <div className="pop-agent-list">
            {shownRows.map(({ item: a, depth, attachedToParent }) => (
              <button
                key={`${a.provider}:${a.sessionId}`}
                type="button"
                className={`pop-agent-row ${depth > 0 ? "pop-agent-child" : ""}`}
                style={depth > 0 ? { paddingLeft: 8 + depth * 14 } : undefined}
                onClick={() =>
                  void api.focusSession?.(
                    a.provider,
                    a.sessionId,
                    a.sessionPath,
                  )
                }
              >
                <div className="pop-agent-name">
                  <strong title={a.title}>
                    {attachedToParent && (
                      <span className="tree-branch" aria-hidden="true">
                        └{" "}
                      </span>
                    )}
                    {a.projectTitle || a.title}
                  </strong>
                  <small className="muted">
                    {a.isSubagent ? "子 agent · " : ""}
                    {providerNames[a.provider]}
                    {a.model ? ` · ${a.model}` : ""}
                  </small>
                </div>
                <span className="pop-effort-chip">
                  <EffortSignalBars level={a.effort} />
                  <span>{a.effort === "unrecorded" ? "—" : a.effort}</span>
                </span>
                <span className="pop-score num">{a.perfScore ?? "—"}</span>
                <span className="pop-tps num muted">
                  <AgentRate provider={a.provider} sessionId={a.sessionId} />
                </span>
              </button>
            ))}
          </div>
          {treeRows.length > 7 && (
            <button
              type="button"
              className="text-button pop-expand"
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? "收起 ∧" : `展开全部 (${treeRows.length}) ∨`}
            </button>
          )}
        </div>

        {/* Bottom Today Summary + History Trigger */}
        <div className="pop-footer num">
          <div className="pop-sec-head">
            <strong>今天</strong>
            <button
              type="button"
              className="text-button pop-history-btn"
              onClick={() => void api.openPage?.("history")}
            >
              <Icon name="gauge" />
              <span>历史</span>
            </button>
          </div>
          <div className="pop-today-grid">
            <div>
              <small className="muted">输出</small>
              <strong>
                {history ? formatTokens(history.todayOutputTokens) : "—"}
              </strong>
            </div>
            <div>
              <small className="muted">输入（含缓存）</small>
              <strong>
                {history ? formatTokens(history.todayInputTokens) : "—"}
              </strong>
            </div>
          </div>
        </div>
      </div>
    </LiveProvider>
  );
}

function AgentRate({
  provider,
  sessionId,
}: {
  provider: Provider;
  sessionId: string;
}) {
  const live = useContext(CurrentLive);
  const rate =
    live?.provider === provider && live.sessionId === sessionId
      ? formatLiveRate(live)
      : null;
  return rate ?? "—";
}

function PopoverHero({
  api,
  pinned,
  onTogglePin,
}: {
  api: Gateway;
  pinned: boolean;
  onTogglePin: () => void;
}) {
  const live = useContext(CurrentLive);
  const speed = measuredRate(live);
  const statusWord = live?.active
    ? live.activeTool
      ? "工具"
      : "生成中"
    : "空闲";
  const currentSessionState = live?.active
    ? live.activeTool
      ? `当前会话状态：工具调用（${live.activeTool}）`
      : "当前会话状态：生成中"
    : "当前会话状态：空闲";

  return (
    <div className="pop-hero">
      <GlassSpeedDial
        speed={speed}
        active={Boolean(live?.active)}
        statusText={statusWord}
        size="sm"
      />

      <div className="pop-hero-stat num">
        <div className="pop-big-speed">
          <strong>{formatLiveRate(live) ?? "—"}</strong>
          <span> tok/s</span>
        </div>
        <div className="pop-status-text">
          {live?.active ? live.provider : "空闲"} ·{" "}
          {provenanceLabel(live?.speedProvenance ?? "unavailable", "zh")}
        </div>
        <small className="muted pop-session-state" title={live?.note}>
          {currentSessionState}
        </small>
      </div>

      <div className="pop-corner-actions">
        <button
          type="button"
          className={`hud-btn ${pinned ? "pinned" : ""}`}
          aria-pressed={pinned}
          aria-label={pinned ? "取消固定浮窗" : "图钉固定浮窗"}
          title={
            pinned
              ? "已固定浮窗（点击取消固定）"
              : "图钉固定浮窗（默认点击外部自动收起）"
          }
          onClick={onTogglePin}
        >
          <Icon name="pin" />
        </button>
        <button
          type="button"
          className="hud-btn"
          aria-label="打开主工作台"
          title="打开主工作台"
          onClick={() => void api.openPage?.("cockpit")}
        >
          <Icon name="external" />
        </button>
        <button
          type="button"
          className="hud-btn"
          aria-label="收起浮窗"
          title="收起"
          onClick={() => void api.togglePopover?.()}
        >
          ✕
        </button>
      </div>
    </div>
  );
}
