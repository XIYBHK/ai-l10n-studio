# GitHub Actions Workflows

This repository currently uses five active automation entries:

## Active Workflows

### 1. `check.yml`

Trigger:

- `push` to `main` and `feature/*`
- `pull_request` targeting `main`
- manual dispatch

What it does:

- checks Prettier formatting
- checks Rust formatting
- builds the frontend (`npm run build`)
- runs frontend UI tests (`npm run test:run`)
- runs Rust tests
- runs Clippy on library and binary targets with warnings denied

Important note:

- this workflow is now a pure validation workflow
- it no longer auto-formats code or pushes bot commits

### 2. `ui-e2e.yml`

Trigger:

- `push` to `main`
- manual dispatch

What it does:

- installs the locked Playwright CDP client from `e2e-tests/cdp/`
- builds one release Tauri binary without bundling
- runs `test:e2e:desktop` and `test:e2e:visual` against the isolated system WebView2
- uploads the visual screenshots even when a check fails

Current desktop E2E scope:

- PO, JSON and CSV workflows with loopback translation and disk validation
- production CSP, settings, libraries, theme changes, editor shortcuts, and developer window behavior
- native close, discard, and save failure/retry
- four visual scenes with geometry checks; pixel comparisons run locally in `verify:all`

### 3. `build.yml`

Trigger:

- manual dispatch for standalone artifacts, or called by Release

What it does:

- builds Tauri artifacts on Windows, macOS, and Ubuntu
- uploads platform artifacts for inspection

Current artifact targets:

- Windows x64: MSI, NSIS with a shared WPF interface for installation and maintenance, and portable ZIP. See [local packaging](../../scripts/README.md#build-setupps1).
- macOS: separate Apple Silicon and Intel DMGs with architecture, ad-hoc signature and image checks
- Linux amd64: DEB with package metadata checks

The jobs use explicit [Tauri targets](https://github.com/tauri-apps/tauri-action), locked dependencies and read-only repository permissions. [Readest](https://github.com/readest/readest/blob/main/.github/workflows/release.yml) demonstrates a universal Mac alternative. [Cherry Studio](https://github.com/CherryHQ/cherry-studio/blob/main/.github/workflows/release.yml) checks the draft inventory before distribution.

### 4. `release.yml`

Trigger:

- push tag matching `v*`
- manual dispatch

What it does:

- verifies that versions match and that the commit is on main
- skips packaging when the version is already public, including the tag push created by publishing a draft
- calls Build and checks eight non-empty artifacts, including the two macOS updater archives
- signs five update targets and verifies them against the public key embedded in the application
- creates a draft with the eight artifacts, `latest.json` and `SHA256SUMS.txt`
- grants release write access only to the draft job

Notes:

- Linux currently publishes DEB artifacts
- Release uses the same Ubuntu system dependency baseline as CI where possible
- Configure `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` as environment secrets in `updater-signing`.
  Restrict deployments to the `main` branch and `v*` release tags. Only the draft job uses this environment.
  Use the original Tauri signing key contents, never a Windows DPAPI file. Keep a recoverable encrypted backup outside the repository.
  The Build workflow needs no signing secrets. A missing or mismatched key blocks draft creation.
  Do not rotate the updater key without shipping a transition build trusted by existing clients.

### 5. `dependabot.yml`

Schedules:

- npm: weekly
- cargo: weekly
- GitHub Actions: monthly

## Recommended Usage

### Normal development

- push code or open a PR
- rely on `check.yml` as the main quality gate
- run `ui-e2e.yml` when you need real desktop shell verification
- run `build.yml` manually when you need cross-platform packaging verification

### Release flow

1. Align versions in package.json, Cargo.toml, tauri.conf.json and both lockfiles. Prepare docs/releases/vX.Y.Z.md.
2. Run Release from main or push the matching vX.Y.Z tag. Existing releases are never overwritten.
3. Verify Check and UI E2E passed on that commit. Inspect the draft, download the assets and verify their hashes. Test available platforms before publishing manually.
4. Confirm the public release tag points at the tested commit and the latest download links work.

## Maintenance Notes

- Keep workflow docs aligned with actual workflow files
- If a workflow is removed or disabled, update this file in the same change
- Prefer validation in CI and formatting locally or via dedicated scripts
