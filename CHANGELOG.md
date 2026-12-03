# Changelog

## 3.0.0-beta.2

六来源实时测速、Codex 响应用量去重、OpenCode 会话导入与回收站、Windows 任务栏停靠与浮窗拖动。详见 [Beta 2 发布说明](docs/releases/v3.0.0-beta.2.md)。

All notable changes are documented here. The project follows semantic versioning for public releases.

## [3.0.0-beta.1] - 2026-12-03（测试版 / Pre-release）

### 品牌升级与视觉体验

- 正式升级展示名为 **PrismDeck（棱镜台）**，作为 `AI Conversation Manager` 的 v3.0 公开测试版在原仓库持续演进；保留原有应用标识、历史备份格式与旧版 Windows 更新器升级链兼容。
- 全面落地 Liquid Glass 液态玻璃视觉体系，支持 Windows 11 原生 Acrylic/Mica 材质、浅/深双玻璃主题、透明度档位与零模糊虚拟滚动；新增系统托盘弹出浮窗（支持图钉固定）、透明置顶悬浮球（Orb HUD）与任务栏状态贴片。

### 多 Harness 统一工作区与实时观测

- 新增 **OpenCode**、**Claude Code**、**Gemini CLI** 三个新来源（本测试版只读观测、搜索与历史统计），并与现有 **Codex**、**Google Antigravity**、**DeepSeek Harness（DSH）** 统一接入动态 Harness 注册表。
- 移除侧栏割裂的软件切换器，升级为**统一跨软件对话库**：默认按规范化工作区路径跨软件聚合（支持切换「按时间线」并记忆偏好，同名目录显示路径尾段，无路径归入「未关联项目」），采用复合会话标识避免跨来源冲突。
- 支持跨来源/跨筛选保留勾选，清晰区分「备份所选对话…」与独立的「备份整个项目及文件…」；多来源备份按可写来源分别成包，多来源删除逐来源预览且默认保留共享项目目录，任意分组失败时支持仅重试失败组。
- 重构图形化**实时驾驶舱**：双玻璃速度表与 1/2/5 分钟实时曲线、同源可核对的近期 Token 同心环（明确标注扫描窗口范围）、多源占比彩条与零凭据订阅额度弧形表（Codex 本地 `5h / 7d` + 可选 Claude Code statusline）、按工作区聚合的多源项目消耗排行，支持点击直达对应项目与会话原文并返回保留筛选状态。
- 重构**用量历史分析台**：彩色来源筛选胶囊、严格由 `requests` 驱动的模型调用脉冲微图、保留缺失断点的平均速度曲线、基于 `ResizeObserver` 的 1:1 像素坐标双轴复合图、联动每日活跃度热力图、交互式模型占比环图与 CSV 导出。
- 新增基于本地 SQLite FTS5 的可选正文索引（Codex、Antigravity、OpenCode、Claude Code 和 Gemini CLI，`Ctrl+K`）、Markdown 阅读器（代码复制、思考/工具折叠、复制已加载消息为 Markdown）及一键离线模式。

### 更新器与发布链路

- 更新器支持当前版本为语义化预发布版本（如 `3.0.0-beta.1`），稳定版用户不受 Pre-release 干扰，测试版在未来 `v3.0.0` 正式版发布后可自动检测升级。
- 发布脚本、`.csproj` 与 GitHub Actions 支持语义化 Pre-release 打包与校验。完整说明见 [v3.0.0-beta.1 发布说明](docs/releases/v3.0.0-beta.1.md)。

## [2.2.1] - 2026-12-02

- 发布 Antigravity 支持，兼容 Windows 为临时目录或数据目录使用的 8.3 短路径。完整功能与导入限制见 [发布说明](docs/releases/v2.2.1.md)。

## [2.2.0] - 2026-12-02（源码标签）

- 新增 Google Antigravity 2.37.0 桌面数据源，支持会话预览、归档、备份与导入、删除和回收站恢复。
- `.agchat` 和 `.agproject` 保留原会话 ID 和项目归属。详见 [发布说明](docs/releases/v2.2.0.md)。

## [2.1.2] - 2026-12-01

- 完整预览与备份分页对话及分叉引用的历史，保护其他对话仍在引用的文件。
- 导入和恢复识别 Codex 原生项目归属，侧栏和时间线清理限定到本地主机。

## [2.1.1] - 2026-11-05

- 修复新版 Codex 桌面端使用 sqlite/codex.db 时，删除会话后侧栏条目残留的问题。优先处理正式版目录，旧环境继续兼容 codex-dev.db。
- 增加新旧目录并存、指定条目删除、无关条目保留和回收站备份的回归验证。
- 已产生的历史残留需要按具体会话核对；不会根据文件缺失自动批量清理。

## [2.1.0] - 2026-10-28

