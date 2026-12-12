# 开发工具脚本

## `check-unused-i18n.js`

扫描 `src/` 与 `src-tauri/src/` 的引用，检查 `src/i18n/locales/*.json` 中未使用的叶子键。

```powershell
npm run i18n:check
node --test scripts/scripts.test.js
```

使用 `--fix` 时会更新 locale 文件；运行前应检查 Git diff。动态 i18n 调用按脚本规则保守处理。

## `portable.js`

为 Windows 生成便携 ZIP：

```powershell
npm run tauri:build
npm run tauri:portable
```

ZIP 只收录 `po-translator-gui.exe` 和新建的空文件 `.config/PORTABLE`。Rust 内置供应商目录随 exe 发布。架构参数可传入 `node scripts/portable.js x86_64-pc-windows-msvc`。

脚本依赖以根目录 `package.json` 为准，当前便携打包使用 `adm-zip`。

## `release-assets.js`

`node scripts/release-assets.js version` 核对版本号。跨平台构建按平台 ID 和 Rust target 收集安装包，Windows 额外检查便携 ZIP 内容。汇总后运行 `node scripts/release-assets.js verify`，确认六份文件齐全、非空且不含多余文件。见[发行流程](../.github/workflows/README.md)。
