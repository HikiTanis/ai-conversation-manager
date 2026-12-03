// @vitest-environment jsdom
import { beforeEach, afterEach, expect, test, vi } from "vitest";
import { render, screen, cleanup, within, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { demoCatalog, demoGateway } from "./demo";
import { MiniRequestPulseBars, MiniSparkline } from "./UsageHistoryView";
import { buildAgentTreeRows } from "./PopoverView";
import {
  UNLINKED_PROJECT_KEY,
  buildUnifiedVault,
  normalizeWorkspacePath,
} from "./unifiedVault";
import type { AgentTreeItem, Catalog, Gateway } from "./types";

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(900);
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test("Cockpit shows explicit provenance, separates API estimate from quotas, and opens session tool trace -> transcript", async () => {
  const user = userEvent.setup();
  render(<App gateway={demoGateway} initialPage="cockpit" />);

  // Aggregated Antigravity session shows 18 model calls vs 2 visible replies
  await screen.findByText(/Antigravity 界面升级与多 Harness 方案讨论/);
  expect(screen.getByText(/18 次模型响应/)).toBeTruthy();
  expect(screen.getByText(/订阅额度（独立于 API 估算）/)).toBeTruthy();
  expect(screen.getByText(/API 折算金额/)).toBeTruthy();

  // Click Antigravity session row -> opens inspector with honest TTFT unavailable note + tool trace
  await user.click(
    screen.getByRole("button", {
      name: /Antigravity 界面升级与多 Harness 方案讨论/,
    }),
  );
  const openTranscriptBtn = await screen.findByRole("button", {
    name: "打开原文对话",
  });
  expect(
    screen.getByText(/仅记录 created_at，不含首 token 时间戳/),
  ).toBeTruthy();

  // Switch inspector tab to Tool Calls
  await user.click(screen.getByRole("button", { name: /^工具调用 \(/ }));
  expect(await screen.findByText(/run_command/)).toBeTruthy();

  // Jump straight from Inspector to full Markdown conversation preview
  await user.click(openTranscriptBtn);
  const dialog = screen.getByRole("dialog");
  expect(await within(dialog).findByText(/PrismDeck 演示预览/)).toBeTruthy();
  expect(within(dialog).getByText(/复制 Markdown/)).toBeTruthy();
});

test("Opt-in content search is disabled by default independently of telemetry and supports glass mode switching", async () => {
  const user = userEvent.setup();
  render(<App gateway={demoGateway} initialPage="search" />);

  // Search box is disabled while content index is OFF
  const searchBox = (await screen.findByRole("textbox", {
    name: "跨数据源全文搜索",
  })) as HTMLInputElement;
  expect(searchBox.disabled).toBe(true);

  // Opt-in enables search
  await user.click(screen.getByText("正文索引已关闭（隐私优先）"));
  expect(searchBox.disabled).toBe(false);
  await user.type(searchBox, "OpenCode");
  expect(
    await screen.findByText(/OpenCode 实时流式重构与工具调用验证/),
  ).toBeTruthy();

  // Switch to Privacy & Glass Settings and switch glass preset to Pure
  await user.click(screen.getByRole("button", { name: "隐私与外观" }));
  await user.click(screen.getByRole("button", { name: "纯净省电" }));
  expect(document.documentElement.dataset.glass).toBe("pure");

  await user.click(screen.getByRole("button", { name: "曜石深色" }));
  expect(document.documentElement.dataset.theme).toBe("dark");
});

test("Usage History view renders 4 KPI cards, 1:1 SVG chart, synced heatmap, model donut, and effort tiers", async () => {
  const user = userEvent.setup();
  const { container } = render(<App gateway={demoGateway} initialPage="history" />);

  await screen.findByText(/输出 token/);
  expect(screen.getByText(/输入 token（含缓存）/)).toBeTruthy();
  expect(screen.getByText(/费用（API 估值）/)).toBeTruthy();
  expect(screen.getByText(/推理强度与模型分布/)).toBeTruthy();
  expect(screen.getByText("xhigh")).toBeTruthy();

  // Main SVG uses 1:1 coordinate system (NEVER preserveAspectRatio="none")
  const mainSvg = container.querySelector("svg.history-svg-crisp");
  expect(mainSvg).toBeTruthy();
  expect(mainSvg?.getAttribute("preserveAspectRatio")).toBeNull();

  // Heatmap renders 1:1 cells matching filtered days & clicking syncs crosshair overlay
  const cells = container.querySelectorAll(".hm-cell");
  expect(cells.length).toBeGreaterThan(0);
  await user.click(cells[0] as HTMLElement);
  expect(container.querySelector(".chart-hover-overlay")).toBeTruthy();

  await user.click(screen.getByRole("button", { name: /模型明细/ }));
  expect((await screen.findAllByText("gemini-4-neon-xhigh")).length).toBeGreaterThanOrEqual(2);
});

test("MiniSparkline breaks into separate SVG path segments across null speed gaps instead of drawing 0", () => {
  const { container } = render(
    <MiniSparkline values={[20, 32, null, null, 45, 51, null, 38]} />,
  );
  // 2 contiguous multi-point runs -> 2 stroked line paths + 2 filled area paths = 4 <path>, plus 1 isolated <circle>
  const strokedPaths = container.querySelectorAll('path[fill="none"]');
  const isolatedDots = container.querySelectorAll("circle");
  expect(strokedPaths).toHaveLength(2);
  expect(isolatedDots).toHaveLength(1);
});

test("buildAgentTreeRows indents child only when matching parentId exists and keeps unmatched rows flat", () => {
  const base: Omit<AgentTreeItem, "sessionId" | "parentId" | "isSubagent"> = {
    provider: "codex",
    title: "Session",
    projectTitle: "Proj",
    sessionPath: "p.jsonl",
    model: "gpt-5-codex",
    effort: "high",
    active: false,
    perfScore: 700,
    liveTokPerSec: null,
    outputTokens: 100,
    inputTokens: 1000,
    updatedMs: 1000,
  };
  const rows = buildAgentTreeRows([
    { ...base, sessionId: "root-1", parentId: null, isSubagent: false },
    { ...base, sessionId: "child-1", parentId: "root-1", isSubagent: true },
    { ...base, sessionId: "orphan-1", parentId: "missing-parent", isSubagent: true },
  ]);
  expect(rows.map((r) => [r.item.sessionId, r.depth, r.attachedToParent])).toEqual([
    ["root-1", 0, false],
    ["child-1", 1, true],
    ["orphan-1", 0, false],
  ]);
});

test("Glass sliders update pure CSS vars, frameless titlebar toggles window buttons, and P95 profiler persists across views", async () => {
  const user = userEvent.setup();
  const appearanceSpy = vi.fn(async () => {});
  const api = { ...demoGateway, setWindowAppearance: appearanceSpy };
  render(<App gateway={api} initialPage="settings" />);

  const callsBeforeDrag = appearanceSpy.mock.calls.length;
  const alphaSlider = screen.getByRole("slider", { name: "玻璃表面雾度" });
  fireEvent.change(alphaSlider, { target: { value: "80" } });
  expect(document.documentElement.style.getPropertyValue("--glass-alpha-scale")).toBe("0.8");
  // Dragging slider MUST NOT trigger OS Acrylic rebuild!
  expect(appearanceSpy.mock.calls.length).toBe(callsBeforeDrag);

  // Enable optional Windows frameless titlebar -> custom caption controls appear
  const framelessToggle = screen.getByRole("checkbox", { name: "Windows 一体化无边框标题栏" });
  await user.click(framelessToggle);
  expect(await screen.findByRole("button", { name: "关闭窗口" })).toBeTruthy();

  // Start global cross-page P95 profiler and switch to Cockpit -> floating profiler pill stays active
  await user.click(screen.getByRole("button", { name: "开启全局实测浮标" }));
  await user.click(screen.getByRole("button", { name: "实时驾驶舱" }));
  const overlay = screen.getByRole("status", { name: "全局帧耗时监测" });
  expect(overlay.textContent).toContain("实时驾驶舱");
});

test("buildUnifiedVault groups by workspace path, preserves POSIX case, disambiguates same-name folders, and collects unlinked sessions", () => {
  expect(normalizeWorkspacePath("E:\\Proj\\App\\")).toBe("e:/proj/app");
  expect(normalizeWorkspacePath("/Users/Me/App/")).toBe("/Users/Me/App");
  expect(normalizeWorkspacePath("/Users/Me/app")).toBe("/Users/Me/app");
  expect(normalizeWorkspacePath("")).toBe(UNLINKED_PROJECT_KEY);

  const mkSession = (id: string, updated: string) => ({
    id,
    title: id,
    path: `${id}.jsonl`,
    archived: false,
    subagent: false,
    updated,
    bytes: 100,
    source: "test",
    compressed: false,
  });

  const catalogs: Partial<Record<"codex" | "antigravity" | "opencode", Catalog>> = {
    codex: {
      provider: "codex",
      home: "C:\\.codex",
      warnings: [],
      projects: [
        { id: "p1", title: "app", path: "D:\\work\\app\\", sessions: [mkSession("s1", "2026-12-03 04:00")] },
        { id: "p2", title: "app", path: "E:\\personal\\app", sessions: [mkSession("s2", "2026-12-01 09:00")] },
      ],
    },
    antigravity: {
      provider: "antigravity",
      home: "C:\\.ag",
      warnings: [],
      projects: [
        { id: "p3", title: "app", path: "d:/work/app", sessions: [mkSession("s1", "2026-12-03 05:00")] },
        { id: "p4", title: "NoPath", path: "", sessions: [mkSession("s3", "2026-12-02 10:00")] },
      ],
    },
  };

  const vault = buildUnifiedVault(catalogs, "zh");
  // Sorted by latest activity descending: d:/work/app (05:00) -> unlinked (12-02) -> e:/personal/app (12-01)
  expect(vault.projects.map((p) => p.key)).toEqual([
    "d:/work/app",
    UNLINKED_PROJECT_KEY,
    "e:/personal/app",
  ]);
  // Same-name projects show path-tail disambiguator
  expect(vault.projects[0].disambiguator).toBe("work/app");
  expect(vault.projects[2].disambiguator).toBe("personal/app");
  // Composite keys prevent bare session ID collision between codex:s1 and antigravity:s1
  expect(vault.projects[0].sessions).toHaveLength(2);
  expect(new Set(vault.projects[0].sessions.map((s) => s.key)).size).toBe(2);
  expect(vault.projects[1].title).toBe("未关联项目");
});

test("Cross-source backup creates separate packages per selected source and retries only failed groups", async () => {
  const user = userEvent.setup();
  let agAttempts = 0;
  const operate = vi.fn(async (req) => {
    if (req.action === "backup" && req.provider === "antigravity") {
      agAttempts += 1;
      if (agAttempts === 1) throw new Error("Disk busy");
    }
    return { message: `Done ${req.provider}` } as never;
  });
  const api: Gateway = { ...demoGateway, operate };
  render(<App gateway={api} initialPage="manage" />);

  // Check 1 Codex + 1 Antigravity + 1 read-only OpenCode across the unified project
  await user.click(await screen.findByRole("checkbox", { name: "选择 Codex 对话管理功能" }));
  await user.click(screen.getByRole("checkbox", { name: "选择 Antigravity 对话管理功能" }));
  await user.click(screen.getByRole("checkbox", { name: "选择 OpenCode 对话管理功能" }));

  // Honest multi-source summary
  expect(screen.getByText(/已选 3 条，可备份 3 条，将生成 3 个包/)).toBeTruthy();

  await user.click(screen.getByRole("button", { name: "备份所选对话…" }));
  const dialog = screen.getByRole("dialog", { name: "按来源分组创建备份" });
  await user.type(within(dialog).getByRole("textbox", { name: /Codex/ }), "E:\\c.codexchat");
  await user.type(within(dialog).getByRole("textbox", { name: /Antigravity/ }), "E:\\a.agchat");
  await user.type(within(dialog).getByRole("textbox", { name: /OpenCode/ }), "E:\\o.opencodechat");
  await user.click(within(dialog).getByRole("button", { name: "开始分包备份" }));

  // Codex succeeded, Antigravity failed -> retry runs ONLY Antigravity!
  await within(dialog).findByText(/2 组已完成，1 组失败/);
  expect(operate).toHaveBeenCalledTimes(3);
  expect(operate).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "backup",
      provider: "codex",
      ids: ["main-demo"],
      projectIds: [],
      includeFiles: false,
    }),
  );

  await user.click(within(dialog).getByRole("button", { name: "重试失败组" }));
  await within(dialog).findByText(/全部 3 个来源备份包均已生成完成/);
  // Total 3 calls (Codex x1, Antigravity x2) — Codex was NOT re-executed!
  expect(operate).toHaveBeenCalledTimes(4);
  expect(operate).toHaveBeenLastCalledWith(
    expect.objectContaining({ provider: "antigravity", action: "backup" }),
  );
});

