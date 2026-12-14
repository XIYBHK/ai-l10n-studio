# IPC 与前端接口

注册入口是 `src-tauri/src/lib.rs::run`。命令参数和返回值以 Rust 实现及生成类型为准。

## 已注册命令

| 命令模块                 | IPC 名称                                                                                                                                                                                                                                                    |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workspace.rs`           | `parse_po_file`、`save_po_file`、`parse_localization_file`、`save_localization_file`、`snapshot_localization_save_destination`、`get_app_config`、`update_app_config`                                                                                       |
| `translator.rs`          | `cancel_translation`、`contextual_refine`、`translate_batch_with_channel`、`assist_single_entry`                                                                                                                                                            |
| `translation_library.rs` | `get_translation_memory`、`get_builtin_phrases`、`merge_builtin_phrases`、`save_translation_memory`、`confirm_translations`、`get_term_library`、`add_term_to_library`、`remove_term_from_library`、`generate_style_summary`、`should_update_style_summary` |
| `ai_config.rs`           | `get_model_configuration`、`save_model_provider`、`remove_model_provider`、`set_default_model`、`test_model_provider`、`discover_provider_models`、`get_system_prompt`、`update_system_prompt`、`reset_system_prompt`                                       |
| `ai_model_commands.rs`   | `get_model_info`、`get_all_providers`                                                                                                                                                                                                                       |
| `file_format.rs`         | `detect_file_format`、`get_file_metadata`                                                                                                                                                                                                                   |
| `language.rs`            | `detect_text_language`、`get_supported_langs`                                                                                                                                                                                                               |
| `log.rs`                 | `get_app_logs`、`clear_app_logs`                                                                                                                                                                                                                            |
| `prompt_log.rs`          | `get_prompt_logs`、`clear_prompt_logs`                                                                                                                                                                                                                      |
| `system.rs`              | `get_app_settings_path`                                                                                                                                                                                                                                     |

服务使用 `AppError` 分类并通过 `?` 传播；部分命令边界仍序列化为 String，前端以命令失败处理。日志清理失败会返回错误，不能显示为成功。

## 前端调用

`src/services/` 按功能提供命令对象：

| 文件                   | 对象                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------- |
| aiCommands.ts          | modelConfigurationCommands、aiProviderCommands、aiModelCommands、systemPromptCommands |
| configCommands.ts      | configCommands                                                                        |
| fileCommands.ts        | localizationFileCommands、fileFormatCommands、dialogCommands                          |
| logCommands.ts         | logCommands                                                                           |
| termCommands.ts        | translationMemoryCommands、termLibraryCommands                                        |
| translationCommands.ts | i18nCommands                                                                          |

普通命令经 `apiClient.invoke` 处理 UI 错误，再经 `tauriInvoke` 脱敏日志后调用 Tauri。错误提示使用 `uiFeedback` 绑定的 `App.useApp()` 实例；初始化尚未挂载窗口时，失败由启动错误页处理。options.silent/showErrorMessage 只控制 UI 提示，不控制传输或重试；没有自动重试包装器。Channel hook 直接使用脱敏传输层，由业务 flow 处理错误。

`configCommands.getSettingsPath()` 调用 `get_app_settings_path`，返回当前普通/便携模式下的偏好文件绝对路径；Tauri store 使用该路径，不再依赖插件默认的普通 AppData 根目录。开发工具仅拥有 store load/get 权限。

原生文件选择和保存使用 dialog 插件。`parse_localization_file({ filePath })` 按扩展名返回 `UnifiedDocument`，`parse_po_file` 返回 `PODocument`。工作区允许通过“所有文件”选择 `.txt` 中的 PO 内容。读取路径必须存在，输出路径允许新文件名但要求已有合法父目录。

`save_localization_file` 和 `save_po_file` 都接收 `{ filePath, document, destinationBase? }`，文档类型与各自解析接口对应。通用接口要求扩展名匹配格式。原址保存使用读取或上次保存得到的 `PODocument.disk_base`。用户选择新路径后，立即调用 `snapshot_localization_save_destination({ filePath })`，并将取得的快照作为 `destinationBase` 传给保存命令。冲突返回 `DOCUMENT_DISK_CONFLICT`。成功返回新的 `DiskBase`，调用方应保存到当前文档供下次使用。

## 模型配置

```typescript
const configuration = await modelConfigurationCommands.get();
const providers = await aiProviderCommands.getAll();
await modelConfigurationCommands.saveProvider(profile, apiKey, defaultModelId);
await modelConfigurationCommands.setDefault({ providerId, modelId });
const result = await modelConfigurationCommands.testProvider(profile, apiKey, modelId);
const models = await modelConfigurationCommands.discoverModels(profile, apiKey);
```

保存时，`apiKey` 为 `null` 表示保留已存密钥，空字符串表示清除。`defaultModelId` 可在保存供应商的同一事务中设为默认。供应商查询返回 `profile` 与 `hasApiKey`。

`get_all_providers` 读取 Rust 内置目录，返回供应商 ID、显示名称、Base URL、协议和默认模型。快速预设和“添加内置供应商”共用这份结果。

`discover_provider_models` 可在保存前接收合法的档案与本次输入的 Key。已绑定目录的档案在没有可用 Key 时返回内置模型，目录只有连接预设时返回默认模型。有 Key 的绑定档案和自定义档案使用 `GET {baseUrl}/models`。Anthropic 协议带版本头并支持最多 10 页。发送 Key 时，OpenAI 两种协议和绑定 MiniMax 目录的 Anthropic 档案使用 Bearer，其他 Anthropic 档案使用 `x-api-key`。复用已存 Key 前会核对 Base URL、协议和启用的代理。

翻译和模型发现的 HTTP 错误仅返回状态码、错误类别和安全的请求 ID。翻译收到 429 时按 `Retry-After` 的秒数或 HTTP 日期等待，缺失或无效时依次等待 1、2 秒，最多发送三次请求。等待超过剩余请求时间或 60 秒时立即返回限流错误，用户取消会中断等待。

在线结果保留远端已有值，仅为远端列出的模型补全缺失元数据。已绑定档案按目录 ID 匹配，未绑定档案按端点、协议和模型 ID 唯一匹配。高级编辑按 ID 合并模型，保留已有条目顺序与用户填入的字段。快速配置展示在线返回的选项，可在同一次保存中将所选模型设为默认。

连接测试使用真实请求，保存配置本身只写入本地。协议、地址和类型见 [DataContract.md](DataContract.md)，快速预设见 [ModelPresets.md](ModelPresets.md)。

普通配置 update 仅接受 useTranslationMemory、logLevel、batchSize、timeoutSeconds、logRetentionDays、logMaxSize、logMaxCount。供应商和提示词使用专用命令，禁止通过普通 patch 修改。批次为 1–25，超时大于零；所有写入最终进入 ConfigDraft.transaction。

## 配置 hooks 与主题

| Hook                                  | 内容                                                        |
| ------------------------------------- | ----------------------------------------------------------- |
| useAppConfig                          | SWR app_config                                              |
| useModelConfiguration                 | SWR model_configuration；configuration/loading/error/mutate |
| useSystemPrompt                       | SWR system_prompt                                           |
| useActiveAIConfig                     | 只订阅 model_configuration 并派生活动模型摘要               |
| useTheme                              | 纯主题状态与 actions                                        |
| useThemeRuntime                       | 主 AppShell 唯一的主题全局副作用                            |
| useThemeDocument                      | 每个窗口绘制前同步自己的 DOM 主题并暂时禁用过渡             |
| useTranslationMemory / useTermLibrary | 库读取与刷新；管理器保留版本编辑快照                        |

初始化读取失败显示错误和重试；成功读取无默认模型时才自动打开设置。持久化初始化完成前不挂载主交互 UI。

## Channel 翻译与取消

```typescript
const { translateBatch, cancelTranslation, cancelAndWait, reset } = useChannelTranslation();
const result = await translateBatch(inputs, targetLanguage, {
  onItems: (items) => applyItems(items),
  onStats: (stats) => receiveCumulativeSnapshot(stats),
  onProgress: (processed, total, percentage) => updateProgress(percentage),
});
```

可选第四个参数 refineRequests 将同一传输流程用于 contextual_refine。结果 index 对应输入数组，重复原文及复数槽保持位置映射；最终返回值补偿漏到的 Channel items。取消可早于 task_id 到达，cancelAndWait 等待当前请求实际结束。reset 中止回写并请求取消，离开文档使用 cancelAndWait。

传输 hook 不返回第二套 progress/stats/isTranslating 状态。会话状态属于 useSessionStore，统计快照由 flow 按差值累加；累计统计属于 useStatsStore。

已开始的任务如果有一批失败，最终结果保留已返回译文与累计用量，并附加 failure：batch_start/batch_end 是原输入数组中的半开区间，failed_indices 是可准确定位的原输入索引；整批响应无法解析时不推断具体条目。工作区提供手动继续，仅重发当前文档、当前目标语言下尚未取得结果且版本未变的槽。没有自动续跑、持久队列或对新文档的回写。

## 库操作

- `translationMemoryCommands.get()` 返回 `TranslationMemorySnapshot`。`revision` 为数字版本，`content_base` 为绑定读取时磁盘内容的不透明字符串。`memory` 是记忆键到译文的映射（`Record<string, string>`），`stats` 为 `MemoryStats`，`last_updated` 为时间戳字符串。
- `translationMemoryCommands.save(snapshot)` 须原样传回读取时的 `revision` 和 `content_base`。版本或磁盘内容发生变化时返回冲突错误，成功时返回带新版本与内容基准的快照。磁盘文件与导出 JSON 均使用 `TranslationMemory`，仅管理器 IPC 携带 `content_base`。
- `getBuiltinPhrases()` 返回仅含 `memory` 字段的 `BuiltinPhrases` 对象。加载到管理器的词条属于草稿，保存时使用该草稿的快照基准。
- confirm 使用 ConfirmedTranslation[]，每项带 source/translation/context/language，后端读最新文件再事务修改。
- termLibraryCommands.addTerm/removeTerm 传 source、context、language，可传 expectedRevision。
- generateStyleSummary/shouldUpdateStyleSummary 使用指定语言与上下文，生成完成时检查库版本。

AI 输出不自动学习。保存 PO 与确认入库的结果分别处理；入库失败保留审核状态，不能谎报成功。旧目录翻译、BatchTranslator 和 file chunker 不再是公开运行路径。

## 格式、日志与错误

`FileFormat` 为 PO/JSON/CSV/XLIFF/YAML，编辑器通过 PO、JSON 与 CSV 适配器读写。XLIFF/YAML 元数据返回不支持。`FileMetadata.total_entries` 对 CSV 按数据行计数，对 JSON 按适配器提取的可编辑字符串计数。JSON 检测和元数据均拒绝重复键或非对象根节点。

logCommands.clear 截断日志文件内容并清内存缓冲区，枚举或写入失败返回错误。没有前端日志文件时返回空列表，由 UI 显示空状态。

关联：[架构](Architecture.md)、[数据契约](DataContract.md)、[错误目录](ERRORS.md)、[复查记录](ArchitectureReview.md)。
