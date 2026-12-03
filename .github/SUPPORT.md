# Support

PrismDeck (formerly AI Conversation Manager) currently distributes official builds for **64-bit Windows 10/11** with `.NET Framework 4.8` and `Microsoft Edge WebView2 Runtime`. Node.js (with Zstandard support) is bundled under `engine/runtime/`.

## Supported harnesses

- **Full read & write management**:
  - **Codex**: built-in native engine handles reading, `.jsonl.zst` decoding/merges, backup (`.codexchat`/`.codexproject`), and import (including legacy `.codexpack`/`.codexbundle`). Deletion and supported legacy-sidebar repair require **Codex CLI 0.148.0+** (or compatible desktop/VS Code bundled runtime).
  - **Google Antigravity**: Windows Desktop 2.37.0 SQLite storage (`.agchat`/`.agproject`). Exit Antigravity before backup, import, archive, deletion, or recovery. Imports preserve original conversation ID and project ownership.
  - **DeepSeek Harness (DSH)**: Desktop 0.2.0-rc.2 (`workspace v2` / `session v4` JSONL and multi-frame Zstd, `.dshchat`/`.dshproject`). Exit DSH before archive, deletion, import, or restoration.
- **Read-only observation, search & analytics (v3.0.0-beta.1)**:
  - **OpenCode**, **Claude Code**, and **Gemini CLI** support read-only browsing, opt-in FTS5 indexing, and usage history. Optional OpenCode SSE supplies estimated live output speed. Claude Code can supply quota data through a configured statusline file.

## Before opening an issue

1. Confirm whether you are running the latest beta (`v3.0.0-beta.1`) or latest stable release (`v2.2.1`).
2. For an import issue, run read-only **Inspect first** before attempting writes. For deletion, archive, or recovery issues, ensure the corresponding client is completely exited first.
3. Record the app version, Windows version, relevant harness/client version, backup extension (if applicable), and the exact redacted error text.
4. Reproduce with synthetic data whenever possible.

Never post a real backup package, session JSONL/JSON file, SQLite database, username, private path, prompt, project source file, or secret. Redact screenshots before attaching them.
