import type {
  Catalog,
  Gateway,
  Preview,
  PrivacyAndSearchSettings,
  Provider,
  SearchHit,
  SearchIndexStatus,
  SessionTelemetryDetail,
  TelemetrySnapshot,
} from "./types";
import { providerColors, providerNames } from "./types";

let demoPrivacy: PrivacyAndSearchSettings = {
  telemetryEnabled: true,
  contentIndexEnabled: false,
  offlineMode: false,
  excludedProjects: [],
  opencodeSseUrl: "http://127.0.0.1:4096",
  opencodeSseEnabled: false,
  claudeStatuslinePath: "",
  orbEnabled: true,
  taskbarEnabled: true,
  taskbarOffsetX: 0,
  framelessTitlebar: false,
  popoverPinned: false,
};

let demoIndexedCount = 0;

export function demoCatalog(provider: Provider): Catalog {
  const name = providerNames[provider];
  const mainPath =
    provider === "antigravity"
      ? "conversations/main-demo.db"
      : provider === "opencode"
        ? "opencode.db"
        : provider === "gemini-cli"
          ? "chats/session-main-demo.json"
          : "sessions/main-demo.jsonl";
  const archivePath =
    provider === "antigravity"
      ? "conversations/archive-demo.db"
      : provider === "opencode"
        ? "opencode.db"
        : "sessions/archive-demo.jsonl";
  const childPath =
    provider === "antigravity"
      ? "conversations/child-demo.db"
      : "sessions/child-demo.jsonl";

  return {
    provider,
    home: `演示数据 / ${name}`,
    warnings: [],
    projects: [
      {
        id: "demo-project",
        title: "演示项目",
        path: "D:/Projects/demo",
        canBackupFiles: true,
        sessions: [
          {
            id: "main-demo",
            title: `${name} 对话管理功能`,
            path: mainPath,
            archived: false,
            subagent: false,
            updated: "2026-10-12 12:00",
            bytes: 1240,
            source: name,
            compressed: false,
          },
          {
            id: "archive-demo",
            title: `${name} 已归档的界面方案`,
            path: archivePath,
            archived: true,
            subagent: false,
            updated: "2026-10-11 16:20",
            bytes: 2070,
            source: name,
            compressed: false,
          },
          {
            id: "child-demo",
            title: `${name} 子代理检查`,
            path: childPath,
            archived: false,
            subagent: true,
            parentId: "main-demo",
            updated: "2026-10-12 12:10",
            bytes: 820,
            source: name,
            compressed: false,
          },
        ],
      },
      {
        id: "empty-project",
        title: "空项目",
        path: "D:/Projects/empty",
        canBackupFiles: false,
        sessions: [],
      },
    ],
  };
}

