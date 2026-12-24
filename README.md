<p align="center"><img src="src-tauri/icons/icon.png" width="88" alt=""></p>
<h1 align="center">AI L10n Studio</h1>

<p align="center">把游戏和软件的本地化文件直接交给 AI 起草，逐条审校，保存后导回项目。</p>

<p align="center">
  简体中文 · <a href="./README.en.md">English</a> ·
  <a href="https://github.com/XIYBHK/ai-l10n-studio/releases/latest">下载最新版</a> ·
  <a href="./examples/Game.po">UE 示例</a> ·
  <a href="https://github.com/XIYBHK/ai-l10n-studio/issues">反馈问题</a>
</p>

<p align="center">
  <a href="https://github.com/XIYBHK/ai-l10n-studio/actions/workflows/check.yml"><img src="https://github.com/XIYBHK/ai-l10n-studio/actions/workflows/check.yml/badge.svg?branch=main" alt="Check"></a>
  <a href="https://github.com/XIYBHK/ai-l10n-studio/actions/workflows/ui-e2e.yml"><img src="https://github.com/XIYBHK/ai-l10n-studio/actions/workflows/ui-e2e.yml/badge.svg?branch=main" alt="Windows UI E2E"></a>
  <a href="https://github.com/the-shop/mitnc/blob/v1.1/LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.1-red.svg" alt="License: MITNC-1.1"></a>
</p>

## 从 Unreal Engine 到译文

一条任务提示 `Collect {Count} crystals`，翻成「收集 {Count} 颗水晶」。玩家需要收集多少颗，由游戏决定。翻译时保留变量、`Quest,Crystals` 标识和来源注释，导回项目后，译文就能回到原来的位置。

![Windows 版工作台，审校带有 Count 变量和源文件位置的 UE 任务文本](./assets/screenshots/quest-zh.png)

## 下载

| 平台                    | 最新稳定版                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows x64             | [安装程序](https://github.com/XIYBHK/ai-l10n-studio/releases/latest/download/AI-L10n-Studio-windows-x64-setup.exe) · [便携 ZIP](https://github.com/XIYBHK/ai-l10n-studio/releases/latest/download/AI-L10n-Studio-windows-x64-portable.zip) · [MSI](https://github.com/XIYBHK/ai-l10n-studio/releases/latest/download/AI-L10n-Studio-windows-x64-installer.msi) |
| macOS · Apple Silicon   | [ARM64 DMG](https://github.com/XIYBHK/ai-l10n-studio/releases/latest/download/AI-L10n-Studio-macos-arm64.dmg)                                                                                                                                                                                                                                                  |
| macOS · Intel           | [x64 DMG](https://github.com/XIYBHK/ai-l10n-studio/releases/latest/download/AI-L10n-Studio-macos-x64.dmg)                                                                                                                                                                                                                                                      |
| Linux · Debian / Ubuntu | [amd64 DEB](https://github.com/XIYBHK/ai-l10n-studio/releases/latest/download/AI-L10n-Studio-linux-amd64.deb)                                                                                                                                                                                                                                                  |

- **Windows** 推荐安装程序。便携版请完整解压至可写目录，保留隐藏的 `.config`，运行 `po-translator-gui.exe`。需要 WebView2 运行时。
- **macOS** 在“关于本机”查看芯片类型，下载对应 DMG。Apple Silicon 选 ARM64，Intel 选 x64。
- **Linux** 在下载目录执行 `sudo apt install ./AI-L10n-Studio-linux-amd64.deb`。

Windows 安装包尚无发布者签名。macOS 应用仅做临时签名，未经 Apple 公证。系统可能提示或阻止打开。可在[发行页](https://github.com/XIYBHK/ai-l10n-studio/releases/latest)查看版本说明和 [SHA-256 校验码](https://github.com/XIYBHK/ai-l10n-studio/releases/latest/download/SHA256SUMS.txt)。

**从 1.0.0 升级需要手动下载一次。** 1.0.1 起可在右上角「更多 → 软件更新」手动检查或关闭每 12 小时一次的后台检查。检查只访问 GitHub 发行清单，不上传翻译内容。安装版下载后验证更新签名，确认重启前会保护未保存的译文。便携版请手动下载 ZIP 并保留原有 `.config` 文件夹。

## 用一份文件试译

1. 下载 [Game.po](https://github.com/XIYBHK/ai-l10n-studio/raw/refs/heads/main/examples/Game.po) 并保存副本，或从 UE 本地化控制面板导出目标语言的 PO。把文件拖进窗口，检查目标语言。
2. 无需密钥即可打开文件、手动编辑和保存。需要自动翻译时，点击**配置 AI 翻译**，选择供应商、密钥和默认模型。可使用 DeepSeek、通义千问、OpenAI 等服务或兼容接口。
3. 点击**批量翻译**。检查待确认条目的上下文与占位符，按需采用单条 AI 建议。点击原文高亮词可以查看术语库里的推荐译法。
4. **确认译文**后，原文与译文进入翻译记忆库。下个版本中匹配原文、语境和目标语言的条目可复用译文。PO 来源注释变化也可能影响匹配。
5. **保存**可随时保留进度。交付前打开**交付检查**，查看未译、待审以及变量、标签、换行等异常，点选条目修订，再另存为副本。在 UE 中导入并编译本地化资源，确认实际效果。

示例取自 UE 5.6 的独立测试工程。中文版和法语版样例均已在 UE 命令行完成导出、回导和编译检查。示范画面使用本地模拟译文，实际结果取决于所选模型。

## 支持的文件

| 文件                              | 适用场景                         | 保存时保留                                             |
| --------------------------------- | -------------------------------- | ------------------------------------------------------ |
| [PO](./examples/test.en-zh_CN.po) | UE 游戏文本、gettext 软件界面    | 文件头、注释、语境、复数和多行文本                     |
| JSON                              | 嵌套语言包，根节点为对象         | 键顺序、非字符串数据，未翻译项保留原文                 |
| CSV                               | 有可识别原文表头的策划表和外包表 | 列顺序、扩展列、转义与 UTF-8 BOM，必要时新增 target 列 |

JSON 和 CSV 首次保存会提示选择路径。打开已有译文的 CSV 后请先确认译文语言。按 `Ctrl+K` 或 `⌘K` 可搜索条目、执行命令和筛选占位符、标签或换行异常。[格式与表头约定](./docs/DataContract.md)

## 模型、隐私与成本

AI 请求会将待译文本及所需上下文发送到选定的服务，可能产生费用。请先确认项目允许使用该服务。密钥保存在本机未加密的 `config.secrets.json` 中。提示词日志可能含原文和译文，报告问题时请移除密钥与项目私有内容。不要直接分享用过的便携目录。详见[安全说明](./docs/SECURITY_NOTES.md)。

## 从源码运行

使用 Node.js 22.12+、npm 和稳定版 Rust，先安装 [Tauri 2 系统依赖](https://v2.tauri.app/start/prerequisites/)。Windows 需要 Visual Studio C++ Build Tools。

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

[开发文档](./docs/README.md) · [架构](./docs/Architecture.md) · [桌面回归](./e2e-tests/README.md) · [构建与发行](./.github/workflows/README.md) · [更新日志](./CHANGELOG.md) · [MITNC-1.1 许可证（源码可用）](./LICENSE)
