## Summary

Describe the user-visible change and why it is needed.

## Safety, privacy & compatibility

- [ ] I considered project-path, archive, deletion, grouped cross-source operations, and local index safety.
- [ ] I did not include real conversations, project data, user paths, IDs, credentials, screenshots of private data, or secrets.
- [ ] New user-facing text is available in both Chinese and English.
- [ ] Telemetry/usage metrics preserve honest provenance (Measured / Estimated `≈` / Unavailable `—`) and keep API cost separate from subscription quotas.
- [ ] Backup-format, updater, or documentation changes are updated accordingly.

## Verification

- [ ] `.\scripts\package.ps1 -SkipUiTests` (or targeted `npm test`, `npm run test:bridge`, `cargo test --locked`, `Verify-Release.ps1`)
- [ ] Retained WPF tests when relevant: `.\scripts\test.ps1 -NoBuild`
- [ ] Relevant manual flow checked with synthetic data