export function demoTelemetrySnapshot(): TelemetrySnapshot {
  const now = Date.now();
  const sessions: TelemetrySnapshot["sessions"] = [
    {
      provider: "opencode",
      sourceOrigin: "opencode-sqlite",
      sessionId: "main-demo",
      title: "OpenCode 实时流式重构与工具调用验证",
      projectTitle: "demo",
      projectPath: "D:/Projects/demo",
      sessionPath: "opencode.db",
      updatedAt: "2026-12-03 01:12",
      updatedMs: now - 30_000,
      activeRecently: true,
      model: "claude-sonnet-4",
      modelCalls: 11,
      visibleReplies: 4,
      inputTokens: 96400,
      outputTokens: 6420,
      cacheReadTokens: 78200,
      cacheWriteTokens: 4200,
      reasoningTokens: 1240,
      tokenProvenance: "measured",
      apiEstimatedUsd: 0.19,
      costProvenance: "estimated",
      avgTokPerSec: 64.2,
      speedProvenance: "measured",
      ttftMs: 410,
      ttftProvenance: "measured",
      toolCallCount: 9,
      toolErrorCount: 0,
      notes: ["OpenCode SSE 实测首字延迟与实时吞吐（合成演示）"],
    },
    {
      provider: "antigravity",
      sourceOrigin: "antigravity-desktop",
      sessionId: "main-demo",
      title: "Antigravity 界面升级与多 Harness 方案讨论",
      projectTitle: "demo",
      projectPath: "D:/Projects/demo",
      sessionPath: "conversations/main-demo.db",
      updatedAt: "2026-12-03 01:08",
      updatedMs: now - 120_000,
      activeRecently: true,
      model: "gemini-4-neon-xhigh",
      modelCalls: 18,
      visibleReplies: 2,
      inputTokens: 248000,
      outputTokens: 11240,
      cacheReadTokens: 204000,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      tokenProvenance: "measured",
      apiEstimatedUsd: 0.23,
      costProvenance: "estimated",
      avgTokPerSec: null,
      speedProvenance: "unavailable",
      ttftMs: null,
      ttftProvenance: "unavailable",
      toolCallCount: 16,
      toolErrorCount: 0,
      notes: [
        "已完整聚合 18 条模型响应（其中 2 条含可见回复正文，避免漏计中间工具调用）",
        "仅记录 created_at，不含首 token 时间戳，故首字延迟标为「暂无数据」",
      ],
    },
    {
      provider: "codex",
      sourceOrigin: "codex-rollout",
      sessionId: "main-demo",
      title: "Codex Rollout 压缩会话与额度检查",
      projectTitle: "demo",
      projectPath: "D:/Projects/demo",
      sessionPath: "sessions/main-demo.jsonl",
      updatedAt: "2026-12-02 22:40",
      updatedMs: now - 3_600_000,
      activeRecently: false,
      model: "gpt-5-codex",
      modelCalls: 14,
      visibleReplies: 5,
      inputTokens: 182000,
      outputTokens: 8100,
      cacheReadTokens: 152000,
      cacheWriteTokens: 0,
      reasoningTokens: 2100,
      tokenProvenance: "measured",
      apiEstimatedUsd: 0.19,
      costProvenance: "estimated",
      avgTokPerSec: null,
      speedProvenance: "unavailable",
      ttftMs: null,
      ttftProvenance: "unavailable",
      toolCallCount: 12,
      toolErrorCount: 1,
      notes: ["订阅额度解析自本地 rate_limits，API 金额仅为公开单价参考值"],
    },
  ];

  return {
    generatedAtMs: now,
    telemetryEnabled: demoPrivacy.telemetryEnabled,
    harnesses: [
      "opencode",
      "antigravity",
      "claude-code",
      "codex",
      "gemini-cli",
      "dsh",
    ].map((id) => ({
      id: id as Provider,
      displayName: providerNames[id as Provider],
      shortName: providerNames[id as Provider],
      category: id === "opencode" || id === "claude-code" || id === "gemini-cli" ? "cli" : "desktop",
      brandColor: providerColors[id as Provider],
      defaultHome: `演示数据 / ${providerNames[id as Provider]}`,
      detected: id !== "claude-code",
      sourceNote:
        id === "gemini-cli"
          ? "历史读取与搜索；与 Antigravity / agy 严格区分以防重复计费"
          : id === "opencode"
            ? "SQLite 历史 + 官方 SSE 实时速度 / 首字延迟"
            : "演示数据源",
      capabilities: {
        liveSpeed: id === "opencode",
        tokenUsage: id !== "dsh",
        quota: id === "codex" || id === "claude-code",
        toolTrace: id !== "dsh",
        preview: true,
        backupImport: id === "codex" || id === "dsh" || id === "antigravity",
        deleteTrash: id === "codex" || id === "dsh" || id === "antigravity",
        archive: id === "dsh" || id === "antigravity",
        repairRecover: id === "codex" || id === "dsh" || id === "antigravity",
        macWriteGated: false,
      },
    })),
    live: {
      active: demoPrivacy.telemetryEnabled,
      provider: "opencode",
      sessionId: "main-demo",
      sessionTitle: "OpenCode 实时流式重构与工具调用验证",
      model: "claude-sonnet-4",
      outputTokPerSec: demoPrivacy.telemetryEnabled ? 64.2 : null,
      speedProvenance: demoPrivacy.telemetryEnabled ? "measured" : "unavailable",
      ttftMs: demoPrivacy.telemetryEnabled ? 410 : null,
      ttftProvenance: demoPrivacy.telemetryEnabled ? "measured" : "unavailable",
      activeTool: null,
      sseConnected: false,
      sseUrl: demoPrivacy.opencodeSseUrl,
      updatedAtMs: now,
      note: "合成演示流（桌面端运行后将读取真实本机 OpenCode SSE 与本地日志）",
    },
    totalInputTokens: demoPrivacy.telemetryEnabled ? 526400 : 0,
    totalOutputTokens: demoPrivacy.telemetryEnabled ? 25760 : 0,
    totalCacheReadTokens: demoPrivacy.telemetryEnabled ? 434200 : 0,
    totalModelCalls: demoPrivacy.telemetryEnabled ? 43 : 0,
    totalToolCalls: demoPrivacy.telemetryEnabled ? 37 : 0,
    totalApiEstimatedUsd: demoPrivacy.telemetryEnabled ? 0.61 : null,
    costProvenance: demoPrivacy.telemetryEnabled ? "estimated" : "unavailable",
    subscriptionQuotas: demoPrivacy.telemetryEnabled
      ? [
          {
            provider: "codex",
            sourceLabel: "Codex 本地 Rollout",
            planType: "pro",
            windowLabel: "7 天窗口",
            usedPercent: 32,
            resetsAt: "2026-12-09 00:00",
            provenance: "measured",
            note: "直接解析自本地 rate_limits（零联网）",
          },
          {
            provider: "claude-code",
            sourceLabel: "Claude Code 状态栏",
            planType: null,
            windowLabel: "5h / 7d 订阅额度",
            usedPercent: null,
            resetsAt: null,
            provenance: "unavailable",
            note: "未检测到状态栏额度字段（允许字段缺失）",
          },
        ]
      : [],
    providerRollups: demoPrivacy.telemetryEnabled
      ? [
          {
            provider: "antigravity",
            sessionCount: 1,
            modelCalls: 18,
            inputTokens: 248000,
            outputTokens: 11240,
            cacheReadTokens: 204000,
            apiEstimatedUsd: 0.23,
            toolCallCount: 16,
          },
          {
            provider: "codex",
            sessionCount: 1,
            modelCalls: 14,
            inputTokens: 182000,
            outputTokens: 8100,
            cacheReadTokens: 152000,
            apiEstimatedUsd: 0.19,
            toolCallCount: 12,
          },
          {
            provider: "opencode",
            sessionCount: 1,
            modelCalls: 11,
            inputTokens: 96400,
            outputTokens: 6420,
            cacheReadTokens: 78200,
            apiEstimatedUsd: 0.19,
            toolCallCount: 9,
          },
        ]
      : [],
    projectAttributions: demoPrivacy.telemetryEnabled
      ? [
          {
            projectTitle: "demo",
            projectPath: "D:/Projects/demo",
            providers: ["opencode", "antigravity", "codex"],
            providerTokens: {
              antigravity: 259240,
              codex: 190100,
              opencode: 102820,
            },
            sessionCount: 3,
            modelCalls: 43,
            totalTokens: 552160,
            inputTokens: 526400,
            outputTokens: 25760,
            cacheReadTokens: 434200,
            apiEstimatedUsd: 0.61,
            costProvenance: "estimated",
          },
        ]
      : [],
    sessions: demoPrivacy.telemetryEnabled ? sessions : [],
    deduplicationNotes: [
      "Gemini CLI (~/.gemini/tmp) 与 Antigravity (~/.gemini/antigravity) 已分源识别并启用 ID 去重保护",
    ],
    scannedSessions: demoPrivacy.telemetryEnabled ? 3 : 0,
    scanScopeNote: demoPrivacy.telemetryEnabled
      ? "基于近期扫描的 3 条演示会话汇总（OpenCode ≤40 · Claude ≤30 · Codex ≤20；全历史请看用量历史）"
      : "本地用量监控已关闭",
  };
}

