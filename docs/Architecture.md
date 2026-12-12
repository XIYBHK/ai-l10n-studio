# 架构概览

本文描述当前工作树。历史方案见 [archive](archive/README.md)，阶段性架构和界面复查见 [ArchitectureReview.md](ArchitectureReview.md) 与 [DetailAudit.md](DetailAudit.md)。

## 入口与边界

- 前端：React 19、TypeScript、Vite、Ant Design 6、Zustand、SWR。
- 后端：Tauri 2、Rust 2024、Tokio、serde、parking_lot。
- `src/main.tsx` 等待偏好和累计统计初始化、应用持久化语言后挂载 UI，再显示窗口。
- `src-tauri/src/main.rs` 仅调用 library 的 `run()`；模块、初始化和 handler 注册位于 `lib.rs`。可执行文件与测试使用同一服务实现。
- 编辑器支持 PO、对象型 JSON 与带表头的 CSV。XLIFF/YAML 元数据解析明确返回不支持错误。

## 前端状态所有权

| 状态                                        | 所有者                          | 持久化                            |
| ------------------------------------------- | ------------------------------- | --------------------------------- |
| 文档、条目、复数槽、编辑草稿、文档/条目版本 | `useTranslationStore`           | 按原格式显式保存                  |
| 任务运行状态、进度、当前文档会话统计        | `useSessionStore`               | 不持久化                          |
| 累计 token、费用、翻译统计                  | `useStatsStore`                 | Tauri store                       |
| 主题、界面语言、系统明暗                    | `useAppStore`                   | 主题/语言持久化；系统明暗仅运行时 |
| 供应商、默认模型、普通设置、系统提示词      | 配置 hooks + Rust `ConfigDraft` | Rust 配置文件                     |
| 翻译记忆和术语管理草稿                      | 专用库 hooks + 管理器编辑快照   | 版本检查后提交                    |

`useTranslationFlow` 编排文件操作、确认入库、目标语言切换、翻译与取消。`useChannelTranslation` 仅处理 Channel、结果补偿与取消生命周期，使用 ref 和 callbacks，不维护第二套 UI 状态。

翻译完成后的短语审核候选也由 flow 持有，绑定文档与条目版本；右侧 `MemoryAdmissionPanel` 只管理勾选、分页和提交状态，不阻挡编辑。多次任务的有效候选合并保留，提交子集后留下未提交项；条目确认、编辑草稿或切换文档会移除过期候选。库管理器默认展示当前翻译目标语言的内容，取消语言筛选可查看全部；筛选不改变完整编辑快照和持久化范围。界面文案仍跟随应用语言。

配置使用 `useAppConfig`、`useModelConfiguration`、`useSystemPrompt` 分别订阅 SWR key；仅读活动模型的组件使用 `useActiveAIConfig`。读取失败与成功读取空配置分开处理：失败可重试，空配置才自动打开设置。

AI 供应商设置由 `AIConfigTab` 编排。`ProviderEditor` 渲染编辑表单，`useProviderEditor` 管理编辑草稿及保存、连接测试和模型发现。

## 数据流

```mermaid
flowchart LR
  UI[React UI] --> Flow[useTranslationFlow]
  Flow --> Doc[Document store]
  Flow --> Session[Session / cumulative stores]
  Flow --> IPC[Command services / Channel transport]
  IPC --> Cmd[Tauri commands]
  Cmd --> AI[AITranslator]
  Cmd --> Formats[Localization format adapters]
  Cmd --> Config[ConfigDraft transaction]
  Cmd --> Discovery[Model discovery]
  AI --> Wire[ModelApi request / response parsing]
  AI --> Catalog[Built-in Rust provider catalog]
  Discovery --> Catalog
  Discovery --> Models[Provider model endpoint]
  Cmd --> Libraries[TM / terms disk transactions]
```

普通命令经 `apiClient` 提供错误 UI，再经 `tauriInvoke` 记录脱敏日志；窗口挂载时通过 `uiFeedback` 绑定 `App.useApp()` 消息实例，保持错误提示的主题和 CSP 上下文。Channel 传输直接使用后者，由 flow 处理失败与通知。不要从组件直接调用原生 `invoke`。

## 后端职责

| 位置                                                   | 职责                                                               |
| ------------------------------------------------------ | ------------------------------------------------------------------ |
| `commands/workspace.rs`                                | 本地化文件读写和普通配置入口                                       |
| `commands/translator.rs`                               | 翻译、优化、单条辅助与取消                                         |
| `commands/ai_config.rs`                                | 供应商与默认模型事务、连接测试、发现请求校验与凭据读取、系统提示词 |
| `commands/log.rs`                                      | 应用/前端日志读取与清理；清理 I/O 错误向上传播                     |
| `services/ai_translator.rs`                            | 记忆命中、去重、提示词、翻译编排与 usage                           |
| `services/provider_client.rs`、`response_validator.rs` | 模型请求协议、重试、响应解析与译文校验                             |
| `formats/`、`services/po_parser.rs`                    | PO/JSON/CSV 适配器、扩展名路由、原子输出及既有 PO 接口             |
| `services/config_draft.rs`                             | 配置加载、校验、版本与事务持久化                                   |
| `services/translation_memory.rs`、`term_library.rs`    | 语言/上下文作用域与短时磁盘事务                                    |
| `services/ai/builtin_catalog.rs`                       | 编译进程序的供应商预设、模型元数据和估价依据                       |
| `services/ai/model_discovery.rs`                       | 本地目录回退、在线模型列表请求、认证、翻页及元数据补全             |

请求协议是 `openai-completions`、`openai-responses`、`anthropic-messages`。`AIProvider` 提供目录元数据，`ModelApi` 选择 HTTP 协议。

## 配置、供应商目录与模型发现

