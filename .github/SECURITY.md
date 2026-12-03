# Security policy

## Supported versions

| Version | Supported |
| --- | --- |
| Latest stable release (`v2.2.x`) | Yes |
| Active v3.0 public beta (`v3.0.0-beta.x`) | Yes (security fixes land in the next beta/stable) |
| Older releases | Upgrade first |

Local storage formats of Codex, Antigravity, DSH, OpenCode, Claude Code, and Gemini CLI can change independently of this project. Reproduce a problem on the latest release or active beta before reporting it.

## Reporting a vulnerability

Use the repository's GitHub **Private vulnerability reporting** or private security-advisory feature. Do not open a public issue for path-traversal, arbitrary-file-write, unsafe-deletion, archive-validation, updater-integrity, local-index-corruption, or release-supply-chain findings until a fix is available.

Include a minimal synthetic reproduction and affected version. Never send a real data root, backup package, session file, SQLite database, access token, private path, or proprietary project.

## Security boundary

- **No credential harvesting**: PrismDeck never reads browser cookies, OAuth tokens, API keys, or login credentials from any AI client. Subscription quota display relies solely on local Codex rollout records and an optional user-configured Claude Code statusline JSON file.
- **Local-first & Air-Gap option**: Aside from optional in-app update checks against `HikiTanis/ai-conversation-manager` (disabled in Air-Gap Offline Mode) and optional loopback `127.0.0.1` OpenCode event polling, PrismDeck makes no network calls.
- **Archive & write safeguards**: The C# and Node compatibility engines validate archive and manifest paths, reject duplicate or traversal entries, dangerous project roots, and reparse-point escapes, verify session and project-payload SHA-256 digests and statistics, check conversation identity and ownership, record pre-write snapshots, limit deletion to resolved scopes, and stop when official deletion protocols refuse an operation.
- **Read-only beta isolation**: `OpenCode`, `Claude Code`, and `Gemini CLI` are strictly read-only in `v3.0.0-beta.1`.

These controls reduce risk but do not make an untrusted backup package safe. Use **Inspect first (no writes)**, review package provenance, keep independent backups, and exit the corresponding client before import, deletion, archive writes, or recovery.

## Release authenticity

Windows binaries are currently **not Authenticode-signed**. Official release assets include `SHA256SUMS.txt` and `update.json`; verify downloaded installers/ZIPs with `Get-FileHash -Algorithm SHA256` before running or extracting. Matching hashes detect altered downloads over HTTPS/GitHub's trust chain but do not replace code signing.

The in-app updater enforces repository/URL allowlists, GitHub HTTPS redirect allowlists, exact byte-length and SHA-256 verification, zip-slip and Windows reserved-name checks, and atomic same-volume replacement with rollback on portable builds.
