<p align="center"><img src="src-tauri/icons/icon.png" width="88" alt=""></p>
<h1 align="center">AI L10n Studio</h1>

<p align="center">Translate game and software localization files with AI, review each entry, and bring the file back into your project.</p>

<p align="center">
  <a href="./README.md">简体中文</a> · English ·
  <a href="https://github.com/XIYBHK/ai-l10n-studio/releases/latest">Download</a> ·
  <a href="./examples/Game.po">Unreal sample</a> ·
  <a href="https://github.com/XIYBHK/ai-l10n-studio/issues">Issues</a>
</p>

<p align="center">
  <a href="https://github.com/XIYBHK/ai-l10n-studio/actions/workflows/check.yml"><img src="https://github.com/XIYBHK/ai-l10n-studio/actions/workflows/check.yml/badge.svg?branch=main" alt="Check"></a>
  <a href="https://github.com/XIYBHK/ai-l10n-studio/actions/workflows/ui-e2e.yml"><img src="https://github.com/XIYBHK/ai-l10n-studio/actions/workflows/ui-e2e.yml/badge.svg?branch=main" alt="Windows UI E2E"></a>
  <a href="https://github.com/the-shop/mitnc/blob/v1.1/LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.1-red.svg" alt="License: MITNC-1.1"></a>
</p>

## From Unreal Engine to a translated file

In the quest objective `Collect {Count} crystals`, the game supplies the number at runtime. Translate the words and keep `{Count}`, the key `Quest,Crystals` and the source reference intact. Import the file back into Unreal Engine to put the translation in the right place.

![Reviewing a French quest translation in the Windows editor](./assets/screenshots/quest-en.png)

## Download

| Platform                | Latest stable release                                                                                                                                                                                                                                                                                                                                               |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows x64             | [Installer](https://github.com/XIYBHK/ai-l10n-studio/releases/latest/download/AI-L10n-Studio-windows-x64-setup.exe) · [Portable ZIP](https://github.com/XIYBHK/ai-l10n-studio/releases/latest/download/AI-L10n-Studio-windows-x64-portable.zip) · [MSI](https://github.com/XIYBHK/ai-l10n-studio/releases/latest/download/AI-L10n-Studio-windows-x64-installer.msi) |
| macOS · Apple Silicon   | [ARM64 DMG](https://github.com/XIYBHK/ai-l10n-studio/releases/latest/download/AI-L10n-Studio-macos-arm64.dmg)                                                                                                                                                                                                                                                       |
| macOS · Intel           | [x64 DMG](https://github.com/XIYBHK/ai-l10n-studio/releases/latest/download/AI-L10n-Studio-macos-x64.dmg)                                                                                                                                                                                                                                                           |
| Linux · Debian / Ubuntu | [amd64 DEB](https://github.com/XIYBHK/ai-l10n-studio/releases/latest/download/AI-L10n-Studio-linux-amd64.deb)                                                                                                                                                                                                                                                       |

- **Windows** requires WebView2. Choose the installer or extract the entire portable ZIP, including the hidden `.config` folder, into a writable location and run `po-translator-gui.exe`.
- **macOS** users can check About This Mac to pick Apple Silicon or Intel.
- **Linux** users can run `sudo apt install ./AI-L10n-Studio-linux-amd64.deb` from the download directory.

Windows packages have no publisher certificate. Mac builds use ad-hoc signing without Apple notarization. Your OS may warn or block launch. Check the [release notes](https://github.com/XIYBHK/ai-l10n-studio/releases/latest) and [SHA-256 checksums](https://github.com/XIYBHK/ai-l10n-studio/releases/latest/download/SHA256SUMS.txt).

**Upgrading from 1.0.0 requires one manual download.** Starting with 1.0.1, use **More → Software updates** to check manually or disable the automatic 12-hour check. The check reads the GitHub release feed without sending your translations. Installed builds verify the download signature and protect pending edits before restarting. For portable builds, download the ZIP manually and keep your existing `.config` folder.

## Try the workflow

1. Export a PO file for your target culture from the Unreal Localization Dashboard, or save a copy of [Game.po](https://github.com/XIYBHK/ai-l10n-studio/raw/refs/heads/main/examples/Game.po). Drag it into the editor and verify the target language. The sample targets Simplified Chinese.
2. Open, edit and save files without a key. For automatic translation, select **Set Up AI Translation** and choose a provider, API key and default model. Options include DeepSeek, Qwen, OpenAI and compatible endpoints.
3. Click **Batch Translate**. Review drafts alongside the original text, context and source comments. Select a highlighted term for the glossary suggestion or request a revision for one entry.
4. **Confirm** a translation to add it to translation memory. Matching text in the same context and target language can be reused in a later release. Changes to PO source comments can affect matching.
5. **Save** at any time to keep your progress. Open **Delivery Check** to find untranslated or unreviewed entries and placeholder, markup or line-break issues. Fix them and save a copy, then verify the result by importing the file and compiling the localization resources in Unreal Engine.

The demo uses an isolated UE 5.6 project with Chinese and French exports. Both were imported back and compiled with Unreal commandlets. The screenshots use local simulated translations.

## Formats and review

| Format                                    | What survives a round trip                                                                    |
| ----------------------------------------- | --------------------------------------------------------------------------------------------- |
| [Gettext PO](./examples/test.en-zh_CN.po) | Headers, comments, context, plurals and multiline strings                                     |
| JSON with an object root                  | Nested keys, key order and non-string values. Untranslated strings keep their source.         |
| CSV with a recognized source header       | Column order, additional fields, quoting and UTF-8 BOM. A target column is added when needed. |

On first save, JSON and CSV prompt for an output path. Check the language of existing CSV translations. Use `Ctrl+K` or `⌘K` to find entries, run commands or filter placeholder, markup and line-break issues.

## Privacy and cost

AI features send text and relevant context to your configured provider and may incur charges. Check your project's data policy first. Keys are stored locally in an unencrypted `config.secrets.json` file. Prompt logs can include source text and translations. Redact private data before reporting an issue. Do not share a used portable directory.

## Development

Install Node.js 22.12+, npm, stable Rust and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
npm ci
npm run tauri:dev
```

```sh
npm run test:run
npm run test:scripts
cargo test --manifest-path src-tauri/Cargo.toml --locked --features ts-rs
npm run tauri:build
```

[Documentation (Chinese)](./docs/README.md) · [Build and release](./.github/workflows/README.md) · [Changelog](./CHANGELOG.md) · [MITNC-1.1 license (source-available)](./LICENSE)
