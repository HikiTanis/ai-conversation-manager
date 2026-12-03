PrismDeck（棱镜台）· 原 AI Conversation Manager
测试版 3.0.0-beta.1 · Codex / Antigravity / DSH / OpenCode / Claude Code / Gemini CLI · Windows x64

【免安装版】
完整解压后运行 Start.cmd 或 conversation-manager-desktop.exe。
请保留同目录 engine 文件夹。Node.js 和依赖已随包附带，无需开发工具链。

【安装版】
运行 Setup.exe，支持中英文、当前用户安装和 Windows 应用卸载（安装后显示为 PrismDeck）。
需要 Windows 10/11 x64、.NET Framework 4.8、WebView2。
安装版可下载缺失的 WebView2；免安装版需要已有 WebView2。

【v3.0.0-beta.1 测试版亮点】
- 全新液态玻璃界面（Liquid Glass）+ 悬浮球 / 托盘速览浮窗 / 任务栏状态贴片。
- 图形化驾驶舱：连接 OpenCode SSE 可查看最近 4 秒文本增量估算的实时速度（≈ tok/s），同时查看近期 Token、缓存、订阅额度和项目消耗排行。
- 全新用量历史分析台：1:1 双轴复合趋势图、联动每日活跃度热力图、交互式模型占比环图与 CSV 导出。
- 统一跨软件对话库：一处聚合 6 大 Harness，默认按工作区项目聚合，支持跨来源勾选、分来源成包备份、逐来源删除预览与失败组单独重试。
- 本地 SQLite FTS5 正文索引可按需开启，支持 Codex、Antigravity、OpenCode、Claude Code 与 Gemini CLI。DSH 可按标题筛选，本版暂无 DSH 用量统计。

【升级与兼容】
- 本版本为公开测试版（Pre-release），不会覆盖旧版 AI Conversation Manager 安装目录；请勿同时用两个版本写入同一数据目录。
- OpenCode / Claude Code / Gemini CLI 在本测试版为只读观测与搜索，不修改其原始本地数据。
- Codex / Antigravity / DSH 保留全部既有备份、导入、删除与恢复功能及旧包格式兼容。执行写入、导入、删除或恢复前请先退出对应客户端。
- 本测试版保持对原有仓库升级链兼容；待 v3.0.0 正式版发布后可直接在软件内检查并更新。

【数据与隐私】
本包不包含个人会话或测试数据。备份、回收站、预览缓存与本地搜索索引未加密。
可在“搜索与隐私中心”开启彻底离线模式或自定义各来源数据目录。
免安装不表示所有设置与缓存都写入解压目录。
完整兼容边界与说明：
https://github.com/HikiTanis/ai-conversation-manager

Beta 3.0.0-beta.1 (PrismDeck, formerly AI Conversation Manager):
Extract the entire folder and run Start.cmd, or run the installer.
Keep engine/ beside the executable. Node.js is bundled.
Live output speed is estimated from OpenCode SSE text deltas. The opt-in full-text index and historical usage reports cover five sources. DSH supports conversation browsing, backup and restore.
Requires Windows 10/11 x64, .NET Framework 4.8 and WebView2.
Exit the corresponding client before writing. Existing backup formats remain supported.

Licenses:
LICENSE.txt — application
engine/THIRD-PARTY-NOTICES.txt — engine dependencies
engine/runtime/LICENSE-node.txt — Node.js and bundled components