test("Cockpit shows exact auditable cache % and navigates directly to a target project -> transcript -> return preserves state", async () => {
  const user = userEvent.setup();
  const baseSnap = await demoGateway.getTelemetry!();
  const secondProjectPath = "E:\\Projects\\second-repo";
  const customApi: Gateway = {
    ...demoGateway,
    async getTelemetry() {
      return {
        ...baseSnap,
        projectAttributions: [
          ...baseSnap.projectAttributions,
          {
            projectTitle: "second-repo",
            projectPath: secondProjectPath,
            providers: ["codex"],
            providerTokens: { codex: 120000 },
            sessionCount: 1,
            modelCalls: 5,
            totalTokens: 120000,
            inputTokens: 110000,
            outputTokens: 10000,
            cacheReadTokens: 80000,
            apiEstimatedUsd: 0.12,
            costProvenance: "estimated",
          },
        ],
      };
    },
    async read<T>(req: import("./types").ReadRequest): Promise<T> {
      if (req.action === "list" && req.provider === "codex") {
        const cat = demoCatalog("codex");
        cat.projects.push({
          id: "second-id",
          title: "second-repo",
          path: secondProjectPath,
          canBackupFiles: true,
          sessions: [
            {
              id: "sec-1",
              title: "Second Repo Conversation",
              path: "sessions/sec-1.jsonl",
              archived: false,
              subagent: false,
              updated: "2026-12-03 03:30",
              bytes: 640,
              source: "Codex",
              compressed: false,
            },
          ],
        });
        return cat as T;
      }
      return demoGateway.read<T>(req);
    },
  };

  render(<App gateway={customApi} initialPage="cockpit" />);
  // Auditable single-source math: 434200 / 526400 = 82.5%
  expect(await screen.findByText("82.5%")).toBeTruthy();
  expect(screen.getByText(/近期 3 会话/)).toBeTruthy();

  // Click second project bar -> jumps straight to second-repo in Unified Vault
  await user.click(screen.getByRole("button", { name: /second-repo/ }));
  const convBtn = await screen.findByRole("button", { name: "Second Repo Conversation" });
  await user.click(convBtn);
  const dialog = screen.getByRole("dialog");
  expect(await within(dialog).findByText(/PrismDeck 演示预览/)).toBeTruthy();

  // Close transcript -> still on second-repo cleanly
  await user.click(screen.getByRole("button", { name: "关闭预览" }));
  expect(screen.getByRole("button", { name: "Second Repo Conversation" })).toBeTruthy();
});

