import { useEffect, useState } from "react";
import { Button, Input } from "./components/ui";
import { Icon } from "./components/Icon";
import { applyGlassSliders, readGlassSliders } from "./liveTelemetry";
import type { PerfReport } from "./components/PerfOverlay";
import {
  formatBytes,
  providerColors,
  providerNames,
  type Gateway,
  type GlassMode,
  type HarnessDescriptor,
  type Language,
  type PrivacyAndSearchSettings,
  type SearchHit,
  type SearchIndexStatus,
  type ThemeMode,
} from "./types";

export function SearchView({
  lang,
  gateway,
  settings,
  indexStatus,
  onSettingsChange,
  onIndexStatusChange,
  onOpenHit,
}: {
  lang: Language;
  gateway: Gateway;
  settings: PrivacyAndSearchSettings;
  indexStatus: SearchIndexStatus;
  onSettingsChange: (next: PrivacyAndSearchSettings) => Promise<void>;
  onIndexStatusChange: (next: SearchIndexStatus) => void;
  onOpenHit: (hit: SearchHit) => void;
}) {
  const t = (zh: string, en: string) => (lang === "zh" ? zh : en);
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{ key: string; hits: SearchHit[] } | null>(null);
  const [indexRevision, setIndexRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [excludeDraft, setExcludeDraft] = useState("");
  const [notice, setNotice] = useState("");

  const searchKey = JSON.stringify([query.trim(), settings.contentIndexEnabled, settings.excludedProjects, indexRevision]);
  const hits = result?.key === searchKey ? result.hits : [];

  useEffect(() => {
    if (!settings.contentIndexEnabled || !query.trim() || !gateway.searchConversations) return;
    let current = true;
    const timer = window.setTimeout(() => {
      void gateway.searchConversations!(query.trim(), 30).then((matches) => {
        if (current) setResult({ key: searchKey, hits: matches });
      }).catch((error) => {
        if (current) setNotice(String(error));
      });
    }, 180);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [gateway, query, searchKey, settings.contentIndexEnabled]);

  return (
    <section className="settings-page">
      <div className="panel-card">
        <div className="panel-head">
          <div>
            <h2>{t("跨 Harness 全文检索（FTS5）", "Cross-Harness Full-Text Search")}</h2>
            <small className="muted">
              {t(
                "正文索引与用量监控严格独立：默认关闭；删除会话后自动清除对应检索条目。",
                "Content indexing is strictly independent from usage telemetry: disabled by default and auto-purged when sessions are deleted.",
              )}
            </small>
          </div>
          <label className="toggle-pill">
            <Input
              type="checkbox"
              checked={settings.contentIndexEnabled}
              onChange={(e) => {
                const enabled = e.target.checked;
                void onSettingsChange({
                  ...settings,
                  contentIndexEnabled: enabled,
                }).then(() => {
                  setNotice(
                    enabled
                      ? t("已开启正文索引，请点击「重建索引」以扫描未排除项目。", "Content indexing enabled. Click Rebuild Index to scan.")
                      : t("已关闭并清空本地正文索引。", "Content index disabled and wiped."),
                  );
                }).catch((error) => setNotice(String(error)));
              }}
            />
            <strong>
              {settings.contentIndexEnabled
                ? t("正文索引已开启", "Content Index ON")
                : t("正文索引已关闭（隐私优先）", "Content Index OFF")}
            </strong>
          </label>
        </div>

        <div className="search-controls-row">
          <label className="search-field" style={{ flex: 1 }}>
            <Icon name="search" />
            <Input
              aria-label={t("跨数据源全文搜索", "Search across harnesses")}
              placeholder={
                settings.contentIndexEnabled
                  ? t("输入关键词搜索全部已索引会话正文…", "Search indexed conversation content…")
                  : t("请先开启右上角「正文索引」开关", "Enable Content Index above first")
              }
              disabled={!settings.contentIndexEnabled}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <Button
            disabled={!settings.contentIndexEnabled || busy}
            onClick={() => {
              setBusy(true);
              void gateway
                .rebuildSearchIndex?.()
                .then((st) => {
                  onIndexStatusChange(st);
                  setIndexRevision((value) => value + 1);
                  setNotice(
                    t(
                      `索引构建完成：已索引 ${st.indexedSessions} 条会话`,
                      `Indexed ${st.indexedSessions} sessions`,
                    ),
                  );
                })
                .catch((error) => setNotice(String(error)))
                .finally(() => setBusy(false));
            }}
          >
            <Icon name="refresh" />
            {busy ? t("索引中…", "Indexing…") : t("重建索引", "Rebuild Index")}
          </Button>
          <Button
            className="danger"
            disabled={busy || indexStatus.indexedSessions === 0}
            onClick={() => {
              setBusy(true);
              void gateway
                .clearSearchIndex?.()
                .then((st) => {
                  onIndexStatusChange(st);
                  setResult(null);
                  setIndexRevision((value) => value + 1);
                  setNotice(t("已清空本地正文索引并回收空间。", "Index cleared."));
                })
                .catch((error) => setNotice(String(error)))
                .finally(() => setBusy(false));
            }}
          >
            <Icon name="trash" />
            {t("清空索引", "Clear Index")}
          </Button>
        </div>

        <div className="index-meta-strip num">
          <span>
            {t("已索引会话", "Indexed Sessions")}:{" "}
            <strong>{indexStatus.indexedSessions}</strong>
          </span>
          <span>
            {t("索引体积", "Index Size")}:{" "}
            <strong>{formatBytes(indexStatus.dbBytes)}</strong>
          </span>
          <span>
            {t("排除项目", "Excluded Projects")}:{" "}
            <strong>{settings.excludedProjects.length}</strong>
          </span>
          {notice && <span className="accent-text">{notice}</span>}
        </div>

        {/* Project Exclusion List */}
        <details className="exclusion-box">
          <summary>
            {t("排除敏感项目路径（不参与正文索引）", "Excluded project paths (never indexed)")} (
            {settings.excludedProjects.length})
          </summary>
          <div className="row" style={{ marginTop: 10 }}>
            <Input
              aria-label={t("添加排除项目路径", "Exclude project path")}
              placeholder={t("输入要排除的绝对路径，如 /Users/me/private-repo", "Absolute path to exclude")}
              value={excludeDraft}
              onChange={(e) => setExcludeDraft(e.target.value)}
            />
            <Button
              disabled={!excludeDraft.trim()}
              onClick={() => {
                const next = [
                  ...new Set([...settings.excludedProjects, excludeDraft.trim()]),
                ];
                setExcludeDraft("");
                void onSettingsChange({ ...settings, excludedProjects: next })
                  .catch((error) => setNotice(String(error)));
              }}
            >
              {t("添加排除", "Exclude")}
            </Button>
          </div>
          {settings.excludedProjects.length > 0 && (
            <div className="excluded-tags">
              {settings.excludedProjects.map((p) => (
                <span key={p} className="chip">
                  <code>{p}</code>
                  <button
                    type="button"
                    className="chip-x"
                    onClick={() =>
                      void onSettingsChange({
                        ...settings,
                        excludedProjects: settings.excludedProjects.filter(
                          (x) => x !== p,
                        ),
                      }).catch((error) => setNotice(String(error)))
                    }
                  >
                    ✕
                  </button>
                </span>
              ))}
            </div>
          )}
        </details>
      </div>

      {/* Results */}
      <div className="panel-card">
        <div className="panel-head">
          <h3>
            {t("搜索结果", "Search Results")} ({hits.length})
          </h3>
        </div>
        {!settings.contentIndexEnabled ? (
          <p className="empty">
            {t(
              "正文索引处于关闭状态。你的对话正文不会被写入任何搜索数据库。",
              "Content indexing is off. No conversation text is stored in the search database.",
            )}
          </p>
        ) : !query.trim() ? (
          <p className="empty">
            {t("输入关键词开始跨 Harness 检索", "Type keywords to search across harnesses")}
          </p>
        ) : hits.length === 0 ? (
          <p className="empty">
            {t("没有找到匹配的会话正文", "No matching conversations")}
          </p>
        ) : (
          <div className="telemetry-session-list">
            {hits.map((h) => (
              <button
                key={`${h.provider}:${h.sessionId}`}
                type="button"
                className="telemetry-session-row"
                onClick={() => onOpenHit(h)}
              >
                <div className="ts-left">
                  <div className="ts-title-row">
                    <span className="source-badge">
                      <i
                        className="dot"
                        style={{ backgroundColor: providerColors[h.provider] }}
                      />
                      {providerNames[h.provider]}
                    </span>
                    <strong className="ts-title">{h.title}</strong>
                  </div>
                  <small className="muted">
                    {h.projectTitle} · {h.snippet}
                  </small>
                </div>
                <span className="accent-text">{t("打开原文 →", "Open →")}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

export function SettingsAndPrivacyView({
  lang,
  theme,
  glassMode,
  harnesses,
  settings,
  appVersion,
  perf,
  onTogglePerf,
  onThemeChange,
  onGlassChange,
  onSettingsChange: saveSettings,
  onToggleHud,
}: {
  lang: Language;
  theme: ThemeMode;
  glassMode: GlassMode;
  harnesses: HarnessDescriptor[];
  settings: PrivacyAndSearchSettings;
  appVersion: string;
  perf: PerfReport;
  onTogglePerf: () => void;
  onThemeChange: (m: ThemeMode) => void;
  onGlassChange: (g: GlassMode) => void;
  onSettingsChange: (next: PrivacyAndSearchSettings) => Promise<void>;
  onToggleHud: () => void;
}) {
  const t = (zh: string, en: string) => (lang === "zh" ? zh : en);
  const [saveError, setSaveError] = useState("");
  async function onSettingsChange(next: PrivacyAndSearchSettings) {
    setSaveError("");
    try {
      await saveSettings(next);
    } catch (error) {
      setSaveError(String(error));
    }
  }
  const [sseUrl, setSseUrl] = useState(settings.opencodeSseUrl);
  const [statuslinePath, setStatuslinePath] = useState(
    settings.claudeStatuslinePath,
  );
  const [glassAlpha, setGlassAlpha] = useState(() => readGlassSliders().alpha);
  const [glassRim, setGlassRim] = useState(() => readGlassSliders().rim);

  useEffect(() => {
    setSseUrl(settings.opencodeSseUrl);
    setStatuslinePath(settings.claudeStatuslinePath);
  }, [settings]);

  return (
    <section className="settings-page">
      {saveError && <p role="alert">{saveError}</p>}
      {/* Appearance & Liquid Glass Performance */}
      <div className="panel-card">
        <div className="panel-head">
          <div>
            <h2>{t("外观与液态玻璃性能控制", "Appearance & Liquid Glass Performance")}</h2>
            <small className="muted">
              {t(
                "仅对静态导航、菜单与悬浮窗启用原生玻璃/模糊；长对话与滚动列表强制零模糊以保持流畅。",
                "Glass vibrancy applies only to static chrome & HUD; scrollable lists and transcripts stay zero-blur for crisp frame pacing.",
              )}
            </small>
          </div>
          <Button onClick={onToggleHud}>
            <Icon name="hud" />
            {t("切换悬浮窗 HUD", "Toggle HUD")}
          </Button>
        </div>

        <div className="setting-row">
          <div>
            <strong>{t("主题外观", "Theme")}</strong>
            <small className="muted">
              {t("自动适配系统深浅色或手动固定", "Follow system or pin light/dark")}
            </small>
          </div>
          <div className="segmented">
            {(["system", "light", "dark"] as ThemeMode[]).map((m) => (
              <Button
                key={m}
                aria-pressed={theme === m}
                onClick={() => onThemeChange(m)}
              >
                {m === "system"
                  ? t("跟随系统", "System")
                  : m === "light"
                    ? t("冰透浅色", "Light")
                    : t("曜石深色", "Dark")}
              </Button>
            ))}
          </div>
        </div>

        <div className="setting-row">
          <div>
            <strong>{t("玻璃渲染档位", "Glass Performance Tier")}</strong>
            <small className="muted">
              {t(
                "macOS 26+ 调用原生 Clear NSGlassEffectView，Windows 11 调用低色染 Acrylic / Mica；纯净档彻底零模糊。",
                "Native Clear NSGlassEffectView on macOS 26+ / Acrylic & Mica on Win11; Pure mode disables all blur.",
              )}
            </small>
          </div>
          <div className="segmented">
            {(["liquid", "balanced", "pure"] as GlassMode[]).map((g) => (
              <Button
                key={g}
                aria-pressed={glassMode === g}
                onClick={() => onGlassChange(g)}
              >
                {g === "liquid"
                  ? t("液态玻璃", "Liquid")
                  : g === "balanced"
                    ? t("轻量磨砂", "Balanced")
                    : t("纯净省电", "Pure")}
              </Button>
            ))}
          </div>
        </div>

        <div className="setting-row">
          <div>
            <strong>{t("液态玻璃精调（实时纯 CSS 预览）", "Liquid Glass Fine-Tuning")}</strong>
            <small className="muted">
              {t(
                "拖动时仅实时调节玻璃底色与折射亮边强度，绝不重建系统原生 Acrylic 材质，松手后保存并同步至浮窗。",
                "Adjusts tint density & specular rim via CSS variables without rebuilding native Acrylic while dragging.",
              )}
            </small>
          </div>
          <div className="glass-sliders">
            <label className="glass-slider-row">
              <span className="muted">{t("表面雾度", "Tint Density")}</span>
              <input
                type="range"
                min={40}
                max={160}
                step={5}
                aria-label={t("玻璃表面雾度", "Glass tint density")}
                disabled={glassMode === "pure"}
                value={glassAlpha}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setGlassAlpha(v);
                  applyGlassSliders(v, glassRim, false);
                }}
                onPointerUp={() => applyGlassSliders(glassAlpha, glassRim, true)}
                onKeyUp={() => applyGlassSliders(glassAlpha, glassRim, true)}
                onBlur={() => applyGlassSliders(glassAlpha, glassRim, true)}
              />
              <span className="num slider-val">{glassAlpha}%</span>
            </label>
            <label className="glass-slider-row">
              <span className="muted">{t("折射亮边", "Specular Rim")}</span>
              <input
                type="range"
                min={40}
                max={160}
                step={5}
                aria-label={t("玻璃折射亮边", "Glass specular rim")}
                disabled={glassMode === "pure"}
                value={glassRim}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setGlassRim(v);
                  applyGlassSliders(glassAlpha, v, false);
                }}
                onPointerUp={() => applyGlassSliders(glassAlpha, glassRim, true)}
                onKeyUp={() => applyGlassSliders(glassAlpha, glassRim, true)}
                onBlur={() => applyGlassSliders(glassAlpha, glassRim, true)}
              />
              <span className="num slider-val">{glassRim}%</span>
            </label>
            {(glassAlpha !== 100 || glassRim !== 100) && (
              <Button
                variant="text"
                onClick={() => {
                  setGlassAlpha(100);
                  setGlassRim(100);
                  applyGlassSliders(100, 100, true);
                }}
              >
                {t("重置默认", "Reset")}
              </Button>
            )}
          </div>
        </div>

        <div className="setting-row">
          <div>
            <strong>
              {t("Windows 一体化无边框标题栏（实验性）", "Windows Integrated Frameless Titlebar (Experimental)")}
            </strong>
            <small className="muted">
              {t(
                "默认关闭以完整保留 Windows 11 原生贴靠布局（Snap Layout）；开启后隐藏系统标题栏并启用一体化玻璃拖曳栏与操作保护关闭钮（macOS 始终保留原生红黄绿按钮）。",
                "Off by default to keep native Windows 11 Snap Layouts; when enabled, integrates titlebar drag & protected close button (macOS keeps native traffic lights).",
              )}
            </small>
          </div>
          <Input
            type="checkbox"
            aria-label={t("Windows 一体化无边框标题栏", "Windows integrated frameless titlebar")}
            checked={Boolean(settings.framelessTitlebar)}
            onChange={(e) =>
              void onSettingsChange({
                ...settings,
                framelessTitlebar: e.target.checked,
              })
            }
          />
        </div>

        <div className="setting-row">
          <div>
            <strong>{t("圆形液态玻璃悬浮球", "Floating Liquid Glass Orb")}</strong>
            <small className="muted">
              {t(
                "启动时自动置顶悬浮于桌面，支持任意拖动；单击展开实时状态浮窗，双击进入工作台。",
                "Always-on-top draggable glass speedometer orb; click for live popover.",
              )}
            </small>
          </div>
          <Input
            type="checkbox"
            aria-label={t("圆形液态玻璃悬浮球", "Floating Liquid Glass Orb")}
            checked={settings.orbEnabled ?? true}
            onChange={(e) =>
              void onSettingsChange({
                ...settings,
                orbEnabled: e.target.checked,
              })
            }
          />
        </div>

        <div className="setting-row">
          <div>
            <strong>{t("嵌入 Windows 任务栏贴片", "Embed in Windows Taskbar")}</strong>
            <small className="muted">
              {t(
                "在系统托盘左侧嵌入常驻玻璃速率胶囊，空闲时完全静止零动画（macOS 自动显示于顶部菜单栏）。",
                "Docks a slim glass speed pill into the Windows Taskbar, static when idle (macOS uses Menu Bar).",
              )}
            </small>
          </div>
          <div className="row">
            <Input
              type="checkbox"
              aria-label={t("嵌入 Windows 任务栏贴片", "Embed in Windows Taskbar")}
              checked={settings.taskbarEnabled ?? true}
              onChange={(e) =>
                void onSettingsChange({
                  ...settings,
                  taskbarEnabled: e.target.checked,
                })
              }
            />
            <Input
              type="number"
              aria-label={t("任务栏水平偏移", "Taskbar horizontal offset")}
              value={settings.taskbarOffsetX ?? 0}
              onChange={(e) =>
                void onSettingsChange({
                  ...settings,
                  taskbarOffsetX: Number(e.target.value) || 0,
                })
              }
              style={{ width: 84 }}
              title={t("向左为负，向右为正（像素）", "Horizontal offset in pixels")}
            />
          </div>
        </div>

        <div className="setting-row">
          <div>
            <strong>{t("跨页面实测 P95 帧耗时浮标", "Cross-Page P95 Frame-Time Profiler")}</strong>
            <small className="muted num">
              {perf.frames > 0
                ? t(
                    `${perf.fps} FPS · 累计 ${perf.frames} 帧 · 平均 ${perf.avgMs}ms · P95 ${perf.p95Ms}ms · >16.7ms 占比 ${perf.droppedPct}%`,
                    `${perf.fps} FPS · ${perf.frames} frames · avg ${perf.avgMs}ms · p95 ${perf.p95Ms}ms · >16.7ms ${perf.droppedPct}%`,
                  )
                : t(
                    "开启后在右下角常驻轻量浮标，可跨页面实测驾驶舱收流、长对话滚动及多窗口显示时的真实 P95 帧耗时。",
                    "Mounts a global floating pill so you can measure real P95 frame time across Cockpit streaming, transcript scrolling, and multi-window display.",
                  )}
            </small>
          </div>
          <Button onClick={onTogglePerf}>
            <Icon name="gauge" />
            {perf.running ? t("停止全局采样", "Stop Profiler") : t("开启全局实测浮标", "Start Global Profiler")}
          </Button>
        </div>
      </div>

      {/* Privacy & Telemetry Sources */}
      <div className="panel-card">
        <div className="panel-head">
          <div>
            <h2>{t("隐私边界与实时遥测来源", "Privacy Controls & Live Sources")}</h2>
            <small className="muted">
              {t(
                "所有数据默认仅在本机读取计算；用量监控与正文全文索引严格分离。",
                "All calculations stay strictly local; usage telemetry and full-text content indexing are separate opt-ins.",
              )}
            </small>
          </div>
        </div>

        <div className="setting-row">
          <div>
            <strong>{t("本地用量监控（Telemetry）", "Local Usage Telemetry")}</strong>
            <small className="muted">
              {t(
                "读取本地日志/数据库聚合 Token、工具调用与模型次数，不保存或上传对话正文。",
                "Aggregates local tokens, model calls, and tool traces without storing prompts.",
              )}
            </small>
          </div>
          <Input
            type="checkbox"
            aria-label={t("本地用量监控", "Local Usage Telemetry")}
            checked={settings.telemetryEnabled}
            onChange={(e) =>
              void onSettingsChange({
                ...settings,
                telemetryEnabled: e.target.checked,
              })
            }
          />
        </div>

        <div className="setting-row">
          <div>
            <strong>{t("彻底离线模式（一键关闭所有联网）", "Offline Air-Gap Mode")}</strong>
            <small className="muted">
              {t(
                "开启后禁止检查更新与任何本地/远端 HTTP 连接。",
                "Disables update checks and all HTTP/SSE connections.",
              )}
            </small>
          </div>
          <Input
            type="checkbox"
            aria-label={t("彻底离线模式", "Offline Air-Gap Mode")}
            checked={settings.offlineMode}
            onChange={(e) =>
              void onSettingsChange({
                ...settings,
                offlineMode: e.target.checked,
              })
            }
          />
        </div>

        <div className="setting-row">
          <div>
            <strong>{t("OpenCode 官方 SSE 实时流", "OpenCode Official Live SSE")}</strong>
            <small className="muted">
              {t(
                "订阅 session.step.first-token 与 session.text.delta 事件，获取实测首字延迟与实时速度。",
                "Subscribes to OpenCode /event SSE for measured TTFT and live tok/s.",
              )}
            </small>
          </div>
          <div className="row">
            <Input
              aria-label="OpenCode SSE URL"
              value={sseUrl}
              onChange={(e) => setSseUrl(e.target.value)}
              style={{ width: 220 }}
            />
            <Input
              type="checkbox"
              aria-label={t("启用 OpenCode SSE", "Enable OpenCode SSE")}
              checked={settings.opencodeSseEnabled}
              onChange={(e) =>
                void onSettingsChange({
                  ...settings,
                  opencodeSseUrl: sseUrl,
                  opencodeSseEnabled: e.target.checked,
                })
              }
            />
            <Button
              onClick={() =>
                void onSettingsChange({ ...settings, opencodeSseUrl: sseUrl })
              }
            >
              {t("保存", "Save")}
            </Button>
          </div>
        </div>

        <div className="setting-row">
          <div>
            <strong>{t("Claude Code 状态栏额度文件（可选）", "Claude Code Statusline File (Optional)")}</strong>
            <small className="muted">
              {t(
                "仅读取你配置的 statusline 输出 JSON（5h/7d 字段允许缺失），绝不读取任何登录令牌。",
                "Reads only your opt-in statusline JSON snapshot (never touches auth tokens).",
              )}
            </small>
          </div>
          <div className="row">
            <Input
              aria-label="Claude statusline path"
              placeholder="~/.claude/prismdeck-statusline.json"
              value={statuslinePath}
              onChange={(e) => setStatuslinePath(e.target.value)}
              style={{ width: 250 }}
            />
            <Button
              onClick={() =>
                void onSettingsChange({
                  ...settings,
                  claudeStatuslinePath: statuslinePath,
                })
              }
            >
              {t("保存", "Save")}
            </Button>
          </div>
        </div>
      </div>

      {/* Harness Matrix */}
      <div className="panel-card">
        <div className="panel-head">
          <h2>{t("6 大 Harness 兼容矩阵与平台状态", "6-Harness Compatibility Matrix")}</h2>
          <small className="muted">
            {t(
              "macOS Alpha 开放发现、预览、用量与搜索；Windows 完整保留已审计的备份/导入/回收站写入能力。",
              "macOS Alpha enables discovery, preview, telemetry & search; Windows retains verified backup/import/trash writes.",
            )}
          </small>
        </div>
        <div className="harness-matrix">
          {harnesses.map((h) => (
            <div key={h.id} className="matrix-row">
              <div className="matrix-name">
                <i className="dot" style={{ backgroundColor: h.brandColor }} />
                <div>
                  <strong>{h.displayName}</strong>
                  <small className="muted">{h.sourceNote}</small>
                  <code className="path">{h.defaultHome}</code>
                </div>
              </div>
              <div className="matrix-caps">
                <span
                  className={`chip ${h.detected ? "chip-emerald" : "chip-subtle"}`}
                >
                  {h.detected ? t("已发现", "Detected") : t("未检测到", "Not found")}
                </span>
                {h.capabilities.liveSpeed && (
                  <span className="chip chip-accent">{t("实时速度", "Live speed")}</span>
                )}
                {h.capabilities.tokenUsage && (
                  <span className="chip chip-subtle">Tokens</span>
                )}
                {h.capabilities.quota && (
                  <span className="chip chip-subtle">Quota</span>
                )}
                {h.capabilities.backupImport && (
                  <span className="chip chip-emerald">
                    {t("完整备份/导入", "Full Backup")}
                  </span>
                )}
                {h.capabilities.macWriteGated && (
                  <span className="chip chip-amber">
                    {t("macOS 写入待逐项放行", "macOS Write Gated")}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* About & Legacy Upgrade Notice */}
      <div className="panel-card about-card">
        <div className="about-head">
          <span className="prism-mark">
            <Icon name="prism" />
          </span>
          <div>
            <h2>PrismDeck</h2>
            <small className="muted">
              {t(
                `PrismDeck v${appVersion} · 原 AI Conversation Manager 升级版`,
                `PrismDeck v${appVersion} · Upgraded from AI Conversation Manager`,
              )}
            </small>
          </div>
        </div>
        <p className="muted">
          {t(
            "本软件在本地读取 AI Coding Harness 的历史与实时记录，明确区分「实测 / 估算 / 暂无数据」，区分「API 折算金额」与「订阅额度」，不读取 Claude/Antigravity 登录凭证。旧版 Windows 更新器仓库路径与资产升级链保持完全兼容。",
            "Reads local AI coding harness records with explicit Measured / Estimated / Unavailable provenance and strict separation between API cost estimates and subscription quotas. Legacy Windows updater compatibility is preserved.",
          )}
        </p>
      </div>
    </section>
  );
}
