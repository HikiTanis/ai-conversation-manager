# Contributing to PrismDeck (AI Conversation Manager)

Use synthetic histories and keep changes focused. The default README is Chinese (`README.md`); update `README.en.md`, `CHANGELOG.md`, and release notes when behavior changes.

## Development

Windows x64, Node.js 24, .NET SDK 8, Rust stable MSVC, and Microsoft C++ Build Tools are required.

```powershell
.\scripts\package.ps1 -SkipUiTests
```

This builds the React 19 / Tauri 2 desktop app and C#/Node compatibility engines, runs frontend, Rust, bridge, bilingual C# engine, DSH, Antigravity, and updater-smoke regressions, and verifies installer/portable packages under `release/v<version>/`. Omit `-SkipUiTests` on an interactive Windows desktop when testing retained WPF windows and render behavior.

See [desktop/README.md](../desktop/README.md), [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md), and [docs/RELEASING.md](../docs/RELEASING.md). `VERSION`, npm manifests/lockfile, Cargo manifest/lockfile, and Tauri config must agree. Release tags (`v<version>`) must match `VERSION`.

## Contribution rules

- Keep frontend changes in `desktop/src`, native commands/telemetry/FTS5/windowing in `desktop/src-tauri/src`, and storage write compatibility in `src/CodexConversationManager` and `adapters/`.
- Use invented IDs and isolated temporary homes. Never commit real conversations, bundles, SQLite databases, absolute personal paths, secrets, or screenshots of private data.
- Include both Chinese and English for user-facing text.
- Keep metrics auditable and honest: preserve explicit **Measured / Estimated (`≈`) / Unavailable (`—`)** provenance and strict separation between API cost estimates and subscription quotas.
- Preserve path boundaries, deletion scope review, stale-scope checks, operation locks, failed-group-only retry, and rollback behavior.
- Keep provider package formats isolated (`.codexchat`/`.codexproject`, `.dshchat`/`.dshproject`, `.agchat`/`.agproject`, plus legacy Codex `.codexpack`/`.codexbundle` imports) and keep read-only beta sources (`OpenCode`, `Claude Code`, `Gemini CLI`) strictly non-mutating until explicitly gated and verified.
- Preserve Codex `.jsonl.zst` reading, complete decoded backup, lineage rewriting, and byte-preserving rollback tests.
- Do not commit `node_modules`, `engine/`, `target/`, `dist/`, runtime caches, or release binaries. Distribute binaries through GitHub Releases.
- Describe changed behavior and actual validation in the PR. Retain known compatibility limits unless supported by new evidence.

Contributions are licensed under the repository's MIT license.