test("MiniRequestPulseBars derives bar heights strictly from daily requests (not tokens)", () => {
  const { container } = render(
    <MiniRequestPulseBars
      daily={[
        {
          date: "2026-12-01",
          label: "12/1",
          weekday: "周二",
          outputTokens: 1_000_000,
          inputTokens: 10_000_000,
          cacheReadTokens: 0,
          requests: 10,
          unpricedRequests: 0,
          apiEstimatedUsd: 10,
          avgTokPerSec: null,
          peakTokPerSec: null,
          byProvider: [],
          topModels: [],
        },
        {
          date: "2026-12-02",
          label: "12/2",
          weekday: "周三",
          outputTokens: 100,
          inputTokens: 100,
          cacheReadTokens: 0,
          requests: 100,
          unpricedRequests: 0,
          apiEstimatedUsd: 0.01,
          avgTokPerSec: null,
          peakTokPerSec: null,
          byProvider: [],
          topModels: [],
        },
      ]}
    />,
  );
  const bars = container.querySelectorAll<HTMLElement>(".mini-pulse-bar");
  expect(bars).toHaveLength(2);
  // Day 2 has 10x more requests despite 10,000x fewer tokens -> Day 2 bar MUST be 100%, Day 1 ~12%
  expect(bars[1].style.height).toBe("100%");
  expect(bars[0].style.height).toBe("12%");
});

