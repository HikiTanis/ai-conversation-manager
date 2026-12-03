# PrismDeck（棱镜台）· 原 AI Conversation Manager

**当前测试版 v3.0.0-beta.2** 支持六来源测速、OpenCode 原 ID 导入与会话回收站、Codex 新版用量统计，以及时钟旁的 Windows 任务栏读数。见[发布说明与限制](docs/releases/v3.0.0-beta.2.md)。下表保留首版 beta.1 的能力记录。

> **测试版 v3.0.0-beta.1（Pre-release）**：**AI Conversation Manager** 正式升级更名为 **PrismDeck（棱镜台）**，从本地对话备份工具演进为**液态玻璃质感的多 AI Coding Harness 实时驾驶舱、用量分析台与统一对话金库**。
>
> 生产环境保守用户可继续使用当前稳定版 [v2.2.1](https://github.com/HikiTanis/ai-conversation-manager/releases/tag/v2.2.1)；测试版作为 GitHub Pre-release 发布，不会自动推送给 v2.1–v2.2.1 稳定版用户。

**在一个 Windows 桌面应用中浏览六种 AI 工具的对话，观测 OpenCode 实时输出速度，并备份 Codex、Google Antigravity 与 DeepSeek Harness（DSH）的对话和项目。**

[English](README.en.md) · **测试版 v3.0.0-beta.2** · [下载测试版](https://github.com/HikiTanis/ai-conversation-manager/releases/tag/v3.0.0-beta.2) · [v3.0.0-beta.2 更新说明](docs/releases/v3.0.0-beta.2.md) · [稳定版 v2.2.1](https://github.com/HikiTanis/ai-conversation-manager/releases/tag/v2.2.1)

本项目是 `AI Conversation Manager`（原 `Codex Conversation Manager`）的 v3.0 升级版本，继续在原仓库 `HikiTanis/ai-conversation-manager` 维护，并保留对所有历史备份格式与旧版更新升级链的兼容。本项目为独立社区工具，与 OpenAI、Anthropic、DeepSeek、Google 及 OpenCode 无隶属关系。

---

## v3.0.0-beta.1 带来了什么

- **液态玻璃桌面体验与悬浮观测套件**
  - 采用通透分层的 Liquid Glass 视觉风格（支持 Windows 11 原生 Acrylic/Mica、深/浅双玻璃主题、玻璃透明度档位与低开销省电模式，滚动区零模糊以保障流畅帧率）。
  - 提供常驻托盘速览浮窗（支持图钉固定与收起）、透明置顶悬浮球（Orb HUD）与任务栏状态贴片。
- **图形化实时驾驶舱（Cockpit）**
  - 连接 OpenCode SSE 后，速度表盘按最近 4 秒文本增量估算输出速度（`≈ tok/s`）。1/2/5 分钟曲线在缺少样本时断开。
  - 同源可核对的可视化 Bento 卡片：**近期 Token 构成与缓存命中同心环**（明确披露扫描窗口范围）、**多源占比彩条与订阅额度弧形表**、**按工作区聚合的项目多源消耗排行**。
  - 点击当前活跃会话、项目排行柱或最近脉冲条目，可直接跳转到对应项目与会话原文，返回后保留原筛选位置。
- **用量历史分析台（Usage History）**
  - 顶部彩色来源胶囊筛选 + 4 张高信息密度 Hero KPI 卡（输出/缓存命中率、严格按模型调用次数绘制的迷你脉冲柱、保留缺失断点的平均速度曲线、API 估算费用）。
  - `ResizeObserver` 1:1 真实像素坐标双轴柱线复合图，搭配联动的**每日活跃度热力图**、**交互式模型输出占比环图**、推理强度分布与 CSV 导出。
- **统一跨软件对话库（Unified Vault）**
  - 移除侧栏割裂的软件切换器，并发加载全部 6 个来源并在同一工作区中以彩色来源胶囊自由筛选。
  - **默认按工作区路径跨软件聚合**（按最近活跃时间排序，同名目录显示路径尾段，无工作区路径归入「未关联项目」，可切换为「按时间线」并记住偏好）。
  - 支持跨来源/跨筛选保留勾选，底栏明确统计总选中数、可备份数、将生成的包数及当前筛选外隐藏选中数；清晰区分 **`备份所选对话…`**（仅所选 ID）与 **`备份整个项目及文件…`**；多来源备份按来源分别成包，多来源删除逐来源预览并默认保留共享项目目录，任一组失败时支持**仅重试失败组**。
- **跨 Harness 全文搜索与透明隐私控制**
  - 开启本地 SQLite FTS5 正文索引后，按 `Ctrl+K` 搜索 Codex、Antigravity、OpenCode、Claude Code 与 Gemini CLI 的已索引内容。六种来源均可按标题筛选。阅读器支持复制代码块、折叠思考和工具卡片，以及将已加载的消息复制为 Markdown。
  - 严格区分 **实测 / 估算（`≈`）/ 暂无数据（`—`）**，严格区分 **API 折算金额** 与 **订阅窗口额度**；不读取任何账号 Cookie 或登录凭据；提供一键彻底离线模式（Air-Gap）。

---

## 下载与运行

在 [v3.0.0-beta.2 Pre-release](https://github.com/HikiTanis/ai-conversation-manager/releases/tag/v3.0.0-beta.2) 下载测试版（如需稳定版，请前往 [v2.2.1 Releases](https://github.com/HikiTanis/ai-conversation-manager/releases/tag/v2.2.1)）：

| 文件 | 用途 |
| --- | --- |
| `AI-Conversation-Manager-3.0.0-beta.1-Windows-x64-Setup.exe` | Windows 安装包（中英文向导，当前用户安装，安装后应用显示为 **PrismDeck**） |
| `AI-Conversation-Manager-3.0.0-beta.1-Windows-x64-Portable.zip` | 免安装便携版，完整解压后运行 `Start.cmd` 或 `conversation-manager-desktop.exe` |
| `SHA256SUMS.txt` | 安装包与 ZIP 的 SHA-256 校验值 |
| `update.json` | 含 `prerelease: true` 标记的发布元数据清单 |

> **为什么安装包文件名仍保留 `AI-Conversation-Manager-*` 前缀？**
> 为了保持 `v2.1.0`–`v2.2.1` 旧版内置更新器的升级链兼容，安装包资产文件名和主程序文件名 `conversation-manager-desktop.exe` 保持不变，以便将来 `v3.0.0` 正式版发布时老用户可直接通过应用内更新平滑升级。

运行环境：**Windows 10/11 x64、.NET Framework 4.8、Microsoft Edge WebView2 Runtime**。安装包会在缺少 WebView2 时联网引导安装；免安装版使用系统已有的 WebView2。Node.js 运行时已随包附带，普通使用不需要安装 Rust、C++、Node.js 或 .NET SDK。主程序旁的 `engine/` 目录必须完整保留。

程序尚未进行 Authenticode 代码签名，Windows SmartScreen 可能显示未知发布者提示。可通过 PowerShell 核对校验和：

```powershell
Get-FileHash -Algorithm SHA256 .\AI-Conversation-Manager-3.0.0-beta.1-Windows-x64-Portable.zip
```

**从 v2.x / v1.x 升级与并存说明**：
- **数据完全继承**：PrismDeck 沿用原有应用标识，设置、缓存以及已有的 `.codexchat` / `.codexproject` / `.dshchat` / `.dshproject` / `.agchat` / `.agproject` / `.codexpack` / `.codexbundle` 备份包均可直接兼容，无需迁移转换。
- **测试版独立体验**：`v3.0.0-beta.1` 安装包默认安装到独立的 `PrismDeck` 目录，不会覆盖现有的 `AI Conversation Manager v2.2.1` 稳定版；但请避免两个版本同时对同一数据目录执行写入操作。
- **更新通道隔离**：`v2.1.0`–`v2.2.1` 稳定版仅检查正式版，不会自动升级到测试版；安装 `v3.0.0-beta.1` 后，未来 `v3.0.0` 正式版发布时可直接在软件内检查并升级。详见 [更新功能说明](docs/UPDATES.md)。

---

## 6 大 Harness 支持矩阵

| 功能 | Codex | Google Antigravity | DeepSeek Harness (DSH) | OpenCode | Claude Code | Gemini CLI |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| 统一项目聚合、搜索与对话预览 | 支持 | 支持 | 支持 | 支持 | 支持 | 支持 |
| 正文索引（需手动开启） | 支持 | 支持 | 暂无 | 支持 | 支持 | 支持 |
| 历史用量统计与费用估算 | 支持 | 支持 | 暂无 | 支持 | 支持 | 支持（与 Antigravity 分别识别） |
| 实时输出速度（`tok/s`） | — | — | — | 可选 SSE 文本增量估算 | — | — |
| 订阅额度观测（零凭据） | 本地 rollout `5h / 7d` | 暂无 | 暂无 | 暂无 | 可选 statusline JSON | 暂无 |
| 归档 / 取消归档 | 通过 Codex 客户端 | 支持 | 支持 | 测试版只读 | 测试版只读 | 测试版只读 |
| 仅对话备份 | `.codexchat` | `.agchat` | `.dshchat` | 测试版只读 | 测试版只读 | 测试版只读 |
| 项目与对话备份 | `.codexproject` | `.agproject` | `.dshproject` | 测试版只读 | 测试版只读 | 测试版只读 |
| 导入检查与同 ID 历史合并 | 支持（含旧 `.codexpack`/`.codexbundle`） | 核验包含关系，分叉停止 | 支持 | 测试版只读 | 测试版只读 | 测试版只读 |
| 独立副本 / 改挂到另一项目 | 支持 | 保留原 ID 和项目归属 | 支持 | 测试版只读 | 测试版只读 | 测试版只读 |
| 删除预览、后代联动与回收站恢复 | 支持 | 支持 | 支持 | 测试版只读 | 测试版只读 | 测试版只读 |
| 维护工具 | 侧栏只读诊断 | 中断操作恢复 | 中断操作恢复 | 不适用 | 不适用 | 不适用 |

每个可写数据源保持各自独立的备份格式，不支持跨数据源直接转换导入。导入前请先用对应客户端初始化目标数据目录。

---

## 常用流程

1. **实时观测与直达复盘**：在「实时驾驶舱」查看当前活跃 Agent 速率、缓存命中率、订阅额度与项目消耗排行，点击任意项目柱或活跃脉冲即可直接进入「全部对话」对应位置并打开原文。
2. **统一查看与跨来源备份**：在「全部对话」按项目或时间线浏览全部 6 大来源的记录；勾选一条或多条对话后点击 **`备份所选对话…`**（按可写来源分别生成对话包），或针对单个项目使用 **`备份整个项目及文件…`** 打包代码与对话。
3. **跨来源删除与恢复**：选中对话后逐来源预览实际影响范围及后代会话（跨来源删除默认仅删除会话、保留共享项目目录）→ 确认执行 → 可在「回收站」恢复或永久清除；任一组执行失败时仅需重试失败组。
4. **用量复盘与全文检索**：在「用量历史」按来源与时间区间查看趋势图、热力图与模型占比并导出 CSV。开启并构建正文索引后，可按 `Ctrl+K` 检索已索引的历史提示词、报错与代码片段。

> 执行导入、删除、恢复或 DSH/Antigravity 归档写入前，请先退出对应客户端；操作完成前不要重新打开客户端。源备份请保留至目标客户端可正常打开会话为止。

---

## 兼容范围与边界

- **平台状态**：本测试版当前仅提供 **Windows x64** 正式构建包（保留经过验证的 C#/Node 兼容写入引擎）；macOS 原生适配与写入逐项放行正在推进中，尚不在本测试版发布包内。
- **指标诚实边界**：
  - 实时驾驶舱的部分本地扫描基于近期窗口（如 `OpenCode ≤40 · Claude ≤30 · Codex ≤20`），界面已明确标示扫描范围；全历史统计以「用量历史」为准。
  - Antigravity 当前日志记录缺少逐段首字/输出时间戳，因此速率列保持显示 `—`，不虚构速度值；估算类指标统一带 `≈` 前缀。
- **Codex**：读取、备份、导入与 `.jsonl.zst` 解码/合并均由内置引擎完成；删除需要 **Codex CLI 0.148.0 或更高版本**（支持自动发现兼容的客户端内置运行时）。单条 rollout 解压上限 8 GiB，涉及 ID 重写的单项上限 512 MiB。
- **Google Antigravity**：适配 Windows 桌面版 2.37.0 的 SQLite 存储（默认 `%USERPROFILE%\.gemini\antigravity`），兼容 Windows 8.3 短路径；导入保留原会话 ID 和原项目归属，暂不支持生成独立副本或改挂项目。
- **DeepSeek Harness (DSH)**：适配基线为 Desktop 0.2.0-rc.2、workspace v2 / session v4；单日志上限 128 MiB，预览上限 200 万字符。真实 DSH 会话写入后的客户端重启续聊仍待端到端验证（自动化使用合成数据）。
- **OpenCode / Claude Code / Gemini CLI**：本测试版支持只读浏览、全文搜索和历史用量分析。OpenCode 另支持可选 SSE 实时速度估算，Claude Code 可从配置好的状态栏 JSON 读取订阅额度。
- **事务与安全说明**：桌面预览单条消息截断上限为 100,000 字符（不影响完整备份）；项目文件恢复与会话导入不是单一原子事务，失败时会完整报告已恢复文件与覆盖备份路径；备份、回收站、预览缓存与本地 FTS5 索引均未加密，请勿将真实数据提交到公开仓库或 Issue。隐私细节见 [隐私说明](docs/PRIVACY.md) 与 [安全审查记录](docs/DATA-SAFETY-AUDIT.md)。

---

## 从源码构建

开发环境：Windows x64、Node.js 24、.NET SDK 8、Rust stable MSVC、Microsoft C++ Build Tools（Desktop development with C++）。

```powershell
# 完整构建、自动化测试与打包验证（无交互桌面的 CI 使用 -SkipUiTests）
.\scripts\package.ps1 -SkipUiTests
```

产物输出在 `release/v3.0.0-beta.1/`。详细开发命令、模块职责与发布流程见 [桌面开发说明](desktop/README.md)、[架构说明](docs/ARCHITECTURE.md)、[发布清单](docs/RELEASING.md) 与 [贡献指南](.github/CONTRIBUTING.md)。

```text
desktop/                      React 19 / TypeScript 液态玻璃界面与 Tauri 2 / Rust 宿主
  src/                        驾驶舱、用量历史、统一对话库、悬浮窗套件与操作向导
  src-tauri/src/              Harness 注册表、实时遥测、历史聚合、FTS5 索引、玻璃窗口与更新器
src/CodexConversationManager/ C# 兼容引擎、事务与保留的旧 WPF 回归源码
adapters/dsh/                 DSH Node 存储与备份适配器
adapters/antigravity/         Antigravity SQLite 存储与备份适配器
tests/                        引擎、Provider 与旧界面回归测试
scripts/                      构建、测试、打包及版本校验脚本
docs/                         架构、备份格式、隐私、更新、发布与历史版本说明
```

本项目采用 [MIT 许可证](LICENSE)。运行时与依赖许可见 [第三方声明](THIRD-PARTY-NOTICES.txt)。