`ConfigDraft::transaction` 在一个写锁内克隆当前配置、执行修改、校验、持久化，再发布内存状态。所有配置命令使用此入口；失败不发布新状态。旧 `draft/apply/update` API 已移除。

公开配置保存为 `config.json`，凭据保存为 `config.secrets.json` 并按稳定 provider ID 定位。查询仅提供 `hasApiKey`，不返回密钥。每个文件原子替换；配置写入失败时恢复原凭据文件。界面主题/语言的唯一持久化入口是 Tauri store，加载路径来自 `get_app_settings_path`。普通模式保留 AppData 路径；便携模式使用 exe 旁 `.config/com.potranslator.gui/app-settings.json`，与后端数据同样隔离。

启动时 `utils/init.rs` 注册 [Rust 静态目录](../src-tauri/src/services/ai/builtin_catalog.rs)。开发版和发行版使用同一目录。设置页通过 `get_all_providers` 加载 8 个内置供应商，快速入口从同一结果中展示 6 个国产预设。预设详情见 [ModelPresets.md](ModelPresets.md)。

已绑定目录且没有可用 Key 的档案从内置目录读取模型。绑定档案有 Key 时，通过 `discover_provider_models` 调用地址对应的 `GET /models`。自定义档案也走模型列表端点，可用于无 Key 的本地服务。服务按协议认证和翻页，仅补全远端已返回模型的缺失元数据。快速入口可直接保存目录默认模型，也可选用发现结果。

快速配置保存目录 ID 和连接参数。对于未绑定目录的档案，仅在 Base URL、协议和模型 ID 唯一匹配时推断目录。目录价目用于本地估算，未知价格请求单独计数。缓存价格缺失为 `None`，显式零价为 `Some(0)`。当前批次由 Channel 命令按配置分组，PO 解析仍完整读入文件。

## 文档与库的一致性

- PO 适配器沿用原解析与序列化。JSON 只接受对象根节点，按路径更新字符串并保留键顺序。CSV 按原始行号更新译文列，保留 BOM、扩展列和单元格内容。首次保存 JSON 或 CSV 会打开导出对话框，之后保存沿用选定的路径。
- 保存合并编辑草稿后取快照；迟到 AI 结果须匹配文档和条目版本。
- 切换文件、关闭窗口、创建目标语言文档前处理未保存修改，并取消、等待任务结束。
- Windows 仅主窗口在创建前关闭系统装饰。`WindowTitleBar` 将文件名、命令入口和窗口控件放在同一行，`MenuBar` 在下一行显示语言、进度和翻译操作。拖动和双击由 Tauri 处理，`windowSnap` 将最大化按钮的物理像素区域交给 Windows 贴靠菜单。其他平台和开发工具保留系统装饰。
- 主窗口标题栏的关闭按钮调用 `close()`。关闭事件先阻止默认操作，完成离开保护后直接等待 `destroy()`，主窗口 capability 允许该操作；重复关闭共用当前流程，失败可重试。Rust 在主窗口实际销毁后结束进程及开发工具，单独关闭开发工具不结束主程序。原生专项证据见 [WindowCloseAudit.md](WindowCloseAudit.md)。
- 新目标语言文档清空译文并另存为新文件。PO 更新头部的 `Language` 与 `Plural-Forms`。JSON 保留原始对象结构，CSV 保留原始表头和原文列。
- AI、去重和 TM 复用译文进入文档时均标记待审核；明确确认才进入已翻译。库写入成功后清除对应状态，后续人工修改继续待审核。
- 成功完成且未取消的翻译任务，如有符合短语筛选条件的新 AI/去重译文，展示右侧可分页的入库列表；窄窗口通过助手入口提示候选数量，不自动打开抽屉。仅收录人工勾选确认的条目；取消保留待审核，写入失败保留候选，文档或条目变化使旧候选失效。已存在的 TM 复用、复数、占位符和长句不重复进入入库列表，仍可在编辑器手动确认。
- TM 与术语库使用共享短时锁、revision 比较和原子替换，锁不跨 AI 请求。管理器刷新不会覆盖已有编辑快照。
- 术语按原文、上下文、规范化语言定位；精确短语约束与风格总结使用同一作用域。
- 普通翻译已携带 PO 上下文、注释和复数元数据。重新翻译待确认条目会跳过记忆命中，并额外传入相邻译文作为未审核参考，不保证质量提升。术语规则可从 PO 编码上下文中匹配 msgctxt；相同位置优先较长短语，短语在其他位置独立出现时仍保留其规则。

## 主题与类型

主窗口在 `AppShell` 调用一次 `useThemeRuntime` 处理系统主题监听和跨窗口 emit。`useTheme` 只读状态并提供 actions；每个窗口用 `useThemeDocument` 在绘制前同步 DOM，主题切换期间禁用过渡。开发工具只读加载偏好，监听主题和语言事件，并支持异步卸载清理。两个窗口都将 Tauri style nonce 传入 `ConfigProvider`；消息使用 `App.useApp()` 上下文，暗色主题使用 `darkAlgorithm`。真实界面回归见 [UIRuntimeAudit.md](UIRuntimeAudit.md)。

设计 token 的唯一来源是 `src/index.css`。所有 UI 文案通过 i18n；两个 locale 字典按逻辑分组，运行时使用默认 `translation` namespace。

IPC payload 优先通过 Rust `ts-rs` 生成。PO、Channel、配置、文件元数据、术语库及内置短语响应直接使用生成类型；前端扩展仅保存运行时审核/草稿信息。见 [DataContract.md](DataContract.md)。

原生桌面关闭/通知、完整业务 E2E 和超大 PO 的性能边界以实际专项验证为准，不能由 mock 测试或目录中存在某个工具推断。
