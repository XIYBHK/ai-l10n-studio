# AI L10n Studio

Tauri 2 + React 19 + TypeScript + Rust 桌面本地化工具。批量翻译结果进入文档后标记待审核，经人工确认才收录到翻译记忆库。写入文件需单独保存。

## 当前能力

### 翻译与审校

- 工作台采用 macOS 液态玻璃风格，可选择亮色、暗色或跟随系统主题。
- 编辑时检查译文的占位符、HTML/XML 标签和首尾及总换行数。在编辑器内显示详情，在条目列表标记问题，保存仍可继续。
- 原文术语根据译文是否含有标准译法显示不同状态。术语浮卡提供复制，未对齐时可替换旧译、替换选中文本或在光标处插入。
- 单条 AI 辅助支持生成、润色、精简和术语对齐。建议卡并排显示当前译文和建议译文，用户采纳后才更新编辑草稿。
- 按 `⌘K` / `Ctrl+K` 打开 Spotlight 命令面板，可运行常用操作，按原文、译文或上下文搜索并跳转条目，也可筛选 QA 异常。
- 大文件列表采用虚拟滚动，复用未修改条目的 QA 结果。批量翻译合并刷新进度和译文，任务结束时立即刷新剩余结果。

### 支持格式

| 格式    | 适用范围与导出保留内容                                                                                |
| ------- | ----------------------------------------------------------------------------------------------------- |
| `.po`   | gettext 文件。保留文件头、注释、上下文、复数与多行文本。                                              |
| `.json` | 对象根节点，可包含嵌套对象。保留键顺序与非字符串数据，未翻译项保留原文。                              |
| `.csv`  | 含可识别原文表头的表格。保留表头、行顺序、扩展列、单元格内容与 UTF-8 BOM。缺少译文列时追加 `target`。 |

三种格式均支持文件选择与拖放。JSON 和 CSV 首次保存会提示选择导出路径。表头别名与格式边界见 [数据契约](./docs/DataContract.md#文档与翻译输入)。

### 模型与翻译资产

- AI 配置使用 `ConfigDraft` 事务模型，以稳定 `providerId` 管理多个模型，并单独选择 `defaultModel`。
- `config.json` 保存公开配置，API key 按供应商 ID 写入同目录 `config.secrets.json`；查询仅返回 `hasApiKey` 状态。
- Rust 内置 8 个供应商。DeepSeek、Qwen、Kimi、智谱、MiniMax、硅基流动可快速接入，OpenAI 和 Gemini 可从“添加内置供应商”进入。快速配置可填 Key 直接保存，也可在线发现模型后选择默认项。Rust 支持 OpenAI Completions、OpenAI Responses 和 Anthropic Messages，Gemini 使用 OpenAI 兼容接口。
- 翻译记忆库和术语库按 `revision` 原子写入，冲突拒绝提交；记录按上下文和语言隔离，旧格式不自动迁移。
- 新建目标语言文档会保留原文和上下文并清空译文，需另存为独立文件。
- 插件自动升级依赖仍存在，但当前主流程未启用自动升级。

## 环境与安装

Node.js 要求 `^20.19.0 || ^22.12.0 || >=24.0.0`，与 Vite/jsdom 的已安装版本一致；npm `>=9.0.0`。开发还需要 stable Rust；Windows 需要 Visual Studio C++ Build Tools 和 WebView2。PowerShell 7：

```powershell
npm install
npm run tauri:dev
```

常用检查：

```powershell
npm run test:run
npm run format:check
npm run i18n:check
cd src-tauri
cargo test --locked --features ts-rs --quiet
```

## 构建与便携包

```powershell
npm run tauri:build
npm run tauri:portable
```

便携 ZIP 只包含 `po-translator-gui.exe` 和新建的 `.config/PORTABLE` 标记。供应商目录编译在程序中，个人配置、翻译记忆库和密钥由便携数据目录管理。

## 文档入口

- [文档索引](./docs/README.md)
- [数据契约](./docs/DataContract.md)
- [安全说明](./docs/SECURITY_NOTES.md)
- [主题指南](./docs/THEME.md)
- [颜色系统](./docs/COLOR_SYSTEM.md)
- [错误目录](./docs/ERRORS.md)

`src/` 是 React 前端，`src-tauri/src/` 是 Tauri 命令和 Rust 服务，`e2e-tests/` 是基于 release exe 的桌面界面回归项目。供应商预设以 [Rust 内置目录](src-tauri/src/services/ai/builtin_catalog.rs) 为准。当前架构见 [Architecture.md](docs/Architecture.md)，历史复查见 [ArchitectureReview.md](docs/ArchitectureReview.md) 和 [UIRuntimeAudit.md](docs/UIRuntimeAudit.md)。
