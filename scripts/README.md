# 开发工具脚本

## `check-unused-i18n.js`

扫描 `src/` 与 `src-tauri/src/` 的引用，检查 `src/i18n/locales/*.json` 中未使用的叶子键。

```powershell
npm run i18n:check
node --test scripts/scripts.test.js
```

使用 `--fix` 时会更新 locale 文件；运行前应检查 Git diff。动态 i18n 调用按脚本规则保守处理。

## `build-setup.ps1`

Windows x64 的安装、修复、更新、降级、MSI 迁移和卸载共用 `src-tauri/installer/Setup.xaml`。NSIS 打包时由 `studio.nsh` 自动调用 PowerShell 7 和系统 .NET Framework 4.x 编译器，把同一份 WPF 界面嵌入安装器和卸载器。

```powershell
npm run tauri:build -- --bundles nsis
```

产物在 `src-tauri/target/release/bundle/nsis/`。双击 EXE 后，界面按 Windows 显示语言读取 `strings.tsv`，不支持的语言回退到英语。首次安装需使用新目录或空目录，维护时沿用原位置。卸载默认保留用户数据。只有新版卸载引擎能在确认页明确选择删除本地数据。

从已有系统级 MSI 迁移时，先确认当前用户版写入成功，再请求管理员授权移除旧 MSI。取消授权时保留两份安装并提示重试。直接打开单独的企业部署 MSI 仍由 Windows Installer 处理。命令行 `/S` 保持静默，`/P` 使用 NSIS 被动进度模式。

## `portable.js`

为 Windows 生成便携 ZIP：

```powershell
npm run tauri:build
npm run tauri:portable
```

ZIP 只收录 `LICENSE`、`po-translator-gui.exe` 和新建的空文件 `.config/PORTABLE`。Rust 内置供应商目录随 exe 发布。架构参数可传入 `node scripts/portable.js x86_64-pc-windows-msvc`。

脚本依赖以根目录 `package.json` 为准，当前便携打包使用 `adm-zip`。

## `release-assets.js`

`node scripts/release-assets.js version` 核对版本号。跨平台构建按平台 ID 和 Rust target 收集安装包，Windows 额外检查便携 ZIP 内容。汇总后运行 `node scripts/release-assets.js verify`，确认六份文件齐全、非空且不含多余文件。见[发行流程](../.github/workflows/README.md)。
