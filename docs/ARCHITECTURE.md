# PrismDeck (AI Conversation Manager v3.0) Architecture

## Hybrid Desktop, Telemetry & Compatibility Engines

PrismDeck upgrades the desktop frontend to **React 19 + TypeScript** with a layered Liquid Glass UI hosted in **Tauri 2 + Rust**. Rather than discarding battle-tested storage transactions, v3.0 pairs a new **Rust native telemetry, history, and FTS5 search core** with the existing **C# (.NET Framework 4.8) and bundled Node.js compatibility engines** for safe writes.

```text
React 19 / TypeScript (Liquid Glass Multi-Window UI)
  ├── Main Window (Cockpit, Usage History, Unified Vault, Search & Privacy)
  ├── Tray Popover / Floating Orb HUD / Taskbar Widget
  └─> Tauri 2 / Rust Host (typed IPC, command allowlist, vibrancy, updater)
        ├── Native Rust Core (all 6 harnesses)
        │     ├── harnesses.rs       Dynamic Harness registry & capabilities
        │     ├── telemetry.rs       Recent scan, token/cost/cache & project attribution
        │     ├── opencode_live.rs   Optional local OpenCode SSE/API live stream
        │     ├── history.rs         All-history daily, model & reasoning aggregation
        │     ├── report_cache.rs    Bounded persistent analytics cache
        │     ├── search_index.rs    Local SQLite FTS5 cross-harness search
        │     └── window_shell.rs    Windows Acrylic/Mica, tray & HUD lifecycle
        └── Compatibility Write/Read Bridges (Codex / DSH / Antigravity)
              ├── --desktop-read       Catalog, statistics & cached preview
              └── --desktop-operation  Backup, import, deletion, trash, repair, recovery
                    ├── C# Codex storage, Zstd rollouts & official CLI deletion
                    ├── Node DSH workspace v2 / session v4 adapter
                    └── Node Antigravity SQLite storage & merge adapter
```

The frontend has no arbitrary command execution interface. Rust validates provider, action, and identity, enforces read limits (32 MiB output, 90-second read timeout), isolates write operations under a cross-process operation lock, and guards window close while mutations or updates are running.

## Source Layout

- `desktop/src/`:
  - `App.tsx`: Unified multi-harness workspace, concurrent 6-source loading, inline source filter pills, cross-source selection state, and direct Cockpit-to-Vault deep-linking.
  - `unifiedVault.ts`: Platform-aware workspace path normalization (`Windows` case-insensitive, `POSIX` case-sensitive), cross-harness project grouping, disambiguation, composite keys (`provider::home::id`), and grouped selection summaries.
  - `CockpitView.tsx`: Graphical live cockpit (speed dial, live speed curve, auditable token/cache concentric donut, multi-harness share & quota arcs, workspace project leaderboard, recent pulse drawer).
  - `UsageHistoryView.tsx`: Usage analytics workbench (`ResizeObserver` 1:1 SVG dual-axis chart, synced daily heatmap, interactive model donut, request-driven mini pulse bars, CSV exports).
  - `Operations.tsx`: Distinct `Back up selected conversations…` vs `Back up entire project & files…`, per-source grouped backup/delete/archive flows, failed-group-only retry, and inline provider tabs for import/trash/repair/recovery.
  - `ConversationView.tsx` & `components/MarkdownText.tsx`: Continuous virtualized message reader (`@tanstack/react-virtual`), numbered question navigation, safe Markdown rendering, collapsible thinking/tool cards, and `.md` export.
  - `SearchAndPrivacyView.tsx`: Local SQLite FTS5 search (`Ctrl+K`), Air-Gap offline toggle, custom harness directories, Claude statusline configuration, and glass/performance controls.
  - `PopoverView.tsx`, `OrbHudView.tsx`, `HudView.tsx`, `TaskbarWidgetView.tsx`, `liveTelemetry.tsx`: Isolated live telemetry context and secondary Liquid Glass windows.
