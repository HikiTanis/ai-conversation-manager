# Privacy

PrismDeck (formerly AI Conversation Manager) is **local-first**. It has no analytics, telemetry upload, advertising, user accounts, cloud sync, or credential harvesting.

## Network activity (and Air-Gap offline mode)

By default, the application only makes optional outbound requests in two narrow cases:

1. **In-app update checks** (can be disabled individually in the Updates dialog or globally via **Air-Gap Offline Mode**): reads public release metadata from `https://github.com/HikiTanis/ai-conversation-manager` / GitHub API to check for stable updates. No conversation content, paths, or machine identifiers are sent.
2. **Installer WebView2 bootstrap** (Setup.exe only): if Microsoft Edge WebView2 Runtime is missing on Windows, the NSIS installer may download the official Microsoft WebView2 bootstrapper.

Starting in beta.2, enabling local usage monitoring watches the six configured session stores for changes, including OpenCode database and WAL updates. This monitoring works offline. Turning usage monitoring off stops the watcher. PrismDeck-only archive choices are stored separately in the application data directory in `vault.sqlite`, keyed by source, data home and session ID.

Beta.2 also supports local raw transcript packages for Claude Code, Gemini CLI and OpenCode. Claude Code and Gemini CLI original-path restore skips matching files and stops on conflicting content. Moving one of their transcripts to trash renames its file inside the source data directory. Explicit purge removes the trash file.

OpenCode imports are transactional SQLite writes. A recoverable deletion stores the selected session tree in the same database, in `prismdeck_trash_v1`. Explicit purge removes that entry. Export a separate package to keep a copy outside the database.

If you enable OpenCode SSE, PrismDeck connects to the server address you configure (default `http://127.0.0.1:4096`). It estimates live output speed from the last four seconds of text deltas. **Air-Gap Offline Mode** disables the SSE connection and update checks.

## Zero-credential quota observation

PrismDeck **never reads browser cookies, OAuth tokens, API keys, or login credentials** from Codex, Claude Code, Antigravity, OpenCode, Gemini CLI, or DSH:

- **Codex quotas**: read locally from Codex's own `rate_limits` records in local rollout files.
- **Claude Code quotas**: read only from a local JSON file (`~/.claude/prismdeck-statusline.json` or user-specified path) if the user explicitly configures Claude Code's statusline hook.

## Local data the application can read

Depending on detected installations and user-selected data roots, PrismDeck can read local files from:

- **Codex**: session JSONL and compressed `.jsonl.zst` files, SQLite task index (`sqlite/codex.db` / `codex-dev.db`), desktop project/task state, sidebar cache records, and project files selected for `.codexproject` backup.
- **Google Antigravity**: local SQLite conversation/summary databases (`%USERPROFILE%\.gemini\antigravity`) and project files selected for `.agproject` backup.
- **DeepSeek Harness (DSH)**: workspace metadata, session v4 JSONL/multi-frame Zstd logs, parent relationships, archive state, and project files selected for `.dshproject` backup.
- **OpenCode** (read-only in v3.0.0-beta.1): local SQLite `opencode.db` / `storage/` JSON message records and optional loopback local server status.
- **Claude Code** (read-only in v3.0.0-beta.1): local `~/.claude/projects/**/*.jsonl` sessions, subagent logs, and optional user-configured statusline JSON.
- **Gemini CLI** (read-only in v3.0.0-beta.1): local `~/.gemini/tmp/*/chats/session-*.json` sessions and project mapping files (kept separate from Antigravity).

For Codex, inspection, backup, dry-run, `.jsonl.zst` decoding, and import run in the built-in native engine. Conversation deletion and supported legacy-sidebar repair invoke a locally available **Codex CLI 0.148.0+** (or compatible runtime bundled with Codex Desktop / VS Code extension) via its app-server protocol; PrismDeck never uses it to submit prompts or invoke models.

## Local data the application can write

- **App preferences & caches**:
  - WebView preferences and update staging files under `%LOCALAPPDATA%\io.github.hikitanis.aiconversationmanager\`.
  - Desktop preview snapshots under `%LOCALAPPDATA%\CodexConversationManager\PreviewCache-v1` (unencrypted, 24-hour expiration, ~512 MiB cleanup budget; source changes or deletion invalidate reuse).
  - Privacy settings and the opt-in SQLite FTS5 search index under `%LOCALAPPDATA%\PrismDeck\`. Aggregated usage reports are cached in memory.
- **User-initiated writes in the published beta (Codex / Antigravity / DSH)**:
  - Formal backup packages (`.codexchat`/`.codexproject`, `.agchat`/`.agproject`, `.dshchat`/`.dshproject`) written only to user-selected output paths.
  - App-trash records and pre-write safety copies stored inside the respective provider's active data directory until restored or permanently purged.
  - Import, archive, deletion, and recovery mutations inside the selected writable provider's data directory, or user-confirmed project folder restoration/removal.
- **Read-only beta sources (`OpenCode`, `Claude Code`, `Gemini CLI`)**: PrismDeck does **not** modify, archive, or delete their native data files in `v3.0.0-beta.1`.

## Sensitive content warning

Formal backups, overwrite recovery ZIPs, app-trash entries, preview caches, and the local FTS5 search index are **not encrypted**. They may contain prompts, assistant responses, tool outputs, source code, local paths, environment details, credentials, and secrets.

Store backup packages securely, encrypt them before transmitting over untrusted channels, and permanently remove copies you no longer need. Never attach real data roots, backup packages, session files, SQLite databases, access tokens, or unredacted screenshots to public issues.