test("Cross-source delete reviews each source separately, preserves shared project folders, and retries failed group only", async () => {
  const user = userEvent.setup();
  let agDeleteCalls = 0;
  const operate = vi.fn(async (req) => {
    if (req.action === "planDelete") {
      return {
        token: `tok-${req.provider}`,
        sessions: [{ id: req.ids[0], title: `${req.provider} Main`, subagent: false }],
        paths: [],
        remaining: 0,
      } as never;
    }
    if (req.action === "delete" && req.provider === "antigravity") {
      agDeleteCalls += 1;
      if (agDeleteCalls === 1) throw new Error("Antigravity locked");
    }
    return { message: `Deleted ${req.provider}` } as never;
  });
  const api: Gateway = { ...demoGateway, operate };
  render(<App gateway={api} initialPage="manage" />);

  await user.click(await screen.findByRole("checkbox", { name: "选择 Codex 对话管理功能" }));
  await user.click(screen.getByRole("checkbox", { name: "选择 Antigravity 对话管理功能" }));
  await user.click(screen.getByRole("button", { name: "删除所选" }));

  const dialog = screen.getByRole("dialog", { name: "逐来源删除确认" });
  expect(within(dialog).getByText(/完整保留共享项目代码目录/)).toBeTruthy();

  // Review all scopes -> calls planDelete for both providers with projectMode: "none"
  await user.click(within(dialog).getByRole("button", { name: "逐组核对全部范围" }));
  await within(dialog).findByText("codex Main");
  await within(dialog).findByText("antigravity Main");
  expect(operate).toHaveBeenCalledWith(
    expect.objectContaining({ action: "planDelete", provider: "codex", projectMode: "none" }),
  );
  expect(operate).toHaveBeenCalledWith(
    expect.objectContaining({ action: "planDelete", provider: "antigravity", projectMode: "none" }),
  );

  // Execute -> Codex succeeds, Antigravity fails -> only Antigravity needs re-review & retry
  await user.click(within(dialog).getByRole("button", { name: "按组确认移入回收站" }));
  await within(dialog).findByText(/1 组已完成，1 组失败/);

  await user.click(within(dialog).getByRole("button", { name: /核对范围 \(Antigravity\)/ }));
  await user.click(within(dialog).getByRole("button", { name: "重试失败组" }));
  await within(dialog).findByText(/全部 2 个来源的删除操作已完成/);
  // Codex delete was called ONLY ONCE (never retried!)
  const codexDeletes = operate.mock.calls.filter(
    ([r]) => r.action === "delete" && r.provider === "codex",
  );
  expect(codexDeletes).toHaveLength(1);
});
