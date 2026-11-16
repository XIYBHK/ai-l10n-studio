# 语言、库逻辑与交互细节复查

核验日期：2026-10-05。检查当前工作树和最终 release；保留既有设计、价格和图标改动。本轮覆盖用户指出的八项问题，并加入翻译完成后的短语人工入库审核。

后续工作流改版将入库弹窗改为右侧非阻塞面板，并修复刷新、导航及 TM 审核状态；当前行为和验证见 [WorkflowPolish.md](WorkflowPolish.md)。本报告保留该阶段的原始证据。

## 行为与修复

| 问题               | 查证与处理                                                                                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 启动显示 `zh_CN`   | 语言别名未匹配 Select 选项。按规范化目标语言查显示名称，首次导入即显示简体中文；未知语言保留代码。                                                      |
| EXE 旧图标         | 核对最终 EXE 内嵌图标和同路径 Windows Shell 图标，并按文件发送刷新通知。详见下方证据。                                                                  |
| 记忆库和术语语言   | TM 键包含规范化目标语言和完整上下文，中文与日文互不命中。管理器默认筛选当前翻译目标语言，可切换全部语言；界面文案跟随应用语言。筛选不丢弃其他语言记录。 |
| 主题按钮未切换文案 | 改为订阅 i18n，语言切换后浅色、深色、跟随系统同时更新。                                                                                                 |
| 简单短语未自动学习 | 旧版存在短语启发式自动学习，10 月 3 日改为人工确认。此次新增任务完成后的勾选审核，仍需明确确认才能入库。                                                |
| 保存后下拉箭头     | 移除冗余下拉菜单。另存为保留 `Ctrl+Shift+S`、`Shift+点击保存`，保存按钮提示说明。                                                                       |
| 精翻功能           | 普通翻译已发送 PO 上下文与注释。改名为“重新翻译选中”，仅作用于选中的待确认条目，跳过 TM 并额外参考相邻译文；结果仍需审核。                              |
| 移除后的选中工具栏 | 分组迁移同步单选集合和范围锚点，恢复列表焦点；移除后操作按钮与视觉选择一致，Esc 可立即取消。                                                            |

额外修复了两处有实际回归证据的术语问题：带 PO 注释的编码 context 漏掉纯 msgctxt 专属规则；长短短语规则的重叠处理缺少出现位置判断。现在相同原文优先专属上下文，较长短语仅覆盖相同位置的短语，短语在其他位置独立出现仍使用自身规则。提示词要求首选译法，输出验证拒绝违反规则的译文；实际使用成本在验证失败前仍计入。

## 短语审核设计

成功完成且未取消的翻译任务，在本次已应用的新 AI/去重译文中筛选候选。原文限制为最多 35 UTF-8 字节、5 个词，排除复数、换行、占位符、标记、句末标点，以及 whether/how/what/when/where/why 开头。此规则沿用旧版的短语筛选方向，只决定是否方便人工审核，不能证明译文正确。

弹窗显示原文、译文、目标语言和可读上下文，默认全选，超过 20 条分页。取消不入库，仍保留待确认；确认只收录勾选项，同时更新其审核状态。写入失败保留候选和勾选，提交期间不能关闭。文档版本、条目版本或草稿变化会使旧候选失效，避免把更晚修改的内容误入库。其他条目仍可通过原有确认功能收录，PO 保存独立于入库。

![短语人工审核](audits/2026-10-05/detail-audit/native/memory-review.png)

## 真实桌面证据

使用最终 release 的隔离便携副本，在副屏执行 WebDriver；本地 HTTP 服务返回确定译文，实际请求经过 WebView、IPC、Rust 提示词与响应处理。测试不用个人 API 密钥，测试前后个人配置、凭据、库和偏好哈希保持一致。

