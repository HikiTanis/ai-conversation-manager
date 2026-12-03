# PrismDeck (formerly AI Conversation Manager)

**Current preview — v3.0.0-beta.2.** All six sources feed the live gauge. OpenCode supports original-ID import, grouped trash and restore for supported SQLite sessions. Codex usage recognizes per-response records. The Windows taskbar gauge docks beside the clock. [Release notes and limitations](docs/releases/v3.0.0-beta.2.md). The original beta.1 feature overview follows.

> **Beta Pre-release v3.0.0-beta.1**: **AI Conversation Manager** is upgrading to **PrismDeck** — evolving from a local conversation backup utility into a **Liquid Glass AI Agent Cockpit, Usage Analytics Workbench, and Unified Multi-Harness Conversation Vault**.
>
> Looking for the current stable release? Download [v2.2.1](https://github.com/HikiTanis/ai-conversation-manager/releases/tag/v2.2.1). Beta builds are published as GitHub Pre-releases and will **not** be auto-pushed to stable v2.1–v2.2.1 users.

**Browse conversations from six AI tools in one Windows app, monitor OpenCode output speed, and back up conversations and projects from Codex, Google Antigravity, and DeepSeek Harness (DSH).**

[简体中文](README.md) · **Beta v3.0.0-beta.2** · [Download Beta](https://github.com/HikiTanis/ai-conversation-manager/releases/tag/v3.0.0-beta.2) · [Release Notes](docs/releases/v3.0.0-beta.2.md) · [Stable v2.2.1](https://github.com/HikiTanis/ai-conversation-manager/releases/tag/v2.2.1)

PrismDeck is the v3.0 evolution of `AI Conversation Manager` (originally `Codex Conversation Manager`), continuing in `HikiTanis/ai-conversation-manager` with full compatibility for existing backup formats and the legacy Windows in-app updater upgrade path. PrismDeck is an independent community project unaffiliated with OpenAI, Anthropic, DeepSeek, Google, or OpenCode.

---

## What's New in v3.0.0-beta.1

- **Liquid Glass Shell & Desktop HUD Suite**
  - Translucent layered Liquid Glass interface with native Windows 11 Acrylic/Mica backdrop, Daylight & Obsidian glass themes, transparency presets, low-GPU mode, and zero-blur virtual scrolling.
  - Includes a system tray popover (with pin/auto-hide), transparent Floating Orb HUD, and taskbar status widget.
- **Graphical Live Cockpit**
  - Connect an OpenCode SSE stream to estimate output speed (`≈ tok/s`) from the last four seconds of text deltas. The 1/2/5-minute chart preserves gaps where samples are unavailable.
  - Auditable single-source-of-truth Bento visuals: **Recent Token Composition & Cache Hit Concentric Donut** (with explicit recent scan scope disclosure), **Multi-Harness Share Ribbon & Subscription Quota Arcs**, and **Workspace Project Cost Leaderboard** with real per-harness segments.
  - Direct deep-linking from active sessions, project bars, or recent pulse rows straight into the target unified project/transcript, preserving filters on return.
- **Usage History Workbench**
  - Inline colored source filter pills and 4 Hero KPI cards (output & cache hit bar, model call mini pulse bars strictly driven by request counts, honest null-gap speed sparkline, and API cost estimate).
  - `ResizeObserver` 1:1 native-pixel composite bar+speed SVG chart, paired with a 1:1 synchronized **Daily Activity Heatmap**, **Interactive Model Output Donut**, reasoning effort breakdown, and CSV exports.
- **Unified Cross-Harness Conversation Vault**
  - Replaces the old sidebar harness switcher with concurrent loading across all 6 harnesses and inline colored source filter pills.
  - **Defaults to cross-harness Workspace Project grouping** (sorted by latest activity, path-tail disambiguation for same-name folders, unlinked bucket for pathless sessions, switchable to Timeline with persisted preference).
  - Cross-source selection preserved across filters with honest footer counts (total selected, backup-eligible, package count, and hidden selections outside current filter). Clearly separates **`Back up selected conversations…`** (selected IDs only) from **`Back up entire project & files…`**, creates separate packages per writable source, previews deletes per source (defaulting to keep shared project folders), and supports **retrying failed groups only**.
- **Cross-Harness Full-Text Search & Privacy Controls**
  - Enable the local SQLite FTS5 index to search indexed content from Codex, Antigravity, OpenCode, Claude Code, and Gemini CLI with `Ctrl+K`. All six sources support title filtering. The reader can copy code blocks, collapse thinking and tool cards, and copy loaded messages as Markdown.
  - Strict metric provenance (**Measured** / **Estimated `≈`** / **Unavailable `—`**), strict separation between **API cost estimates** and **subscription quotas**, zero credential/cookie reading, and a one-click **Air-Gap Offline Mode**.

---

## Downloads & Installation

Download from [v3.0.0-beta.2 Pre-release](https://github.com/HikiTanis/ai-conversation-manager/releases/tag/v3.0.0-beta.2) (or [v2.2.1 Stable](https://github.com/HikiTanis/ai-conversation-manager/releases/tag/v2.2.1)):

- `AI-Conversation-Manager-3.0.0-beta.1-Windows-x64-Setup.exe`: per-user bilingual NSIS installer (installs as **PrismDeck**).
- `AI-Conversation-Manager-3.0.0-beta.1-Windows-x64-Portable.zip`: extract the entire folder and run `Start.cmd` or `conversation-manager-desktop.exe`.
- `SHA256SUMS.txt`: verify downloads with `Get-FileHash -Algorithm SHA256`.
- `update.json`: release manifest marked `"prerelease": true`.

> **Why do asset names retain the `AI-Conversation-Manager-*` prefix?**
> Keeping the package naming convention and `conversation-manager-desktop.exe` preserves the built-in Windows updater upgrade chain from `v2.1.0`–`v2.2.1` to the future `v3.0.0` stable release.

Requires **Windows 10/11 x64, .NET Framework 4.8, and Microsoft Edge WebView2 Runtime**. The installer bootstraps WebView2 if missing; portable builds use the system WebView2. Node.js and its license are bundled under `engine/runtime/`; retain the entire `engine/` folder. Binaries are not Authenticode-signed.

**Upgrading & Coexistence**:
- Existing app preferences, data directories, and `.codexchat` / `.codexproject` / `.dshchat` / `.dshproject` / `.agchat` / `.agproject` / legacy `.codexpack` / `.codexbundle` packages remain fully compatible.
- The `v3.0.0-beta.1` installer installs to its own `PrismDeck` folder without overwriting an installed `AI Conversation Manager v2.2.1`. Avoid running simultaneous writes from both versions against the same data root.
- Stable `v2.1.0`–`v2.2.1` builds ignore Pre-releases. Beta builds can check for updates cleanly and will automatically offer `v3.0.0` once stable ships. See [update behavior](docs/UPDATES.md).

---

## 6-Harness Support Matrix

| Capability | Codex | Google Antigravity | DeepSeek Harness (DSH) | OpenCode | Claude Code | Gemini CLI |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| Unified project grouping, search & preview | Yes | Yes | Yes | Yes | Yes | Yes |
| Opt-in full-text index | Yes | Yes | — | Yes | Yes | Yes |
| Historical usage & API cost estimates | Yes | Yes | — | Yes | Yes | Yes (distinct from Antigravity) |
| Live output speed (`tok/s`) | — | — | — | Optional SSE text-delta estimate | — | — |
| Zero-credential subscription quotas | Local rollout `5h / 7d` | — | — | — | Optional statusline JSON | — |
| Archive / unarchive | Via Codex client | Yes | Yes | Read-only in beta | Read-only in beta | Read-only in beta |
| Conversation / project backups | `.codexchat` / `.codexproject` | `.agchat` / `.agproject` | `.dshchat` / `.dshproject` | Read-only in beta | Read-only in beta | Read-only in beta |
| Import inspection, merge & copy | Yes (+ legacy `.codexpack`/`.codexbundle`) | Prefix merge, stops on forks (keeps ID/project) | Yes | Read-only in beta | Read-only in beta | Read-only in beta |
| Reviewed deletion, trash & recovery | Yes | Yes | Yes | Read-only in beta | Read-only in beta | Read-only in beta |

Each writable provider keeps its own package format; cross-provider package conversion is not supported. Exit the corresponding desktop client before writes, imports, deletion, or recovery.

---

## Compatibility & Boundaries

- **Platform**: This beta release targets **Windows x64** and retains the verified C#/Node storage bridges alongside the new Rust telemetry and FTS5 engine. Native macOS builds and gated macOS writes are in progress and are not included in this beta package.
- **Metric transparency**: Cockpit recent totals explicitly disclose bounded local scan windows (`OpenCode ≤40 · Claude ≤30 · Codex ≤20`), while Usage History covers full local history. Antigravity lacks per-chunk output timestamps, so speed displays `—`; estimated metrics carry `≈`.
- **Codex**: Reading, `.jsonl.zst` decoding/merges, backup, and import use the built-in engine (8 GiB rollout decode limit; 512 MiB per-entry rewrite limit). Deletion requires **Codex CLI 0.148.0+** (or compatible desktop/VS Code bundled runtime).
- **Antigravity**: Targets Windows Desktop 2.37.0 SQLite storage (`%USERPROFILE%\.gemini\antigravity`) including Windows 8.3 short paths. Imports preserve original conversation ID and project ownership.
- **DSH**: Targets Desktop 0.2.0-rc.2 (`workspace v2` / `session v4`, 128 MiB log limit, 2M-char preview limit). Real-session write/restart/resumption remains unverified end-to-end (automated tests use synthetic fixtures).
- **OpenCode / Claude Code / Gemini CLI**: Read-only observation, preview, search, and usage analytics in `v3.0.0-beta.1`; PrismDeck never deletes or modifies their local databases.
- **Safety & privacy**: Individual preview messages truncate at 100,000 characters (backups are never truncated). Project-file restoration and conversation import are not a single atomic transaction; failures report already-restored files and overwrite backups. Backups, trash, preview cache, and the local FTS5 index are unencrypted — never attach real histories or secrets to public issues. See [privacy](docs/PRIVACY.md) and [data safety audit](docs/DATA-SAFETY-AUDIT.md).

---

## Building from Source

Requires Windows x64, Node.js 24, .NET SDK 8, stable MSVC Rust, and Microsoft C++ Build Tools.

```powershell
.\scripts\package.ps1 -SkipUiTests
```

Verified packages are written to `release/v3.0.0-beta.1/`. See [desktop development](desktop/README.md), [architecture](docs/ARCHITECTURE.md), [releasing](docs/RELEASING.md), [contributing](.github/CONTRIBUTING.md), [MIT license](LICENSE), and [third-party notices](THIRD-PARTY-NOTICES.txt).
