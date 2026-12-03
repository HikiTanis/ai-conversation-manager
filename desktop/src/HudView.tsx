import {
  formatLiveRate,
  useLiveTelemetry,
  useWidgetAppearance,
  useWidgetSummary,
} from "./liveTelemetry";
import { isTauri } from "@tauri-apps/api/core";
import { gateway } from "./gateway";
import { demoGateway } from "./demo";
import {
  formatTokens,
  formatUsd,
  provenanceLabel,
  providerColors,
  providerNames,
  type Provider,
} from "./types";
import { Icon } from "./components/Icon";

export function HudView() {
  const api = isTauri() ? gateway : demoGateway;
  useWidgetAppearance("hud-mode");
  const snap = useWidgetSummary(api.getTelemetry);
  const live = useLiveTelemetry(api) ?? snap?.live;

  const currentProvider = (live?.provider || "opencode") as Provider;
  const speed = formatLiveRate(live);

  return (
    <div className="hud-shell" data-tauri-drag-region>
      <div className="hud-top" data-tauri-drag-region>
        <div className="hud-brand" data-tauri-drag-region>
          <span
            className="hud-dot"
            style={{
              backgroundColor:
                providerColors[currentProvider] || "var(--color-accent)",
            }}
          />
          <strong>PrismDeck</strong>
          <span className="hud-prov">
            {providerNames[currentProvider] || currentProvider}
          </span>
        </div>
        <div className="hud-btns">
          <button
            type="button"
            className="hud-btn"
            title="打开主控台查看该会话"
            onClick={() => {
              const sid = live?.sessionId || snap?.sessions[0]?.sessionId;
              const prov = (live?.provider ||
                snap?.sessions[0]?.provider ||
                "opencode") as Provider;
              const sp = snap?.sessions.find(
                (s) => s.sessionId === sid && s.provider === prov,
              )?.sessionPath;
              if (sid) void api.focusSession?.(prov, sid, sp);
            }}
          >
            <Icon name="external" />
          </button>
          <button
            type="button"
            className="hud-btn"
            title="隐藏悬浮窗"
            onClick={() => void api.toggleHud?.()}
          >
            ✕
          </button>
        </div>
      </div>

      <div className="hud-body num">
        <div className="hud-speed-block">
          <span className="hud-speed">{speed ?? "—"}</span>
          <span className="hud-unit">
            tok/s ·{" "}
            {provenanceLabel(live?.speedProvenance || "unavailable", "zh")}
          </span>
        </div>
        <div className="hud-right-stats">
          <div>
            <small>总 Token</small>
            <strong>
              {snap
                ? formatTokens(snap.totalInputTokens + snap.totalOutputTokens)
                : "—"}
            </strong>
          </div>
          <div>
            <small>API 估算</small>
            <strong>{formatUsd(snap?.totalApiEstimatedUsd)}</strong>
          </div>
        </div>
      </div>

      <div className="hud-foot">
        <span className="hud-session" title={live?.sessionTitle || live?.note}>
          {live?.activeTool
            ? `⚙ ${live.activeTool}`
            : live?.sessionTitle || live?.note || "等待活跃会话…"}
        </span>
      </div>
    </div>
  );
}