- 首次导入 `Language: zh_CN` 即显示简体中文，无多余文件下拉按钮。
- 本次两条短语出现审核弹窗，取消后磁盘 TM 仍为空。
- 请求携带 `["menu",["Toolbar action"]]`，匹配“开启库”的中文 menu 专属规则，没有日文规则。
- 再次翻译后只勾选一项，磁盘仅写入 `["Open vault", "[\"menu\",[\"Toolbar action\"]]", "zh-Hans"]`。
- 从已翻译移除后，未翻译列表保留正确单选与工具栏；Esc 取消。
- 应用改为 English 后主题按钮立即为 Light/Dark/System。

请求与状态证据：[local-requests.json](audits/2026-10-05/detail-audit/native/local-requests.json)、[personal-state-integrity.json](audits/2026-10-05/detail-audit/native/personal-state-integrity.json)。截图：[首次导入](audits/2026-10-05/detail-audit/native/imported.png)、[状态迁移](audits/2026-10-05/detail-audit/native/selection-after-remove.png)、[英文设置](audits/2026-10-05/detail-audit/native/appearance-english.png)。

## 图标核验

最终 EXE：`src-tauri/target/release/po-translator-gui.exe`。构建脚本监听 `icons/`，图标变更会重编译原生资源。分别提取 EXE 图标和同路径 Shell 图标，核对均为折页文档与 A/文的新图形。两种渲染 API 的 PNG 哈希不要求相同。

刷新工具只对指定 EXE 发出 `SHCNE_UPDATEITEM` 和该图标索引的 `SHCNE_UPDATEIMAGE`，不删除系统缓存或重启 Explorer。通知参数按 [Microsoft SHChangeNotify](https://learn.microsoft.com/en-us/windows/win32/api/shlobj_core/nf-shlobj_core-shchangenotify) 定义：UPDATEIMAGE 的索引位于 dwItem2。已打开 Explorer 视图的即时绘制未通过 UI 自动化验证。

证据：[EXE 与 Shell 提取记录](audits/2026-10-05/detail-audit/icon/icon-refresh.json)、[EXE 图标](audits/2026-10-05/detail-audit/icon/embedded.png)、[Shell 32px 图标](audits/2026-10-05/detail-audit/icon/shell-after-image.png)、[Shell 16px 图标](audits/2026-10-05/detail-audit/icon/shell-small-after.png)。

## 验证范围

| 检查                                           | 结果                               |
| ---------------------------------------------- | ---------------------------------- |
| `npm run test:run`                             | 32 个文件、141 项通过              |
| `npm run test:scripts`                         | 7 项通过                           |
| Rust 测试（locked + ts-rs）                    | 167 项通过                         |
| Clippy（all-features + lib/bins + D warnings） | 通过                               |
| TypeScript、i18n、Prettier、Cargo fmt          | 通过                               |
| release 构建（no-bundle）                      | 通过，2026-10-05 04:35:29 本地时间 |
| 新增翻译细节原生测试                           | 4 项通过                           |
| 现有生产界面原生测试                           | 6 项通过                           |
| 原生关闭专项                                   | 4 场景通过，均在清理前自行退出     |

关闭证据：[无修改](audits/2026-10-05/detail-audit/close/after-clean.json)、[取消/放弃](audits/2026-10-05/detail-audit/close/after-discard.json)、[保存失败后重试](audits/2026-10-05/detail-audit/close/after-save.json)、[开发工具](audits/2026-10-05/detail-audit/close/after-devtools.json)。生产界面测试原有的文件下拉断言同步为验证其已移除；副屏定位钩子在应用已退出时不再尝试移动窗口，启动时仍严格核验隔离进程。

最终 EXE 为 8,466,432 字节，SHA-256：`5BCD8FE538AA5B8E24D2FFF109C49C3AAC720FBF93F91D94224A7540CBD16D12`。生成类型没有语义或文件变化，本轮未新增 IPC 类型。前端测试覆盖选择保留、分页、失败重试、过期候选、取消与目标语言隔离；Rust 测试覆盖编码 PO 上下文、重叠术语和输出约束。

本地 HTTP 实机验证证明提示词、IPC、审核与磁盘事务的连接，不证明真实供应商模型一定理解上下文或提高译文质量。桌面回归是有界的常用交互覆盖；当前编辑器仍以 PO 为主，不宣称全部格式或全部业务路径已验证。
