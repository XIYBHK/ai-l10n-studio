# 数据契约

核验日期：2026-10-05。Rust 序列化定义和 `src/types/generated/` 是 IPC 契约来源；前端仅 re-export 或扩展运行时字段。

## 生成与命名

```powershell
cd src-tauri
cargo test --locked --features ts-rs --quiet
```

带 `TS` derive 和 export 标注的 Rust 类型在测试时导出到 `src/types/generated/`。路径由编译时的 `CARGO_MANIFEST_DIR` 确定，直接运行测试程序也使用同一目录。不要手写镜像或直接编辑生成文件。前端构建通过 TypeScript 检查消费端。

命名按具体 serde 契约：配置 DTO 通常 camelCase，PO、Channel、文件元数据和库记录保留 snake_case。不要将返回的 `unknown` 强制转换成另一个字段命名的手写接口。

| 来源                        | 生成类型                                                                      | 关键字段                                                           |
| --------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `model_config.rs`           | ModelProviderProfile / Summary / Configuration / Selection / Definition / Api | 稳定 provider ID、多模型、默认选择、协议                           |
| `config_draft.rs`           | AppConfig / ConfigVersionInfo                                                 | 普通设置、版本、修改时间；无密钥                                   |
| `po_parser.rs`              | PODocument / POEntry                                                          | metadata、注释、上下文、复数、flags、obsolete、previous 字段       |
| `formats/mod.rs`            | UnifiedDocument / LocalizationFormatId                                        | `format`、`document`、`formatMetadata`                             |
| `batch_progress_channel.rs` | TranslationInput / Item / Source / BatchProgressEvent / BatchResultWithTaskId | 有序输入索引、task_id、结果和累计统计                              |
| `translation_stats.rs`      | TranslationStats / TokenStats                                                 | 翻译来源、token、已知成本、未知价格次数                            |
| `translation_memory.rs`     | TranslationMemory / MemoryStats / ConfirmedTranslation                        | revision、memory、stats、目标语言与上下文                          |
| `term_library.rs`           | TermLibrary / Metadata / TermEntry / StyleSummary                             | revision、作用域、词条、总结元数据                                 |
| `file_format.rs`            | FileFormat / FileMetadata                                                     | format、total_entries、source_language、target_language、file_path |
| `commands/translator.rs`    | BuiltinPhrases / ContextualRefineRequest                                      | 内置 memory 集合；优化上下文                                       |

`BuiltinPhrases` 只有 `memory`，不伪装成含 revision/stats 的完整 TM。`FileMetadata` 的字段为 `total_entries` 等 snake_case；可选语言和路径字段缺失时省略。术语库的空总结/时间字段序列化为 `null`，不是可省略字段。

## 供应商、默认模型与凭据

公开 `ModelProviderProfile` 包含 `id/displayName/catalogProviderId/api/baseUrl/models/proxy`。内部 Rust `api_key` 不参与序列化。

- `defaultModel` 为 `null` 或 `{ providerId, modelId }`，必须指向存在的供应商及其模型。
- 保存时 `apiKey: null` 保留已存密钥，空字符串清除，其他字符串替换；凭据文件以稳定 ID 为键。
- 查询返回 `ModelProviderSummary.hasApiKey`。测试改变后的端点时必须提供密钥或先保存，避免将旧凭据隐式发送到新地址。
- `defaultModelId` 可在同一保存事务中设置默认模型；省略则保持原默认选择，删除其供应商/模型时清空失效选择。
- Base URL 使用 HTTP(S) 基础地址，禁止凭据、query、fragment 和具体操作端点。带 Key 的非回环地址必须使用 HTTPS。带 Key 的回环 HTTP 请求直连本机，跳过代理。HTTP 自动重定向禁用。
- 三个协议值为 `openai-completions`、`openai-responses`、`anthropic-messages`。

`AppConfig` 保存 modelProviders/defaultModel、useTranslationMemory、batchSize、timeoutSeconds、systemPrompt、日志参数、configVersion/lastModified。已移除无消费者的 translationMemoryPath、autoSave、maxConcurrent、themeMode、language；不再接受这些普通设置 patch。主题和界面语言属于 Tauri store。

| 日志字段         | 默认值 | 生效                     |
| ---------------- | ------ | ------------------------ |
| logLevel         | info   | 保存后即时应用           |
| logRetentionDays | 7      | 启动清理；0 不按年龄清理 |
| logMaxSize       | 128 KB | 重启后用于轮转           |
| logMaxCount      | 8      | 重启后用于轮转           |