- 启动时后台检查 GitHub 最新正式版；发现更新后显示版本和说明，用户确认后才下载、安装并重启。支持关闭自动检查和手动重新检查。
- 安装版调用 NSIS 原目录升级；便携版校验完整包后替换程序文件，保留旧文件备份，替换失败时回滚。
- 更新下载核对 GitHub 资产 SHA-256 和文件大小，拒绝错误来源、预发布版本、降级、越界压缩路径及不完整文件。
- 更新与会话写入操作互斥；失败保留可重试入口；菜单显示实际构建版本。

## [2.0.3] - 2026-10-23

- 识别旧版侧栏修复生成的单行占位文件与同名压缩原件；删除前备份两份文件，恢复时以原件作为索引入口。
- 修复 Codex 同一会话的多个分页文件被误判为重复 ID、阻塞删除的问题；删除范围核对包含全部分页文件。
- 回收站按会话保存分页文件组，恢复前校验整组内容与冲突，清空时仅处理该组备份。
- 会话列表优先采用 Codex 当前索引指向的分页文件，删除确认显示涉及的文件数。

## [2.0.2] - 2026-10-23

- 修复 2.0.1 删除范围与恢复身份检查误用导入完整性校验，导致本地非零起始 ordinal 的分页片段阻塞删除的问题。
- 身份扫描仅读取并验证 session_meta、会话 ID 与父子关系；保留重复 ID、路径、范围和导入完整性保护。
- 增加 ordinal 1604 的普通/压缩片段回归：无关片段不阻塞删除，选中片段先保留原始备份，独立导入继续严格校验。

## [2.0.1] - 2026-10-23

- 侧栏检查改为只读诊断；识别压缩副本，停用旧修复记录的删除与缓存清理行为。
- 删除调用失败时保留暂存备份；清空旧回收站条目不再删除同 ID 的当前索引或恢复快照。
- 恢复检查压缩副本和全目录同 ID 冲突；删除前核对完整父子范围。
- 导入核对内容哈希、限制回滚和快照清理范围；项目文件原子替换捕获并保留并发修改。
- DSH 合并保留目标独有附件，拒绝同名不同内容的附件；计划与写入前核对内容指纹。
- 增加数据丢失故障注入、压缩索引及只读诊断回归测试。详见 docs/DATA-SAFETY-AUDIT.md。

## [2.0.0] - 2026-10-16

### 架构全面升级

- 正式更名为 AI Conversation Manager（AI 对话管理器），统一 Codex 与 DSH 的对话及项目管理；默认 README 改为中文，英文见 README.en.md。
- 正式桌面界面改为 React + TypeScript，宿主改为 Tauri + Rust，通过独立读写桥接复用 C# / Node 存储引擎；保留备份格式、事务和恢复能力。

### 新增与改进

- 统一项目侧栏、跨项目勾选、备份、包摘要、导入映射、合并／独立副本、回收站及维护入口。
- 连续虚拟滚动、完整数字导航、提问／回答悬停摘录与跨进程磁盘缓存；源变化后缓存失效。
- 支持 Codex .jsonl.zst 预览、完整解压备份、压缩导入、父子 ID 重写和压缩目标事务合并。
- 删除范围确认、过期范围拒绝、多实例写入互斥与操作期间关闭保护。
- 正式 NSIS 安装包、便携 ZIP、Node 运行时、第三方许可证、SHA-256 与自动发布校验。

详细变更、升级方式与兼容边界见 [v2.0.0 更新说明](docs/releases/v2.0.0.md)。Windows x64；仍保留 C# / Node 引擎，未宣称跨平台或全 Rust 重写。

## [1.1.0] - 2026-10-12

### Added

- Unified Codex / DeepSeek Harness provider switching in the original window, with remembered selection and isolated list/import state.
- All / Active / Archived filters for both providers, plus native DSH archive/unarchive actions.
- DSH workspace v2/session v4 JSONL and multi-frame Zstandard support, descendant deletion, batch trash/restore, permanent purge and interrupted transaction recovery.
- DSH `.dshchat` / `.dshproject` backup and inspection, mapped import, lineage merge, independent copy and conversation rollback.
- Synthetic Node storage/package tests and bilingual provider-switch, preview and backup regressions.

### Changed

- Organized provider adapters under `Providers` and `adapters/dsh`, and UI regressions under `tests/ui`; excluded the standalone prototype and developer artifacts.
- Retained existing Codex engine and formal/legacy formats; rejected cross-provider packages and protected both data roots during project operations.
- Updated portable assets, Node-enabled CI, bilingual documentation and v1.1.0 release notes.
- Improved compact layout so the archive toolbar still leaves room for conversation cards; refresh the list after trash restoration.

### Compatibility

