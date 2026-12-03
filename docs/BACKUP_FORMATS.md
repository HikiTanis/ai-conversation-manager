# Backup formats and import behavior

PrismDeck (formerly AI Conversation Manager) distinguishes **user-created formal backup packages** from the **app trash**. They serve different purposes and are not interchangeable.

In the v3.0 Unified Vault, you can select conversations across multiple harnesses and filters:
- **`Back up selected conversations…`** exports **only the selected conversation IDs** (`projectIds: []`, `includeFiles: false`), generating a separate formal chat package per writable provider (`Codex`, `Antigravity`, `DSH`).
- **`Back up entire project & files…`** is a separate action that packages a project's files together with its linked conversations.
- **Read-only beta sources (`OpenCode`, `Claude Code`, `Gemini CLI`)** are excluded from backup/import/delete mutations in `v3.0.0-beta.1` and clearly counted separately in the selection footer.

Packages cannot be cross-imported between different providers; renaming a file extension does not convert its internal manifest.

---

## Storage types at a glance

| Provider | Chat-only package | Full project package | Legacy import-only | App trash |
| --- | --- | --- | --- | --- |
| **Codex** | `.codexchat` | `.codexproject` | `.codexpack`, `.codexbundle` | Inside Codex home |
| **Google Antigravity** | `.agchat` | `.agproject` | — | Inside Antigravity home |
| **DeepSeek Harness (DSH)** | `.dshchat` | `.dshproject` | — | Inside DSH home |
| **OpenCode / Claude Code / Gemini CLI** | Read-only in v3.0.0-beta.1 | Read-only in v3.0.0-beta.1 | — | — |

Moving a conversation to app trash is recoverable local removal, not a portable backup, and does not reclaim space until permanently purged.

---

## Codex formats (`.codexchat`, `.codexproject`, legacy `.codexpack`/`.codexbundle`)

For Codex, inspection, package creation, dry-run validation, `.jsonl.zst` decoding/recompression, and import are performed by the built-in native C# engine without any third-party migration executable. **Codex CLI 0.148.0+** (or compatible desktop/VS Code bundled runtime) is used only for official conversation deletion and supported legacy-sidebar repair.

### Formal package container
`.codexchat` and `.codexproject` are ZIP containers with `manifest.json`, one or more internal `.codexbundle` files, and (for `.codexproject`) one or more `project-files.zip` payloads.

| Package shape | Current schema |
| --- | --- |
| One-project `.codexchat` | 2 |
| One-project `.codexproject` | 3 |
| Multi-project `.codexchat` or `.codexproject` | 5 |

Before writing project files or Codex data, the native engine verifies entry counts, expanded sizes, declared vs embedded IDs, SHA-256 digests, bundle/project ownership, duplicate/traversal paths, working directories, destination boundaries, and archive structure. Invalid packages fail before commit; interrupted writes use transaction snapshots for rollback.

### `.codexchat` vs `.codexproject`
- **`.codexchat`**: selected main conversations across one or more projects, with no project-directory payload.
- **`.codexproject`**: project-directory payloads (ordinary files, directory structure, empty directories, last-write timestamps; junctions/symlinks/ACLs/ADS skipped) plus linked main and subagent conversations.

### Project-path reassociation & identity modes
- **Path reassociation**: rewrites structured working-directory fields and performs targeted local Codex index / desktop project association updates when mapping to a relocated folder.
- **Merge by original ID**: matches `(destination project, original source ID)` via lineage metadata, supporting round-trip work across machines.
- **Copy as new conversations**: assigns fresh Thread IDs and remaps included main/subagent parent-child IDs together.
- **Paginated & compressed (`.jsonl.zst`) support**:
  - Compressed `.jsonl.zst` rollouts are decoded in bounded streams (up to **8 GiB** decoded rollout; **512 MiB** per entry when rewriting IDs).
  - Formal backups store byte-preserving decoded JSONL with checksums; new imports write JSONL, while merges into an existing compressed target recompress atomically under rollback records.
  - Paginated sessions validate integer `ordinal` continuity and `turn_context` on import. Keep source packages until imported conversations are verified in Codex.

### Project-file conflict modes & resource limits
- Conflict modes: **Require an empty destination** (safest default), **Keep existing files**, or **Overwrite with backup** (creates a recovery ZIP before overwriting same-name files).
- Safety limits: at most 50,000 entries and 128 GB expanded per outer package/bundle/payload; 32 GB per entry; 16 MB metadata files; 64 MB single JSONL record during path rewriting; rejects >=16 MB entries with expansion ratio > 10,000:1.
- Project-file restoration and conversation import are separate phases: if conversation import fails after files were restored, the error lists restored paths and any overwrite recovery backup.

---

## Google Antigravity formats (`.agchat`, `.agproject`)

Antigravity support targets Windows Desktop **2.37.0** SQLite storage (default `%USERPROFILE%\.gemini\antigravity`, including Windows 8.3 short-path normalization). Exit Antigravity before backing up, importing, archiving, deleting, or restoring.

- **`.agchat`**: stores selected conversation SQLite databases, associated auxiliary files, and matching native summary/index records.
- **`.agproject`**: adds a single local project directory's file payload using the shared validated project-file conflict layer.
- **Import semantics**:
  - Preserves each conversation's **original ID and original project ownership**.
  - Skips conversations whose history is already contained in the destination.
  - Merges strictly verified prefix extensions (when the backup contains the full destination history plus newer steps).
  - **Stops on divergent histories** or unverifiable state rather than overwriting.
  - **Current limitations**: generating an independent copy with a new ID and reassigning imported history to a different Antigravity project are not supported; restoring project files to a new directory does not change the conversation's recorded Antigravity project ownership.

---

## DeepSeek Harness formats (`.dshchat`, `.dshproject`)

DSH uses the shared outer ZIP and project-file validation/conflict layer with its own conversation manifest (`schema: 1`, `engine: deepseek-harness`), targeting Desktop `0.2.0-rc.2` (`workspace v2` / `session v4`).

- **`.dshchat`**: selected main conversations across projects, no project payload.
- **`.dshproject`**: selected project directories plus linked main and subagent sessions.
- Supports session v4 `.jsonl` and multi-frame `.jsonl.zstd` logs (128 MiB per log; 2 million character preview cap; up to 10,000 sessions and 50,000 declared files per session).
- Supports both lineage merge (accepts prefix continuations, preserves target-only attachments, rejects divergent merges or conflicting same-name attachments) and independent copy with parent-ID remapping.
- Records transaction manifests in `conversation-manager-trash` for safe rollback and recovery. Real-session writes followed by DSH client restart/resumption have not yet been verified end-to-end; automated write coverage uses synthetic fixtures.

---

## Confidentiality

All formal packages, overwrite recovery ZIPs, and app-trash entries are **unencrypted**. Treat them as sensitive files containing prompts, responses, code, paths, and potential secrets; never attach real packages to public issues.