export const demoGateway: Gateway = {
  async read<T>(request: import("./types").ReadRequest): Promise<T> {
    await new Promise((resolve) => setTimeout(resolve, 60));
    if (request.action === "list") return demoCatalog(request.provider) as T;
    if (request.action === "storage")
      return { bytes: 24576, files: 8, directories: 2, skipped: 0 } as T;
    const result: Preview = {
      messages: [
        {
          role: "user",
          text: "我想查看这个项目最近的对话和已归档的对话，并确认每个指标是否来自实测数据。",
          time: "12:00",
          truncated: false,
        },
        {
          role: "assistant",
          text: "### PrismDeck 演示预览\n\n支持安全 **Markdown** 排版与代码块复制，不执行任何内联脚本：\n\n```ts\nconst provenance = \"measured\" | \"estimated\" | \"unavailable\";\n```\n\n这里展示的是合成数据，没有读取你的真实对话。",
          time: "12:01",
          truncated: false,
          model: "gemini-4-neon-xhigh",
          thinking: "核对会话结构、保留虚拟滚动性能预算并输出清晰指标来源。",
          toolCalls: [
            { name: "read_file", status: "completed", durationMs: 18 },
            { name: "run_command", status: "completed", durationMs: 420 },
          ],
        },
      ],
      total: 2,
      nextOffset: 2,
      hasMore: false,
    };
    return result as T;
  },
  async getTelemetry(): Promise<TelemetrySnapshot> {
    await new Promise((resolve) => setTimeout(resolve, 40));
    return demoTelemetrySnapshot();
  },
  async getLiveState() {
    return demoTelemetrySnapshot().live;
  },
  async getUsageHistory(
    rangeKey: import("./types").HistoryRangeKey = "30d",
    providerFilter = "all",
  ): Promise<import("./types").UsageHistoryReport> {
    const days = rangeKey === "7d" ? 7 : rangeKey === "today" ? 1 : 14;
    const daily = Array.from({ length: days }, (_, idx) => {
      const d = new Date(Date.now() - (days - 1 - idx) * 86_400_000);
      const out = (idx % 3 === 0 ? 420_000 : 185_000) + idx * 14_000;
      const inp = out * 120;
      return {
        date: d.toISOString().slice(0, 10),
        label: `${d.getMonth() + 1}/${d.getDate()}`,
        weekday: ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][
          d.getDay()
        ],
        outputTokens: out,
        inputTokens: inp,
        cacheReadTokens: Math.round(inp * 0.88),
        requests: 42 + idx * 5,
        unpricedRequests: 2,
        apiEstimatedUsd: Math.round((out / 10_000) * 100) / 100,
        avgTokPerSec: 32 + (idx % 12),
        peakTokPerSec: 68 + (idx % 15),
        byProvider: [
          {
            provider: "codex",
            outputTokens: Math.round(out * 0.55),
            inputTokens: Math.round(inp * 0.55),
            cacheReadTokens: Math.round(inp * 0.5),
            requests: 22,
            apiEstimatedUsd: Math.round((out / 18_000) * 100) / 100,
          },
          {
            provider: "antigravity",
            outputTokens: Math.round(out * 0.35),
            inputTokens: Math.round(inp * 0.35),
            cacheReadTokens: Math.round(inp * 0.3),
            requests: 16,
            apiEstimatedUsd: Math.round((out / 24_000) * 100) / 100,
          },
          {
            provider: "opencode",
            outputTokens: Math.round(out * 0.1),
            inputTokens: Math.round(inp * 0.1),
            cacheReadTokens: Math.round(inp * 0.08),
            requests: 4,
            apiEstimatedUsd: 0,
          },
        ],
        topModels: [
          {
            model: "gemini-4-neon-xhigh",
            requests: 16,
            outputTokens: Math.round(out * 0.45),
            sharePct: 45,
            avgTokPerSec: 42,
            apiEstimatedUsd: 8.23,
          },
          {
            model: "gpt-5-codex",
            requests: 22,
            outputTokens: Math.round(out * 0.43),
            sharePct: 43,
            avgTokPerSec: 31,
            apiEstimatedUsd: 11.4,
          },
        ],
      };
    });
    const totalOut = daily.reduce((s, d) => s + d.outputTokens, 0);
    const totalIn = daily.reduce((s, d) => s + d.inputTokens, 0);
    const totalUsd = daily.reduce((s, d) => s + d.apiEstimatedUsd, 0);
    return {
      rangeKey,
      startDate: daily[0].date.replace(/-/g, "/"),
      endDate: daily[daily.length - 1].date.replace(/-/g, "/"),
      dayCount: days,
      providerFilter,
      totalOutputTokens: totalOut,
      totalInputTokens: totalIn,
      totalCacheReadTokens: Math.round(totalIn * 0.88),
      totalRequests: daily.reduce((s, d) => s + d.requests, 0),
      activeDays: days,
      peakInputDay: daily[daily.length - 1].label,
      avgTokPerSec: 38.4,
      speedProvenance: "estimated",
      totalApiEstimatedUsd: Math.round(totalUsd * 100) / 100,
      dailyAvgUsd: Math.round((totalUsd / days) * 100) / 100,
      unpricedRequests: 14,
      outputDeltaPct: 24.5,
      speedDeltaPct: 12.1,
      todayOutputTokens: daily[daily.length - 1].outputTokens,
      todayInputTokens: daily[daily.length - 1].inputTokens,
      daily,
      efforts: [
        { level: "ultra", label: "ultra", sharePct: 18, requests: 90, outputTokens: 820_000, avgTokPerSec: 28 },
        { level: "max", label: "max", sharePct: 4, requests: 20, outputTokens: 152_000, avgTokPerSec: 149 },
        { level: "xhigh", label: "xhigh", sharePct: 42, requests: 210, outputTokens: 1_940_000, avgTokPerSec: 40 },
        { level: "high", label: "high", sharePct: 22, requests: 110, outputTokens: 920_000, avgTokPerSec: 31 },
        { level: "medium", label: "medium", sharePct: 9, requests: 45, outputTokens: 320_000, avgTokPerSec: 27 },
        { level: "low", label: "low", sharePct: 5, requests: 25, outputTokens: 180_000, avgTokPerSec: 74 },
        { level: "unrecorded", label: "未记录", sharePct: 0, requests: 0, outputTokens: 0, avgTokPerSec: null },
      ],
      models: [
        { model: "gemini-4-neon-xhigh", providers: ["antigravity"], requests: 210, outputTokens: 1_940_000, inputTokens: 180_000_000, cacheReadTokens: 162_000_000, avgTokPerSec: 40, apiEstimatedUsd: 38.2 },
        { model: "gpt-5-codex", providers: ["codex"], requests: 180, outputTokens: 1_420_000, inputTokens: 140_000_000, cacheReadTokens: 128_000_000, avgTokPerSec: 31, apiEstimatedUsd: 24.5 },
      ],
      agents: [
        ...demoTelemetrySnapshot().sessions.map((s) => ({
          provider: s.provider,
          sessionId: s.sessionId,
          parentId: null as string | null,
          title: s.title,
          projectTitle: s.projectTitle,
          sessionPath: s.sessionPath,
          model: s.model,
          effort: s.provider === "antigravity" ? "xhigh" : "high",
          isSubagent: false,
          active: s.activeRecently,
          perfScore: 814,
          liveTokPerSec: s.avgTokPerSec,
          outputTokens: s.outputTokens,
          inputTokens: s.inputTokens,
          updatedMs: s.updatedMs,
        })),
        {
          provider: "codex" as Provider,
          sessionId: "child-demo",
          parentId: "main-demo",
          title: "Codex 子代理检查与测试验证",
          projectTitle: "demo",
          sessionPath: "sessions/child-demo.jsonl",
          model: "gpt-5-codex",
          effort: "low",
          isSubagent: true,
          active: false,
          perfScore: 881,
          liveTokPerSec: null,
          outputTokens: 1840,
          inputTokens: 28400,
          updatedMs: Date.now() - 3_500_000,
        },
      ],
    };
  },
  async getLiveSeries(): Promise<import("./types").LiveTickPoint[]> {
    const now = Date.now();
    return Array.from({ length: 60 }, (_, i) => ({
      timestampMs: now - (59 - i) * 2000,
      label: new Date(now - (59 - i) * 2000).toTimeString().slice(0, 8),
      tokPerSec: i < 12 ? 42 : null,
      generatingCount: i < 12 ? 1 : 0,
      toolCount: 0,
    }));
  },
  async getSessionTelemetry(
    provider: Provider,
    sessionId: string,
  ): Promise<SessionTelemetryDetail> {
    const snap = demoTelemetrySnapshot();
    const summary =
      snap.sessions.find(
        (s) => s.provider === provider && s.sessionId === sessionId,
      ) ?? snap.sessions[0];
    return {
      summary,
      modelCalls: [
        {
          index: 1,
          timestamp: "2026-12-03 01:02",
          model: summary.model,
          hasVisibleReply: false,
          inputTokens: 18200,
          outputTokens: 320,
          cacheReadTokens: 14100,
          cacheWriteTokens: 0,
          reasoningTokens: 0,
          durationMs: provider === "opencode" ? 5100 : null,
          tokPerSec: provider === "opencode" ? 62.7 : null,
          speedProvenance: provider === "opencode" ? "measured" : "unavailable",
          ttftMs: provider === "opencode" ? 410 : null,
          ttftProvenance: provider === "opencode" ? "measured" : "unavailable",
          apiEstimatedUsd: 0.012,
          toolNames: ["read_file", "run_command"],
        },
        {
          index: 2,
          timestamp: "2026-12-03 01:05",
          model: summary.model,
          hasVisibleReply: true,
          inputTokens: 21400,
          outputTokens: 1120,
          cacheReadTokens: 18900,
          cacheWriteTokens: 0,
          reasoningTokens: 0,
          durationMs: provider === "opencode" ? 17200 : null,
          tokPerSec: provider === "opencode" ? 65.1 : null,
          speedProvenance: provider === "opencode" ? "measured" : "unavailable",
          ttftMs: provider === "opencode" ? 390 : null,
          ttftProvenance: provider === "opencode" ? "measured" : "unavailable",
          apiEstimatedUsd: 0.018,
          toolNames: [],
        },
      ],
      toolCalls: [
        {
          index: 1,
          name: "read_file",
          status: "completed",
          timestamp: "2026-12-03 01:02",
          durationMs: 18,
          summary: "desktop/src/App.tsx",
        },
        {
          index: 2,
          name: "run_command",
          status: "completed",
          timestamp: "2026-12-03 01:03",
          durationMs: 420,
          summary: "cargo test --offline",
        },
      ],
    };
  },
  async getPrivacySettings(): Promise<PrivacyAndSearchSettings> {
    return { ...demoPrivacy };
  },
  async setFramelessTitlebar(enabled: boolean): Promise<boolean> {
    demoPrivacy = { ...demoPrivacy, framelessTitlebar: enabled };
    return enabled;
  },
  async getPopoverPinned(): Promise<boolean> {
    return Boolean(demoPrivacy.popoverPinned);
  },
  async setPopoverPinned(pinned: boolean): Promise<boolean> {
    demoPrivacy = { ...demoPrivacy, popoverPinned: pinned };
    return pinned;
  },
  async savePrivacySettings(
    settings: PrivacyAndSearchSettings,
  ): Promise<SearchIndexStatus> {
    demoPrivacy = { ...settings };
    if (!settings.contentIndexEnabled) demoIndexedCount = 0;
    return {
      enabled: demoPrivacy.contentIndexEnabled,
      indexedSessions: demoIndexedCount,
      dbBytes: demoIndexedCount * 4096,
      excludedProjects: demoPrivacy.excludedProjects,
    };
  },
  async getSearchStatus(): Promise<SearchIndexStatus> {
    return {
      enabled: demoPrivacy.contentIndexEnabled,
      indexedSessions: demoIndexedCount,
      dbBytes: demoIndexedCount * 4096,
      excludedProjects: demoPrivacy.excludedProjects,
    };
  },
  async rebuildSearchIndex(): Promise<SearchIndexStatus> {
    demoIndexedCount = demoPrivacy.contentIndexEnabled ? 3 : 0;
    return {
      enabled: demoPrivacy.contentIndexEnabled,
      indexedSessions: demoIndexedCount,
      dbBytes: demoIndexedCount * 4096,
      excludedProjects: demoPrivacy.excludedProjects,
    };
  },
  async clearSearchIndex(): Promise<SearchIndexStatus> {
    demoIndexedCount = 0;
    return {
      enabled: demoPrivacy.contentIndexEnabled,
      indexedSessions: 0,
      dbBytes: 0,
      excludedProjects: demoPrivacy.excludedProjects,
    };
  },
  async searchConversations(query: string): Promise<SearchHit[]> {
    if (!demoPrivacy.contentIndexEnabled || !query.trim()) return [];
    const q = query.trim().toLowerCase();
    return demoTelemetrySnapshot()
      .sessions.filter(
        (s) =>
          s.title.toLowerCase().includes(q) ||
          s.provider.toLowerCase().includes(q) ||
          s.projectTitle.toLowerCase().includes(q),
      )
      .map((s) => ({
        provider: s.provider,
        sessionId: s.sessionId,
        title: s.title,
        projectTitle: s.projectTitle,
        projectPath: s.projectPath,
        sessionPath: s.sessionPath,
        snippet: `[${query}] 命中演示会话摘要 · ${s.model || s.provider}`,
      }));
  },
};