- Codex archive state is filterable; changing it still requires the Codex client. Codex `.jsonl.zst` remains metadata-only.
- DSH targets Desktop 0.2.0-rc.2 with Node Zstandard support. Log reads/decoded output are limited to 128 MiB and previews to 2 million characters.
- DSH real-session writes, restart and resumption are not yet verified end to end. Project-file restore is not fully rolled back by a later conversation import failure.
## [1.0.3] - 2026-09-01

### Fixed

- Simplified conversation preview to one automatic layout: it opens nearly full-size and follows the main window with the same 16-pixel outer inset at every size.
- Removed the preview-only maximize, drag, and edge-resize controls so the window no longer exposes competing layout states.
- Made the message area use the available width with fixed content margins instead of adding progressively larger empty side areas on wide screens.
- Extended the conversation scroller to the footer boundary and corrected the thumb rendering at the bottom of long conversations.
- Kept the main window inside the active monitor work area so the preview footer and actions remain above the Windows taskbar.
- Added Chinese and English render coverage for normal, resized, maximized-main-window, subagent, and long-conversation previews.

## [1.0.2] - 2026-09-01

### Fixed

- Made the GitHub Release workflow detect an absent release without treating the expected lookup result as a fatal PowerShell error.
- Made reruns safely edit an existing release and replace its assets, while first-time runs create the release normally.

## [1.0.1] - 2026-09-01

### Changed

- Renamed the product to **Codex Conversation Manager** and the Chinese display name to **Codex 对话与项目管理器**, reflecting its conversation and project management scope.
- Renamed the solution, source project, executable, portable ZIP, and GitHub-facing release artifacts consistently.
- Preserved access to existing app trash, transaction metadata, lineage markers, and the saved language preference from the former application data directory.

## [1.0.0] - 2026-08-31

### Initial release

- Unified local management for Codex projects, main conversations, and subagent conversations, including time, size, Thread ID, actual path, and per-project storage totals.
- Project-path reassociation after a project is renamed, moved, or copied.
- Multi-conversation `.codexchat` backups and multi-project `.codexproject` backups containing project files plus linked conversations.
- Smart merge by original lineage and independent-copy import with fresh Thread IDs and separate conversation files.
- Project restoration to user-selected folders while conversations remain in the destination Codex data directory.
- App trash, restoration, permanent deletion, optional related-project handling, and evidence-backed stale-sidebar repair.
- Simplified Chinese and English interfaces with consistent main/subagent selection and deletion controls.

### Changed

- Replaced the external conversation-transfer runtime with a built-in native engine for session inspection, formal backup, and import.
- Reduced the portable release package and removed the build-time download and runtime bundling of a separate transfer executable.
- Kept Codex CLI integration only for conversation deletion and stale-sidebar repair. Those operations require Codex CLI 0.148.0 or later; the latest release is recommended.
- Standardized new formal backups on `.codexchat` and `.codexproject`; `.codexpack` and `.codexbundle` remain legacy import-only formats.
- Updated source builds to restore pinned .NET Framework 4.8 reference assemblies from NuGet, so developers need Windows, .NET SDK 8.x, and PowerShell 5.1 or newer but not a separately installed Targeting Pack.
- Renamed current import safety snapshots and maintenance paths to application-owned native transaction terminology while retaining one-version cleanup compatibility for orphaned legacy snapshots.

### Improved

- Backups now read every rollout from one stable temporary snapshot, validate embedded IDs, hashes, and duplicate sources, and replace an existing output package only after successful completion.
- Imports validate the manifest, checksums, source working directory, archive paths, expanded size, compression ratio, duplicate entries, and available temporary storage before modifying Codex data.
- Nested project payloads now use the same bounded validation and counted extraction model, and project-file overwrites use atomic replacement.
- Smart merge now compares normalized metadata and lineage within the destination project, avoiding false divergence caused only by rewritten working-directory JSON formatting.
- Independent-copy import preserves parent-subagent relationships while assigning fresh Thread IDs and separate session files.
- Session discovery now combines regular and archived session files with a defensive SQLite index overlay, ignores reparse points, and refuses mismatched path-index records.
- Scan, backup, and import work run off the UI thread to keep the desktop interface responsive during large operations.

### Fixed

- Normalized legacy rollout filenames whose filename GUID did not match the embedded Thread ID, preventing Codex's “rollout path does not match thread id” error after import.
- Prevented bundle metadata from authorizing a source-project mapping when the actual embedded conversation working directory does not match it.
- Preserved valid conversation previews when optional metadata payloads are missing and recognized subagent sources and parent relations consistently.
- Rejected unsupported compressed rollouts instead of producing a formal backup that could not be restored.

### Known limitation

- `.jsonl.zst` sessions can currently be listed from index metadata, including path and size, but compressed content cannot yet be previewed, formally backed up, or imported.

## Internal pre-release milestone

Earlier internal development builds were not public releases. Their completed work is included in the 1.0.0 entry above.
