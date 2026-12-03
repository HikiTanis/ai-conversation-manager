// @vitest-environment jsdom
import { beforeEach, afterEach, expect, test, vi } from "vitest";
import {
  render,
  screen,
  cleanup,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { demoCatalog } from "./demo";
import { filterSessions, type Gateway, type Catalog } from "./types";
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
function fakeGateway(): Gateway {
  return {
    read: vi.fn(
      async (r) =>
        (r.action === "list"
          ? demoCatalog(r.provider)
          : r.action === "storage"
            ? { bytes: 1000, files: 2, directories: 0, skipped: 0 }
            : {
                messages: [
                  {
                    role: "user",
                    text: "<script>unsafe</script>",
                    time: "12:00",
                    truncated: false,
                  },
                ],
                total: 1,
                hasMore: false,
                nextOffset: 1,
              }) as never,
    ),
  };
}
test("archive, subagent, ID and path filters retain original grouping", () => {
  const sessions = demoCatalog("codex").projects[0].sessions;
  expect(filterSessions(sessions, "main", "archived", "")).toHaveLength(1);
  expect(
    filterSessions(sessions, "subagent", "active", "child-demo"),
  ).toHaveLength(1);
  expect(filterSessions(sessions, "main", "active", "sessions/")).toHaveLength(
    1,
  );
  expect(filterSessions(sessions, "main", "active", "no match")).toHaveLength(
    0,
  );
});

test("project search preserves conversation selection and full backup includes its project", async () => {
  const api = fakeGateway(),
    user = userEvent.setup();
  api.operate = vi.fn(async () => ({ message: "Backup done" }) as never);
  render(<App gateway={api} />);
  await screen.findByText("Codex 对话管理功能");
  expect(screen.queryByRole("textbox", { name: "备份输出文件" })).toBeNull();
  await user.click(
    screen.getByRole("checkbox", { name: "选择 Codex 对话管理功能" }),
  );
  const search = screen.getByRole("textbox", { name: "搜索项目" });
  await user.type(search, "no-such-project");
  expect(screen.getByText("没有匹配的项目")).toBeTruthy();
  expect(screen.getByText(/已选 1 条，可备份 1 条，将生成 1 个包/)).toBeTruthy();
  await user.clear(search);
  await user.click(screen.getByRole("button", { name: "备份所选对话…" }));
  const dialog = screen.getByRole("dialog", { name: "创建备份" });
  expect(within(dialog).getByText("本次备份 1 条对话")).toBeTruthy();
  await user.click(within(dialog).getByRole("button", { name: "项目 + 对话" }));
  expect(within(dialog).getByText("本次备份 3 条对话")).toBeTruthy();
  await user.type(
    within(dialog).getByRole("textbox", { name: "备份输出文件" }),
    "E:\\selected.codexproject",
  );
  await user.click(within(dialog).getByRole("button", { name: "创建备份" }));
  expect(api.operate).toHaveBeenLastCalledWith(
    expect.objectContaining({
      action: "backup",
      ids: [],
      includeFiles: true,
      projectIds: [demoCatalog("codex").projects[0].id],
    }),
  );
});
test("switching inline source filter preserves cross-source selections and supports archive filtering", async () => {
  const user = userEvent.setup();
  render(<App gateway={fakeGateway()} />);
  await screen.findByText("Codex 对话管理功能");
  await user.click(
    screen.getByRole("checkbox", { name: "选择 Codex 对话管理功能" }),
  );
  expect(screen.getByText(/已选 1 条，可备份 1 条/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "DSH" }));
  await screen.findByText("DSH 对话管理功能");
  // Cross-source selection is preserved across inline source filter changes and reported honestly
  expect(screen.getByText(/已选 1 条，可备份 1 条/)).toBeTruthy();
  expect(screen.getByText(/含 1 条在当前筛选之外/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "已归档 (1)" }));
  expect(screen.queryByText("DSH 对话管理功能")).toBeNull();
  expect(screen.getByText("DSH 已归档的界面方案")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Codex" }));
  await user.click(screen.getByRole("button", { name: "全部 (2)" }));
  await screen.findByText("Codex 对话管理功能");
});
test("preview treats conversation content as text and exposes no write command", async () => {
  const api = fakeGateway(),
    user = userEvent.setup();
  render(<App gateway={api} />);
  await screen.findByText("Codex 对话管理功能");
  await user.click(screen.getAllByRole("button", { name: "查看" })[0]);
  await screen.findByText("<script>unsafe</script>");
  expect(document.querySelector("dialog script")).toBeNull();
  expect(
    (screen.getByRole("button", { name: "删除所选" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  await user.click(screen.getByRole("button", { name: "关闭预览" }));
  expect(document.querySelector(".preview-dialog[open]")).toBeNull();
});

test("Antigravity restores the provider preference, routes previews and shows its own data folder", async () => {
  localStorage.setItem("preview.provider", "antigravity");
  localStorage.setItem("preview.language", "en");
  const user = userEvent.setup(),
    api = fakeGateway();
  render(<App gateway={api} />);
  await screen.findByText("Antigravity 对话管理功能");
  expect(
    screen
      .getByRole("button", { name: "Antigravity" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(await screen.findByText(/Project files: 1000 B/)).toBeTruthy();
  await user.click(screen.getAllByRole("button", { name: "View" })[0]);
  await screen.findByText("<script>unsafe</script>");
  expect(api.read).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "preview",
      provider: "antigravity",
      home: "演示数据 / Antigravity",
      id: "main-demo",
      sessionPath: "conversations/main-demo.db",
    }),
  );
  await user.click(screen.getByRole("button", { name: "Close preview" }));
  await user.click(
    screen.getByRole("button", { name: "Settings and maintenance" }),
  );
  expect(screen.getByRole("button", { name: "Recover" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Data folder" }));
  const folder = screen.getByRole("textbox", { name: /Absolute data folder/ });
  expect(folder.getAttribute("placeholder")).toContain(".gemini\\antigravity");
  await user.clear(folder);
  await user.type(folder, "E:\\antigravity-test");
  await user.click(screen.getByRole("button", { name: "Read folder" }));
  expect(api.read).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "list",
      provider: "antigravity",
      home: "E:\\antigravity-test",
    }),
  );
  await user.click(screen.getByRole("button", { name: "DSH" }));
  await screen.findByText("DSH 对话管理功能");
  expect(api.read).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "list",
      provider: "dsh",
      home: "",
    }),
  );
});
test("loading blocks provider changes and a failed read allows retry", async () => {
  const rejects: ((error: Error) => void)[] = [];
  const api: Gateway = {
    read: vi.fn(
      () =>
        new Promise<never>((_resolve, r) => {
          rejects.push(r);
        }),
    ),
  };
  render(<App gateway={api} />);
  expect(
    (screen.getByRole("button", { name: "DSH" }) as HTMLButtonElement).disabled,
  ).toBe(true);
  rejects.forEach((r) => r(new Error("Synthetic read error")));
  await screen.findByRole("alert");
  await waitFor(() =>
    expect(
      (screen.getByRole("button", { name: "DSH" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false),
  );
  expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
});
test("late responses from an unmounted provider view are ignored", async () => {
  let resolve!: (value: Catalog) => void;
  const api: Gateway = {
    read: vi.fn(
      () =>
        new Promise<Catalog>((r) => {
          resolve = r;
        }) as never,
    ),
  };
  const mounted = render(<App gateway={api} />);
  mounted.unmount();
  resolve(demoCatalog("codex"));
  await Promise.resolve();
  expect(screen.queryByText("Codex 对话管理功能")).toBeNull();
});

test("deletion requires a reviewed descendant scope and sends its token", async () => {
  const user = userEvent.setup();
  const api = fakeGateway();
  api.operate = vi.fn(
    async (r) =>
      (r.action === "planDelete"
        ? {
            token: "reviewed-token",
            sessions: [
              { id: "main-demo", title: "Main", subagent: false },
              { id: "child-demo", title: "Child", subagent: true },
            ],
            paths: [],
            remaining: 0,
          }
        : { message: "Deleted" }) as never,
  );
  render(<App gateway={api} />);
  await screen.findByText("Codex 对话管理功能");
  await user.click(
    screen.getByRole("checkbox", { name: "选择 Codex 对话管理功能" }),
  );
  await user.click(screen.getByRole("button", { name: "删除所选" }));
  expect(screen.queryByRole("button", { name: "确认移入回收站" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "核对删除范围" }));
  await screen.findByText("Child");
  await user.click(screen.getByRole("button", { name: "确认移入回收站" }));
  await screen.findByText("Deleted");
  expect(api.operate).toHaveBeenLastCalledWith(
    expect.objectContaining({
      action: "delete",
      token: "reviewed-token",
      ids: ["main-demo"],
    }),
  );
});

test("changing deletion options invalidates the reviewed scope", async () => {
  const user = userEvent.setup(),
    api = fakeGateway();
  api.operate = vi.fn(
    async () =>
      ({ token: "old", sessions: [], paths: [], remaining: 0 }) as never,
  );
  render(<App gateway={api} />);
  await screen.findByText("Codex 对话管理功能");
  await user.click(
    screen.getByRole("checkbox", { name: "选择 Codex 对话管理功能" }),
  );
  await user.click(screen.getByRole("button", { name: "删除所选" }));
  await user.click(screen.getByRole("button", { name: "核对删除范围" }));
  await screen.findByRole("button", { name: "确认移入回收站" });
  await user.click(screen.getByRole("checkbox", { name: /永久删除对话/ }));
  expect(screen.queryByRole("button", { name: "确认永久删除" })).toBeNull();
  expect(api.operate).toHaveBeenCalledTimes(1);
});

test("cross-project backup selections survive navigation while delete is limited to visible results", async () => {
  const user = userEvent.setup(),
    api = fakeGateway();
  const catalog = demoCatalog("codex");
  catalog.projects[1].sessions = [
    {
      ...catalog.projects[0].sessions[0],
      id: "other-main",
      title: "Other conversation",
    },
  ];
  api.read = vi.fn(
    async (r) =>
      (r.action === "list"
        ? r.provider === "codex"
          ? catalog
          : { provider: r.provider, home: "", projects: [], warnings: [] }
        : { bytes: 0, files: 0 }) as never,
  );
  api.operate = vi.fn(
    async (r) =>
      (r.action === "planDelete"
        ? { token: "scope", sessions: [], paths: [], remaining: 0 }
        : { message: "Backup done" }) as never,
  );
  render(<App gateway={api} />);
  await screen.findByText("Codex 对话管理功能");
  await user.click(
    screen.getByRole("checkbox", { name: "选择 Codex 对话管理功能" }),
  );
  await user.click(screen.getByRole("button", { name: /空项目/ }));
  await user.click(
    screen.getByRole("checkbox", { name: "选择 Other conversation" }),
  );
  expect(screen.getByText(/已选 2 条，可备份 2 条，将生成 1 个包/)).toBeTruthy();
  await user.type(screen.getByRole("textbox", { name: "筛选对话" }), "hidden");
  expect(
    (screen.getByRole("button", { name: "删除所选" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  await user.clear(screen.getByRole("textbox", { name: "筛选对话" }));
  await user.click(screen.getByRole("button", { name: "删除所选" }));
  await user.click(screen.getByRole("button", { name: "核对删除范围" }));
  expect(api.operate).toHaveBeenLastCalledWith(
    expect.objectContaining({
      action: "planDelete",
      ids: ["other-main"],
      batch: true,
    }),
  );
  await user.click(screen.getByRole("button", { name: "关闭操作窗口" }));
  await user.click(screen.getByRole("button", { name: "备份所选对话…" }));
  const dialog = screen.getByRole("dialog", { name: "创建备份" });
  await user.type(within(dialog).getByRole("textbox"), "E:\\backup.codexchat");
  await user.click(within(dialog).getByRole("button", { name: "创建备份" }));
  await screen.findByText("Backup done");
  expect(api.operate).toHaveBeenLastCalledWith(
    expect.objectContaining({
      action: "backup",
      ids: ["main-demo", "other-main"],
      projectIds: [],
      includeFiles: false,
    }),
  );
});

test("package summary enables file restoration and suggests the target before import", async () => {
  const user = userEvent.setup(),
    api = fakeGateway();
  api.operate = vi.fn(
    async (r) =>
      (r.action === "packageInfo"
        ? {
            raw: false,
            created: "2026-10-15",
            bytes: 2048,
            mainCount: 2,
            subagentCount: 1,
            projects: [
              {
                title: "Packed project",
                path: "D:\\old",
                targetFolder: "project",
                hasFiles: true,
              },
            ],
            hasFiles: true,
            fileCount: 4,
            fileBytes: 8000,
            suggestedTarget: "E:\\restored",
          }
        : { message: "Inspected" }) as never,
  );
  render(<App gateway={api} />);
  await screen.findByText("Codex 对话管理功能");
  await user.click(screen.getByRole("button", { name: "导入与恢复" }));
  await user.type(
    screen.getByRole("textbox", { name: "备份包" }),
    "E:\\test.codexproject",
  );
  await screen.findByText("Packed project");
  expect(
    (
      screen.getByRole("checkbox", {
        name: "还原包内项目文件",
      }) as HTMLInputElement
    ).checked,
  ).toBe(true);
  expect(
    (screen.getByRole("textbox", { name: "目标项目目录" }) as HTMLInputElement)
      .value,
  ).toBe("E:\\restored");
  await user.click(screen.getByRole("button", { name: "先检查（不写入）" }));
  expect(api.operate).toHaveBeenLastCalledWith(
    expect.objectContaining({
      action: "inspect",
      restoreFiles: true,
      target: "E:\\restored",
      conflict: "empty",
    }),
  );
});

test("Antigravity can inspect and import a conversation backup without project mapping or copying IDs", async () => {
  localStorage.setItem("preview.provider", "antigravity");
  const user = userEvent.setup(),
    api = fakeGateway();
  api.operate = vi.fn(
    async (r) =>
      (r.action === "packageInfo"
        ? {
            raw: false,
            created: "2026-12-02",
            bytes: 2048,
            mainCount: 1,
            subagentCount: 0,
            projects: [
              { title: "Test project", path: "D:\\project", hasFiles: false },
            ],
            hasFiles: false,
            fileCount: 0,
            fileBytes: 0,
            suggestedTarget: "",
          }
        : { message: "Completed" }) as never,
  );
  render(<App gateway={api} />);
  await screen.findByText("Antigravity 对话管理功能");
  await user.click(screen.getByRole("button", { name: "导入与恢复" }));
  await user.type(
    screen.getByRole("textbox", { name: "备份包" }),
    "E:\\test.agchat",
  );
  await screen.findByText("Test project");
  expect(
    screen.queryByRole("checkbox", { name: /映射到新的项目目录/ }),
  ).toBeNull();
  expect(screen.queryByRole("combobox", { name: "对话冲突策略" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "先检查（不写入）" }));
  const request = {
    package: "E:\\test.agchat",
    provider: "antigravity",
    map: false,
    target: "",
    restoreFiles: false,
  };
  expect(api.operate).toHaveBeenLastCalledWith(
    expect.objectContaining({ ...request, action: "inspect" }),
  );
  await user.click(screen.getByRole("button", { name: "关闭操作窗口" }));
  await user.click(screen.getByRole("button", { name: "开始导入…" }));
  await user.click(screen.getByRole("button", { name: "确认执行" }));
  expect(api.operate).toHaveBeenLastCalledWith(
    expect.objectContaining({ ...request, action: "import" }),
  );
  expect(vi.mocked(api.operate).mock.lastCall?.[0].mode).toBeUndefined();
});

test("repair protects live descendants and can locate the child for follow-up", async () => {
  const user = userEvent.setup(),
    api = fakeGateway();
  api.operate = vi.fn(
    async () =>
      ({
        token: "repair",
        ids: [],
        snapshotCount: 0,
        cacheCleanup: false,
        blocked: [
          {
            id: "child-demo",
            rootId: "main-demo",
            title: "Live child",
            path: "sessions/child-demo.jsonl",
          },
        ],
      }) as never,
  );
  render(<App gateway={api} />);
  await screen.findByText("Codex 对话管理功能");
  await user.click(screen.getByRole("button", { name: "设置与维护" }));
  await user.click(screen.getByRole("button", { name: "检查修复" }));
  await screen.findByText("Live child");
  expect(screen.queryByRole("button", { name: "确认执行" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "定位子代理" }));
  expect(
    (screen.getByRole("textbox", { name: "筛选对话" }) as HTMLInputElement)
      .value,
  ).toBe("child-demo");
  expect(
    (
      screen.getByRole("checkbox", {
        name: "选择 Codex 子代理检查",
      }) as HTMLInputElement
    ).checked,
  ).toBe(true);
  expect(api.operate).toHaveBeenCalledTimes(1);
});

test("permanent project deletion requires its typed folder name", async () => {
  const user = userEvent.setup(),
    api = fakeGateway();
  api.operate = vi.fn(
    async (r) =>
      (r.action === "planDelete"
        ? {
            token: "scope",
            sessions: [{ id: "main-demo", title: "Main", subagent: false }],
            paths: ["E:\\project-to-delete"],
            remaining: 1,
          }
        : { message: "Deleted safely" }) as never,
  );
  render(<App gateway={api} />);
  await screen.findByText("Codex 对话管理功能");
  await user.click(screen.getAllByRole("button", { name: "对话操作" })[0]);
  await user.click(screen.getByRole("button", { name: "删除…" }));
  await user.click(screen.getByRole("combobox", { name: "关联项目目录" }));
  await user.click(screen.getByRole("option", { name: "永久递归删除" }));
  await user.click(screen.getByRole("button", { name: "核对删除范围" }));
  const confirmation = await screen.findByRole("textbox", {
    name: "永久删除项目确认",
  });
  const execute = screen.getByRole("button", {
    name: "确认永久删除项目并回收对话",
  }) as HTMLButtonElement;
  expect(execute.disabled).toBe(true);
  await user.type(confirmation, "wrong");
  expect(execute.disabled).toBe(true);
  await user.clear(confirmation);
  await user.type(confirmation, "project-to-delete");
  await user.click(execute);
  expect(api.operate).toHaveBeenLastCalledWith(
    expect.objectContaining({
      action: "delete",
      projectMode: "permanent",
      projectConfirmation: "project-to-delete",
      token: "scope",
    }),
  );
});

test("read-only diagnostics never offer deletion confirmation", async () => {
  const user = userEvent.setup(),
    api = fakeGateway();
  api.operate = vi.fn(
    async () =>
      ({
        token: "read-only",
        ids: [],
        snapshotCount: 0,
        cacheCleanup: false,
        blocked: [],
        diagnostic: "All history preserved",
      }) as never,
  );
  render(<App gateway={api} />);
  await screen.findByText("Codex 对话管理功能");
  await user.click(screen.getByRole("button", { name: "设置与维护" }));
  await user.click(screen.getByRole("button", { name: "检查修复" }));
  await screen.findByText("All history preserved");
  expect(screen.queryByRole("button", { name: "确认执行" })).toBeNull();
  expect(api.operate).toHaveBeenCalledTimes(1);
});

test("Antigravity trash verifies the original folder before enabling its confirmation", async () => {
  localStorage.setItem("preview.provider", "antigravity");
  const user = userEvent.setup(),
    api = fakeGateway();
  const folder = "E:\\verified-project";
  api.operate = vi.fn(async (r) => {
    if (r.action === "trash")
      return {
        items: [
          {
            id: "legacy",
            title: "Old batch",
            path: folder,
            bytes: 200,
            deleted: "2026-12-01",
            projectHandled: true,
          },
          {
            id: "current",
            title: "New batch",
            path: folder,
            bytes: 200,
            deleted: "2026-12-02",
            projectHandled: false,
          },
        ],
      } as never;
    if (r.action === "planTrashProject")
      return { path: folder, token: "folder-proof" } as never;
    return { message: "Folder processed" } as never;
  });
  render(<App gateway={api} />);
  await screen.findByText("Antigravity 对话管理功能");
  await user.click(screen.getByRole("button", { name: "回收站" }));
  const buttons = await screen.findAllByRole("button", {
    name: "处理项目目录…",
  });
  expect((buttons[0] as HTMLButtonElement).disabled).toBe(true);
  await user.click(buttons[1]);
  expect(api.operate).toHaveBeenLastCalledWith(
    expect.objectContaining({
      provider: "antigravity",
      action: "planTrashProject",
      id: "current",
    }),
  );
  await user.click(screen.getByRole("combobox", { name: "项目目录处理方式" }));
  await user.click(screen.getByRole("option", { name: "永久递归删除" }));
  const confirm = screen.getByRole("button", {
    name: "确认执行",
  }) as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);
  await user.type(
    screen.getByRole("textbox", { name: "永久删除项目确认" }),
    "verified-project",
  );
  await user.click(confirm);
  expect(api.operate).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "trashProject",
      id: "current",
      token: "folder-proof",
      projectMode: "permanent",
      projectConfirmation: "verified-project",
    }),
  );
});
