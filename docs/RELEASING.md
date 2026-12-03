# Releasing PrismDeck (AI Conversation Manager)

This checklist is for maintainers preparing a public GitHub Release (either a **Beta Pre-release** such as `v3.0.0-beta.1` or a **Stable Release** such as `v3.0.0`). Run it on Windows x64 from a clean checkout.

## 1. Prepare the version & documentation

`VERSION` is the canonical version across all build scripts, manifests, and CI. It must be either:
- a stable semantic version (`MAJOR.MINOR.PATCH`, e.g. `3.0.0`), or
- a semantic prerelease (`MAJOR.MINOR.PATCH-prerelease`, e.g. `3.0.0-beta.1`).

Before tagging a release:

1. Update `VERSION`.
2. Sync the version string in:
   - `desktop/package.json` and `desktop/package-lock.json` (both root and `packages[""]`)
   - `desktop/src-tauri/Cargo.toml` and `desktop/src-tauri/Cargo.lock` (`conversation-manager-desktop`)
   - `desktop/src-tauri/tauri.conf.json`
   - (`src/CodexConversationManager/CodexConversationManager.csproj` reads `VERSION` automatically and derives the numeric 3-part `AssemblyVersion`/`FileVersion`.)
3. Create `docs/releases/v<version>.md` (used directly as the GitHub Release body and embedded in `update.json`).
4. Add a dated section in `CHANGELOG.md`.
5. Update version links and download filenames in `README.md`, `README.en.md`, `README.zh-CN.md`, and `desktop/packaging/README.txt`.

Run the source-level consistency check:

```powershell
$version = (Get-Content .\VERSION -Raw).Trim()
.\scripts\Verify-Release.ps1 -Version $version
```

Do not proceed until it passes.

## 2. Build, test, and package

Run the complete local release pipeline:

```powershell
.\scripts\package.ps1 -SkipUiTests
```

(Omit `-SkipUiTests` on an interactive desktop session if you also want to execute the retained legacy WPF render tests.)

The pipeline performs:
1. Source and documentation version consistency validation (`Verify-Release.ps1`).
2. Frontend install/build, React/Vitest tests, compatibility bridge tests (Codex/DSH/Antigravity), Rust unit tests (`cargo test --locked`), Tauri Release build, and `desktop/tests/updater-smoke.ps1`.
3. C# engine self-tests (`scripts/test.ps1`) and DSH backend/fixture tests (`scripts/test-providers.ps1`).
4. NSIS installer bundling (`PrismDeck_<version>_x64-setup.exe`), Portable ZIP assembly (with `engine/` and bundled Node.js runtime + notices), `SHA256SUMS.txt`, and `update.json` (with `prerelease: true` for prerelease versions).
5. End-to-end packaged archive verification (`Verify-Release.ps1 -PackagePath ...`): verifies hashes, `update.json`, required runtime/adapter files, absence of private/dev files, and PE executable versions.

Requires Windows x64, Node.js 24 (x64 with Zstd support), .NET SDK 8.x, Rust stable MSVC, and Microsoft C++ Build Tools.

## 3. Inspect release assets

Confirm `release/v<version>/` contains:

- `AI-Conversation-Manager-<version>-Windows-x64-Setup.exe`
- `AI-Conversation-Manager-<version>-Windows-x64-Portable.zip`
- `SHA256SUMS.txt`
- `update.json`
- `README.txt`

> **Asset naming note**: Keep the `AI-Conversation-Manager-<version>-Windows-x64-*` filename and `conversation-manager-desktop.exe` binary name so the legacy Windows updater (`v2.1.0`–`v2.2.1`) continues to upgrade smoothly to future stable releases.

Verify checksums independently if desired:

```powershell
$version = (Get-Content .\VERSION -Raw).Trim()
Get-FileHash -Algorithm SHA256 ".\release\v$version\AI-Conversation-Manager-$version-Windows-x64-Setup.exe"
Get-FileHash -Algorithm SHA256 ".\release\v$version\AI-Conversation-Manager-$version-Windows-x64-Portable.zip"
Get-Content ".\release\v$version\SHA256SUMS.txt"
```

Keep the unsigned-binary and SHA-256 verification notice in READMEs and release notes until Authenticode signing is introduced.

## 4. Commit, tag, and push to GitHub

Check working tree cleanliness (remember `release/*`, `artifacts/`, `desktop/dist/`, `desktop/src-tauri/target/`, and `desktop/src-tauri/engine/` are gitignored and must not be committed):

```powershell
git status --short
git diff --check
```

Commit all intended changes, then create an annotated tag matching `VERSION`:

```powershell
$version = (Get-Content .\VERSION -Raw).Trim()
git tag -a "v$version" -m "PrismDeck v$version"
git push origin main
# Wait for the branch Build and test workflow to pass, then push the tag:
git push origin "v$version"
```

## 5. Verify the GitHub Release

`.github/workflows/release.yml` automatically:
- verifies that the pushed tag exactly equals `v$VERSION` and passes `Verify-Release.ps1`;
- rebuilds, retests, and packages all Windows x64 assets from the tagged commit;
- publishes the release using `docs/releases/v<version>.md`:
  - **Prerelease tags** (e.g. `v3.0.0-beta.1`) are published with `--prerelease --latest=false` so stable users on `v2.2.1` remain untouched.
  - **Stable tags** (e.g. `v3.0.0`) are published with `--prerelease=false --latest`.

After the workflow completes, verify on GitHub:
- the workflow run is green;
- the release badge (**Pre-release** vs **Latest**) is correct;
- all 4 assets (`Setup.exe`, `Portable.zip`, `SHA256SUMS.txt`, `update.json`) are attached and downloadable;
- README links point cleanly to the published tag.