读取配置和提交事务时使用同一把跨进程文件锁。写入前检查公开配置和凭据两份文件的摘要，任一文件发生变化都拒绝旧事务。配置事务失败时保留此前的内存状态和版本。单文件使用原子替换，公开配置写入失败恢复原凭据文件。旧版平面配置仅用于备份。首次替换前，备份会剥离凭据字段。后续保存也会清理已有迁移备份中的凭据，并移除旧版凭据文件的迁移副本。

## 文档与翻译输入

`PODocument` 保留 header、metadata、metadata_is_fuzzy 和完整 entries。`POEntry` 保留原文、译文、复数、注释、上下文、flags、occurrences、obsolete 和 previous 字段。前端 `needsReview/translationSource/justUpdated` 属于运行时状态，保存时不作为 PO 元数据输出。

`UnifiedDocument` 复用相同条目结构。JSON 的 `formatMetadata` 保存原始 JSON 文本；对象的叶子字符串与纯字符串数组元素按点号路径使用 `msgctxt` 定位，例如 `nav.items.0`。键内字面量点用 `\.`、反斜杠用 `\\`、空键用 `\e` 表示。非字符串值与混合数组随原结构保留，保存时仅用非空译文替换字符串，键顺序维持原样。参与路径展开的对象内出现重复键时会报错。

CSV 表头匹配忽略首尾空白和大小写，每组按以下顺序选择首个可用列。原文列必须存在，记录列数须与表头一致。

| 字段   | 表头别名                                                               |
| ------ | ---------------------------------------------------------------------- |
| 上下文 | `key`、`id`、`context`、`msgctxt`                                      |
| 原文   | `source`、`src`、`original`、`msgid`、`en`、`原文`                     |
| 译文   | `target`、`translation`、`translated`、`msgstr`、`zh`、`zh-cn`、`译文` |
| 注释   | `comment`、`note`、`notes`、`description`、`备注`、`注释`              |

CSV 的 `formatMetadata` 保存原表头、列索引、BOM 和各行原始单元格。重复键按原始行号区分，导出仅写入译文列。无译文列时在末尾追加 `target`，已有译文可清空。如果已有列是 `zh` 或 `zh-CN`，但导出目标语言与该表头不匹配，保留原列并将新译文写入追加的 `target`。导出使用 CRLF 分隔记录，带引号的单元格保留其原有换行与文本。

CSV 有非空译文且没有目标语言时，打开前须选择已有译文的语言。取消选择保留原工作区。该选择只写入工作区元数据，不改动 CSV 列结构，重新导入时仍须确认。

解析文件得到的 `disk_base` 记录规范路径和原始字节的 SHA-256 摘要。原址保存时，应用实例在写锁内比对磁盘内容并原子替换文件。另存时也检查用户选择新路径后取得的快照；若当时文件不存在，只允许新建，不覆盖随后出现的文件。目标改指其他路径、被删除或内容改变时保留未保存状态，可另存到新路径。保存成功后使用新基线。磁盘保存与 TM 入库是独立事务。

编辑草稿按条目与复数槽存储。写入高位槽时用空字符串补足中间槽。保存手工单数草稿时尝试确认入库，复数草稿只写盘并保留待审核标记。所有复数形式均有非空白译文且经明确确认后才能入库。任务回写须匹配文档和条目版本。翻译的 `TranslationInput` 是 `{ text, context }`，输入数组位置对应结果 `index`。模型批量响应按批内 ID 匹配并还原输入顺序。

编辑器 QA 与 Rust 结构校验共用 [边界样例](../src/__tests__/fixtures/translationStructure.json)。校验覆盖占位符、转义百分号、标签原文及顺序、配对和按键名，也支持 Unreal 富文本的 `</>` 闭合形式。AI 非法或明确未完成的响应保留用量统计，不作为新译文回写或缓存。手工编辑有结构问题时仍可写盘，不能入库。

单数的 context 是原 msgctxt；带注释时编码为 `[msgctxt, comments]`。复数编码为 `[msgctxt, comments, singular, plural, formIndex, pluralForms]`。这些字段作为翻译参考数据发送，不作为指令。`ContextualRefineRequest` 中的 msgctxt 保留原字段，不能用上述编码串替代；相邻译文也是未审核参考。

目标语言属于工作区文档。切换目标语言创建独立文档并清空旧译文。PO 更新头部和复数规则，JSON 与 CSV 沿用各自的原始结构。有效复数元数据是翻译 PO 复数条目的前提。

## Channel 与统计

每个 progress event 含 task_id、processed、total、items、stats；返回值含 task_id、items、cancelled、stats。stats 是同一任务的累计快照，不能逐事件重复累加；flow 只计入差值。传输 hook 按 index 去重回写，并用最终返回值补偿漏到的 Channel 结果。

取消可在首个 task_id 到达前请求；获知 ID 后发送取消。离开文档等待任务完成，取消已产生结果和 usage 仍需统计。

