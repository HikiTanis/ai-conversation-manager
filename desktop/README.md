# PrismDeck (AI Conversation Manager v3.0) · 桌面开发说明

本目录是 **PrismDeck（原 AI Conversation Manager）** 正式桌面应用：React 19 + TypeScript 液态玻璃界面、Tauri 2 + Rust 遥测与宿主内核。用户文档见 [中文首页](../README.md)，整体架构见 [架构说明](../docs/ARCHITECTURE.md)。

## 开发环境

Windows x64、Node.js 24、.NET SDK 8、Rust stable MSVC、Microsoft C++ Build Tools（Desktop development with C++）。运行程序另需 .NET Framework 4.8 和 WebView2。

在仓库根目录运行：

```powershell
# 构建界面、兼容引擎与桌面程序，并运行前端／桥接／Rust／更新器冒烟测试
.\desktop\scripts\build.ps1

# 完整发布级构建、全量测试与 NSIS/Portable 打包校验（无交互桌面的 CI 使用 -SkipUiTests）
.\scripts\package.ps1 -SkipUiTests
```

桌面可运行目录输出在 `artifacts/desktop/`，发行文件输出在 `release/v<version>/`。仓库根 `VERSION` 必须与 `desktop/package.json`、`desktop/package-lock.json`、`desktop/src-tauri/Cargo.toml`、`desktop/src-tauri/Cargo.lock`、`desktop/src-tauri/tauri.conf.json` 完全一致。

在 `desktop/` 目录日常开发：

```powershell
npm ci
npm run prepare:engine
npm run desktop:dev
```

浏览器纯前端演示：`npm run dev`（使用 [demo.ts](src/demo.ts) 合成数据，不读取本机真实对话）。

## 验证命令

```powershell
# 在 desktop/ 目录运行
npm run build
npm test
npm run test:bridge
cargo test --manifest-path src-tauri/Cargo.toml --locked
```

- `npm test`（Vitest + Testing Library）：覆盖统一跨软件对话库分组/筛选/勾选、跨来源分组备份/删除及失败组重试、实时驾驶舱数据一致性与跳转返回、1:1 用量历史图表与热力图联动、实时流隔离以及软件更新交互。
- `npm run test:bridge`：使用隔离合成目录，验证 Codex、DSH、Antigravity 的备份、导入、删除、恢复、Zstandard 与短路径回归。
- `cargo test --locked`：验证 Rust 遥测统计、项目归因、历史聚合、FTS5 索引、动态 Harness 注册表与更新器安全校验（含预发布版本比较）。

## 目录与核心模块

- **前端 (`desktop/src/`)**
  - `App.tsx`：极简导航、并发加载全部 6 大 Harness、统一对话库工作区、精确跳转与状态保留。
  - `unifiedVault.ts`：按规范化工作区路径聚合跨软件项目、复合会话标识与跨来源选中汇总。
  - `CockpitView.tsx`：图形化实时驾驶舱（速度表盘、实时曲线、同心缓存环、多源占比与额度弧、项目排行、活跃脉冲）。
  - `UsageHistoryView.tsx`：`ResizeObserver` 1:1 复合柱线图、联动每日热力图、模型占比环图、推理强度分布与 CSV 导出。
  - `Operations.tsx`：独立「备份所选对话…」与「备份整个项目及文件…」、多来源分组备份/删除/归档与仅重试失败组。
  - `ConversationView.tsx` & `components/MarkdownText.tsx`：虚拟滚动连续阅读、数字导航、安全 Markdown 排版与 `.md` 导出。
  - `SearchAndPrivacyView.tsx`：跨 6 源 FTS5 搜索（`Ctrl+K`）、离线开关、玻璃外观设置与来源目录管理。
  - `PopoverView.tsx`、`OrbHudView.tsx`、`HudView.tsx`、`TaskbarWidgetView.tsx`、`liveTelemetry.tsx`：实时订阅上下文与悬浮/托盘/任务栏多窗口界面。
- **Rust 宿主 (`desktop/src-tauri/src/`)**
  - `main.rs`：类型化 IPC、命令白名单、进程隔离、操作锁与关闭保护。
  - `harnesses.rs` / `telemetry.rs` / `opencode_live.rs`：6 大 Harness 注册表、本地遥测与 OpenCode 实时流。
  - `history.rs` / `report_cache.rs` / `search_index.rs`：全历史聚合、缓存与本地 SQLite FTS5 搜索索引。
  - `window_shell.rs` / `updater.rs`：Windows Acrylic/Mica 材质、托盘与多窗口管理、SHA-256 校验更新器。
- **兼容写入引擎 (`src/CodexConversationManager/` & `adapters/`)**
  - `DesktopReadBridge.cs` / `DesktopPreviewCache.cs` / `DesktopOperations.cs` / `DesktopPackages.cs`：复用经验证的 C# Codex 与 Node DSH/Antigravity 存储事务。

## 打包

`desktop/scripts/package.ps1` 生成 NSIS 安装包（`PrismDeck`）、便携 ZIP、`SHA256SUMS.txt` 与 `update.json`（自动识别语义化预发布并标记 `prerelease: true`），附带 Node.js 运行时、C# 引擎依赖与全部第三方许可证。已有最新构建可传 `-SkipBuild`。

默认正式打包入口为仓库根目录 `scripts/package.ps1`。切勿将 `engine/`、`target/`、`dist/`、`release/` 或真实本地数据提交到 Git。