- `desktop/src-tauri/src/`: Rust host, typed IPC commands, telemetry/history/search modules, window shell, and verified updater (`updater.rs`).
- `src/CodexConversationManager/`: C# Codex engine, package validation, lineage, transactions, deletion, repair, preview cache, and retained WPF regression sources.
- `adapters/dsh/` & `adapters/antigravity/`: Bundled Node.js storage, package, merge, and recovery adapters.
- `desktop/tests/`, `desktop/src/*.test.tsx`, `tests/`: Frontend, Rust, compatibility bridge, Antigravity, DSH, and retained WPF tests.
- `scripts/`: Build, test, packaging, and release verification (`Verify-Release.ps1`, `package.ps1`).

## Multi-Harness Isolation & Unified Vault

While the Unified Vault presents sessions from all 6 harnesses together (grouped by normalized workspace path or timeline), **storage formats, homes, backups, trash, and mutations remain strictly isolated per provider**:

- Writable providers (`Codex`, `Antigravity`, `DSH`) keep separate backup formats (`.codexchat`/`.codexproject`, `.agchat`/`.agproject`, `.dshchat`/`.dshproject`), separate trash stores, and separate operation locks.
- Multi-source selections execute grouped per writable source: backups produce separate packages per source (passing selected IDs only unless the user explicitly invokes `Back up entire project & files…`); multi-source deletes run per-source `planDelete` previews, default `projectMode: "none"` to protect shared workspace folders, and allow retrying only failed groups.
- The native Rust core reads OpenCode, Claude Code, and Gemini CLI for previews, FTS5 indexing, and usage history. Optional OpenCode SSE provides estimated live output speed, and Claude Code can supply quota data through a configured statusline file. Gemini CLI and Antigravity are discovered separately to avoid double-counting usage. DSH supports browsing and compatibility-engine operations. The full-text index and usage reports cover the other five sources.

## Telemetry Provenance & Caching

- **Explicit provenance**: Every metric carries `measured`, `estimated` (`≈`), or `unavailable` (`—`). Recent Cockpit scans disclose bounded per-harness scan limits (`OpenCode ≤40 · Claude ≤30 · Codex ≤20`) while full-history aggregation lives in Usage History (`history.rs` + `report_cache.rs`).
- **Subscription quotas vs API cost estimates**: API-equivalent USD/CNY estimates are strictly separated from subscription windows (Codex local rollout `5h / 7d` rate limits and optional user-configured Claude Code statusline JSON).
- **Preview cache (`DesktopPreviewCache`)**: Persists parsed messages and navigation under `%LOCALAPPDATA%\CodexConversationManager\PreviewCache-v1` (24-hour TTL, ~512 MiB cleanup budget, invalidated on source change or deletion). Displayed messages cap at 100,000 characters without affecting full backups.
- **Search index (`search_index.rs`)**: Local SQLite FTS5 database stored under the user's local app data directory (`PrismDeck`), updated locally on demand.

## Distribution & Validation

`VERSION` is the single source of truth across `desktop/package.json`, `desktop/package-lock.json`, `desktop/src-tauri/Cargo.toml`, `desktop/src-tauri/Cargo.lock`, `desktop/src-tauri/tauri.conf.json`, `src/CodexConversationManager/CodexConversationManager.csproj` (numeric 3-part `AssemblyVersion`/`FileVersion` + full semver `InformationalVersion`), READMEs, `CHANGELOG.md`, and `docs/releases/v<version>.md`.

`scripts/package.ps1 -SkipUiTests` builds the app, runs frontend/Rust/bridge/C#/DSH/Antigravity/updater-smoke checks, produces the NSIS installer (`PrismDeck`) and Portable ZIP (preserving the `AI-Conversation-Manager-<version>-Windows-x64-*` filename contract for legacy updater compatibility), generates `SHA256SUMS.txt` and `update.json`, and validates everything via `scripts/Verify-Release.ps1`. GitHub Actions publishes stable tags as `Latest` and semver prerelease tags (e.g. `v3.0.0-beta.1`) as GitHub Pre-releases.