`TokenStats` 包含 input_tokens/output_tokens/total_tokens/cost/unpriced_requests。空响应失败仍保留响应报告的 usage，并在返回错误前发送累计统计。费用是本地目录估算，单位 USD/百万 token；无目录价格的请求增加 unpriced_requests，不把零展示值当成免费调用。

模型目录缓存价格：缺失表示按常规输入价估算，显式 0 表示该成本项为零，两者不能混淆。

成本计算读取 DeepSeek/OpenAI 的缓存命中 token。Anthropic 的输入总量包含普通输入、缓存读取和缓存创建，分别按目录单价计算。DeepSeek 目录采用 2026-10-05 核验的官方峰价，未计算峰谷时段折扣；估算不能作为供应商账单。

侧栏“当前文件 · 处理记录”从打开文件起累计，切换文件或目标语言后重置；同一条目重复处理会再次计数，与左侧条目状态独立。AI 翻译、记忆复用和重复复用显示数量，人工确认后的入库另计。失败响应产生的 usage 仍显示。“历史累计”持久保存，默认折叠；“重置全部统计”同时清空这两类统计，不清空译文或记忆库。

## 翻译记忆和术语库

TM 的 memory 键为 JSON tuple `[source, context, canonicalTargetLanguage]`。中文简体与繁体保持不同作用域；语言别名规范化，原文中的分隔符不会造成键碰撞。

批量翻译先查精确记忆键。没有精确记录且可识别 UE 的 `Key:` 与 `SourceLocation: 路径(行号)` 提取注释时，允许仅行号变化；原文、目标语言、上下文、Key、其它注释、路径与位置顺序都必须相同。同一规范化键只有一个不同的译文值，且符合结构与当前术语规则时，才作为待确认的记忆译文应用，不覆盖已有译文或更新后的草稿，不自动学习。索引仅在任务首次需要时构建，每个任务只扫描一次库，不改变持久化记忆键。

- 所有翻译结果（包括 TM 命中）先进入待确认；人工明确确认后通过 confirm_translations 收录并标记已翻译。AI 结果不自动入库。
- 成功完成且未取消的任务会收集本次已应用的单数 AI/去重译文：原文最多 35 UTF-8 字节、5 个词，无换行、占位符、标记、句末标点和指定疑问词开头。这只是审核候选标准，不表示译文可靠。右侧工作区默认勾选新候选；可以继续编辑、取消或仅确认子集，未提交候选保留。确认复用现有事务，使用相同的语言和 context 键。
- 候选只存在于当前 flow，绑定 documentRevision/entryVersion，不新增 IPC 或持久化类型。提交前检查版本、待审核状态及未提交草稿；过期候选不入库。失败可重试，取消不改变译文审核状态。PO 磁盘保存仍为独立操作。
- TM 整库编辑带 revision，过期版本拒绝保存；确认入库读取磁盘最新版本后事务修改。
- 术语定位使用 source/context/language；修改/删除可携带 expectedRevision，防止编辑基线失效。
- 精确短语规则进入提示词；风格总结使用同语言/上下文样例，写回时检查生成前版本。
- msgctxt 专属术语能匹配带注释/复数的 PO 编码 context，完整编码串作用域仍保留精确匹配。相同 source 优先上下文专属规则；长短术语重叠时仅屏蔽被长规则覆盖的短语出现位置。占位符与标签内部不作为术语命中，含占位符的整句规则仍可匹配。AI 输出须满足首选译法，匹配术语时跳过可能过期的 TM 结果。
- TM 与术语库各自使用跨进程写锁，在锁内读取最新版本、校验并原子替换文件。旧库格式不迁移，重建必须有数据处理授权。
- 导出/导入使用真实库结构；后台刷新不丢弃管理器未保存草稿。
- 管理器默认筛选当前目标语言，应用语言仅控制界面文案；隐藏的其他语言记录仍保留在完整编辑快照中，取消筛选可查看全部。

## 存储与日志

普通运行数据目录来自 `utils/paths.rs`；Windows 为用户 Roaming 下 `com.potranslator.gui`。便携标记位于 exe 旁 `.config/PORTABLE`，首次运行数据写入 `.config/com.potranslator.gui`。

便携 ZIP 只带程序、`LICENSE` 与标记，不带已有用户配置、密钥、TM 或术语库。Tauri store 保存偏好和累计统计并串行写入。

提示词日志包含发送给 AI 的原文/上下文及响应，用于调试；它不是价格账单或翻译记忆。IPC 参数日志递归脱敏敏感字段。日志清理保留文件、截断内容，I/O 失败返回错误。

相关说明：[API](API.md)、[架构](Architecture.md)、[安全](SECURITY_NOTES.md)、[本轮复查](ArchitectureReview.md)。
