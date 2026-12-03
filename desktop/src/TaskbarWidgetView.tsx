import { useCallback } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { gateway } from "./gateway";
import { demoGateway } from "./demo";
import { formatTokens, provenanceLabel } from "./types";
import {
  formatLiveRate,
  useLiveTelemetry,
  useWidgetAppearance,
  useWidgetSummary,
} from "./liveTelemetry";

/**
 * Slim Translucent Liquid Glass Pill docked flush inside the Windows Taskbar (`#taskbar`).
 * Completely static when idle (zero idle CPU/GPU animation); equalizer activates only while streaming.
 */
export function TaskbarWidgetView() {
  const api = isTauri() ? gateway : demoGateway;
  useWidgetAppearance("hud-mode");
  const live = useLiveTelemetry(api);
  const readToday = useCallback(
    async () =>
      (await api.getUsageHistory?.("today", "all"))?.todayOutputTokens,
    [api],
  );
  const todayOut = useWidgetSummary(readToday);
  const speed = formatLiveRate(live);
  const active = Boolean(live?.active);

  return (
    <div className="taskbar-stage">
      <button
        type="button"
        className={`taskbar-pill num ${active ? "active" : ""}`}
        title={`点击展开实时状态浮窗 · 双击打开主工作台 · ${provenanceLabel(live?.speedProvenance ?? "unavailable", "zh")}`}
        onClick={() => void api.togglePopover?.()}
        onDoubleClick={() => void api.openPage?.("cockpit")}
      >
        <span
          className={`tb-eq ${active ? "streaming" : ""}`}
          aria-hidden="true"
        >
          <i />
          <i />
          <i />
          <i />
        </span>
        <span className="tb-speed">
          <strong>{speed ?? "—"}</strong>
          <small>tok/s</small>
        </span>
        <span className="tb-sep" />
        <span className="tb-today" title="今天所有来源的输出 Token（本地时区）">
          <small>今出</small>
          <strong>{todayOut != null ? formatTokens(todayOut) : "—"}</strong>
        </span>
      </button>
    </div>
  );
}
