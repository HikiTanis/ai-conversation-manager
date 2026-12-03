# 软件内更新（PrismDeck / AI Conversation Manager）

软件默认在启动时后台读取 `HikiTanis/ai-conversation-manager` 的 GitHub Releases 最新**正式版**。没有更新、处于离线模式或网络暂时不可用时，不会弹窗打断工作。可在主界面或菜单点击“检查更新”，在更新弹窗中关闭“启动时自动检查更新”，或在“搜索与隐私中心”开启彻底离线模式（Air-Gap）完全禁用更新检查。

发现新版后显示版本与发布说明；用户确认“立即更新并重启”后才开始下载并展示进度。正在执行备份、导入、删除或恢复时不能安装更新；更新安装期间禁止新的会话写入操作。

## 稳定版与测试版（Pre-release）通道规则

- **稳定版保护**：所有稳定版（含 `v2.1.0`–`v2.2.1` 及未来 `v3.0.0`）的内置更新器仅接受正式版（非 draft、非 prerelease、纯数字三段语义版本号）。因此发布测试版（如 `v3.0.0-beta.1`）**不会**自动推送或打断现有稳定版用户。
- **测试版升级路径**：`v3.0.0-beta.1` 等语义化预发布版本支持在更新检查时正确与远程正式版比对（`3.0.0-beta.1 > 2.2.1` 且 `3.0.0 > 3.0.0-beta.1`）。当前最新正式版仍为 `v2.2.1` 时，测试版会正常显示“当前已是最新版本”；待 `v3.0.0` 正式版发布后，测试版可直接通过软件内更新平滑升级至 `v3.0.0` 正式版。
- **旧版升级链兼容**：为了保证 `v2.1.0`–`v2.2.1` 旧版内置更新器能够识别未来的 `v3.0.0` 正式版，仓库地址（`HikiTanis/ai-conversation-manager`）、主程序文件名（`conversation-manager-desktop.exe`）与发布包文件名前缀（`AI-Conversation-Manager-<version>-Windows-x64-Setup.exe` / `-Portable.zip`）保持不变，仅对外展示名升级为 **PrismDeck**。

## 安装版

识别程序目录中的 `uninstall.exe`，下载同版本 Windows x64 安装包。核对 SHA-256 与文件大小后，独立助手等待主进程退出，以 `/S /UPDATE /R /D=<当前目录>` 调用 NSIS 安装器，保留原安装路径并在完成后重启。安装失败时保留缓存安装包路径与错误详情，供用户重试。

> 注：从 `v2.2.1`（`AI Conversation Manager`）手动运行 `v3.0.0-beta.1`（`PrismDeck`）安装包时，默认安装目录为独立的 `PrismDeck`，可与旧稳定版并存验证；请勿同时用两个版本写入同一数据目录。

## 便携版

下载完整 Portable ZIP，严格校验包内路径、必需文件清单及解压体积。助手等待主进程退出后，在程序目录内准备同卷暂存目录，逐项替换主程序、`engine/`、`Start.cmd`、`README.txt` 与 `LICENSE.txt`。只替换程序拥有的根目录/文件，旁边的用户文件不会被删除，任何 AI 客户端数据目录不参与更新。

旧程序文件保存在程序目录的 `.update-backup-<进程号>` 下。替换失败时尝试逐项回滚并重新启动旧程序；若因文件被占用导致回滚失败，会明确给出备份目录位置。确认新版运行正常后可手动移除旧备份。

## 更新来源与校验机制

- 仅读取 `HikiTanis/ai-conversation-manager` 的正式发布，拒绝预发布、草稿与降级。
- 下载 URL 必须精确匹配该仓库与版本资产路径；HTTPS 重定向仅允许 GitHub 官方发布域名。
- 优先读取发布附件 `update.json`；不可用时依次回退到 GitHub Releases API 与公开发布页 + `SHA256SUMS.txt`。
- 核对 SHA-256 与精确字节长度（依赖 GitHub/HTTPS 信任链，不等同于 Authenticode 代码签名）。
- 在下载、校验与更新助手就绪前，主程序始终保持运行且不改动任何现有文件。日志位于 `%LOCALAPPDATA%\io.github.hikitanis.aiconversationmanager\updates\`。

`v2.0.3` 及更早版本不含更新模块，需先手动下载安装包或便携包升级；`v2.1.0` 起支持软件内更新。

## 自动化验证

- `npm test`（`desktop/src/Updates.test.tsx`）：覆盖启动检查、提示延迟、用户确认、关闭自动检查、失败重试与操作互斥。
- `cargo test --manifest-path desktop/src-tauri/Cargo.toml --locked`（`updater.rs` 单元测试）：覆盖稳定版/预发布版本比较、来源白名单、哈希与大小核验、越界路径拦截、暂存篡改检测及便携版回滚；联网集成测试默认 `#[ignore]`，可手动运行 `live_release_metadata_is_compatible -- --ignored`。
- `desktop/tests/updater-smoke.ps1`：使用隔离目录与合成程序演练父进程退出等待、便携版原子替换/重启与安装版参数传递，不触碰真实系统安装目录。
