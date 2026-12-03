import { useRef } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { gateway } from "./gateway";
import { demoGateway } from "./demo";
import {
  formatLiveRate,
  measuredRate,
  useLiveTelemetry,
  useWidgetAppearance,
} from "./liveTelemetry";
import { provenanceLabel } from "./types";

/**
 * Circular Apple iOS 26 Liquid Glass Speedometer Orb (`#orb`)
 * Dual-refraction convex glass lens with concentric ticks, zero idle animation,
 * click to open live popover, double-click to open full workbench.
 */
export function OrbHudView() {
  const api = isTauri() ? gateway : demoGateway;
  useWidgetAppearance("hud-mode");
  const live = useLiveTelemetry(api);
  const pointerStart = useRef<{ x: number; y: number } | null>(null);
  const speed = measuredRate(live);
  const speedRatio = Math.min(1, (speed ?? 0) / 120);
  const totalTicks = 32;
  const litTicks = live?.active ? Math.round(speedRatio * totalTicks) : 0;
  const statusLabel = live?.active
    ? live.activeTool
      ? "工具"
      : "生成中"
    : "空闲";

  return (
    <div className="orb-stage">
      <div
        className={`liquid-orb ${live?.active ? "active" : ""}`}
        data-tauri-drag-region
        title={`单击展开实时浮窗 · 双击打开主工作台 · 按住拖动 · ${provenanceLabel(live?.speedProvenance ?? "unavailable", "zh")}`}
        onPointerDown={(e) => {
          pointerStart.current = { x: e.screenX, y: e.screenY };
        }}
        onPointerUp={(e) => {
          if (!pointerStart.current) return;
          const dx = Math.abs(e.screenX - pointerStart.current.x);
          const dy = Math.abs(e.screenY - pointerStart.current.y);
          pointerStart.current = null;
          if (dx < 5 && dy < 5) {
            void api.togglePopover?.();
          }
        }}
        onDoubleClick={() => void api.openPage?.("cockpit")}
      >
        <svg className="orb-ticks" viewBox="0 0 100 100" aria-hidden="true">
          <defs>
            <linearGradient id="orbGrad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#10b981" />
              <stop offset="52%" stopColor="#007aff" />
              <stop offset="100%" stopColor="#8b5cf6" />
            </linearGradient>
          </defs>
          {Array.from({ length: totalTicks }, (_, i) => {
            const angle =
              (-215 + (i / (totalTicks - 1)) * 250) * (Math.PI / 180);
            const r1 = 36.5;
            const r2 = 43.5;
            const x1 = 50 + Math.cos(angle) * r1;
            const y1 = 50 + Math.sin(angle) * r1;
            const x2 = 50 + Math.cos(angle) * r2;
            const y2 = 50 + Math.sin(angle) * r2;
            return (
              <line
                key={i}
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke={i < litTicks ? "url(#orbGrad)" : "currentColor"}
                strokeOpacity={i < litTicks ? 0.96 : 0.2}
                strokeWidth={i < litTicks ? "2.4" : "2.1"}
                strokeLinecap="round"
              />
            );
          })}
        </svg>
        <div className="orb-lens-inner" aria-hidden="true" />
        <div className="orb-core num" data-tauri-drag-region>
          <strong className="orb-num">{formatLiveRate(live) ?? "—"}</strong>
          <span className="orb-unit">tok/s</span>
          <span className="orb-status">{statusLabel}</span>
        </div>
      </div>
    </div>
  );
}
