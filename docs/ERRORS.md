# 错误排查与最佳实践

**Last Updated**: 2026-12-12
**历史问题归档**: `archive/errors-history.md`（2025-10 架构重构编译错误、2025-12 Phase 10 CI 质量、2026-01 日志系统/Rust 错误统一 等已修复问题详细记录）

本文档记录**当前仍有参考价值的最佳实践**和**未来解决新问题时的记录指南**。具体的历史问题解决过程见归档。

---

## 错误记录规约

每次解决一个有教训的新问题时，在本文件添加新条目，并在时间上保持倒序（最新在上）。条目达到 3 个以上时，考虑把最老的归档到 `archive/errors-history.md`。

### 条目模板

```markdown
## YYYY-MM-DD - 简要标题

### 现象

（用户/开发者能观察到的症状）

### 根因

（查证后的真实原因，避免猜测）

### 修复

（代码层面的变更要点，关键文件 + 行号）

### 规避

（如何避免重现；是否已落地到 lint/CI/types）
```

---

## 近期问题（保留作为 recent reference）

### 2026-12-12 - DMG 构建完成后找不到 Info.plist

Tauri 仅构建 DMG 时会清理临时的 `.app`，此时读取打包目录会失败。先用 `hdiutil verify` 校验镜像，再只读挂载交付文件，在挂载点检查应用的可执行文件、架构与签名。退出步骤时卸载镜像。

### 2026-12-12 - Windows 桌面验收等待导航超时

远端 WebView2 已连接，但等待首个页面的 `load` 事件超时，日志不足以区分目标选择和加载时序。现在从当前页面中按 Tauri 地址查找，再等待工作台可见并校验隔离路径。超时会列出实际页面地址。

### 2026-12-12 - 桌面测试等待不会出现的译文

旧模型桩返回了丢失标签的译文。后端按结构规则拒绝响应，桌面工作流却一直等待这条译文出现。正常响应现在保留标签，QA 告警由手工编辑或文件中已有的待审核译文触发。Rust 负例单独检查非法响应的用量与缓存行为。运行 `npm run verify:all` 会在桌面验收前重新构建，避免旧程序掩盖源码变化。

### 2026-10-05 - 语言别名显示、选中状态迁移与术语上下文漏匹配

PO 的 `zh_CN` 与语言选择器的 `zh-CN` 不同，首屏 Select 找不到对应选项而显示原始代码。显示端按目标语言规范化匹配选项，同时保留未知代码；不依赖重新选择触发修正。主题选项原本通过静态 i18n 调用生成，应用语言变化不会订阅重渲染，现使用 `useTranslation`。

移除已翻译条目后，当前编辑条目切换了分组，但多选集合与范围锚点没有同步。现在把迁移的当前条目设为单选，并把焦点交给列表，避免原移除按钮销毁后 Esc 无处处理。取消选择不会被 currentEntry 再次自动恢复。

术语的纯 msgctxt 作用域原本无法匹配带注释的 `[msgctxt, comments]` 输入。现在只解析已知 PO 上下文结构，按原 msgctxt 匹配规则与风格；最长短语优先也限定在实际覆盖位置，保留短语独立出现的规则。用失败回归、后端测试和 release 实际 HTTP 请求验证，不能只检查提示词里出现了“术语”说明。

### 2026-10-05 - 文件图标与 Shell 渲染核验

EXE 内嵌新图标不等于已打开的 Explorer 视图立即刷新。核验应同时从最终 EXE 和同路径 Shell 提取图标；不同提取 API 的 PNG 哈希可能因尺寸、抗锯齿或透明度处理而不同，不能据此认定仍是旧图标。按文件通知更新后检查实际图形，避免为单个 EXE 清空系统图标缓存或重启 Explorer。专项证据见 [DetailAudit.md](DetailAudit.md)。

### 2026-10-05 - 图标更新未触发原生资源重编译

替换 SVG、PNG 与 ICO 后，工具栏已显示新图标，但实际从 release EXE 提取的 Windows 图标仍是旧版。构建脚本显式声明了配置和源码的变化跟踪，却遗漏 `icons/`；本次 Rust 重新链接时复用了之前的 `resource.lib`。

`build.rs` 增加 `cargo:rerun-if-changed=icons/`，使图标变更重新执行 Tauri 构建脚本及 Windows 资源编译。验证应同时检查 WebView 中的 SVG 与 EXE 的内嵌图标，不能仅凭图标文件已生成或工具栏截图宣告原生图标已更新。

### 2026-10-05 - 空分组、快捷配置估价和模型发现补全

空分组使用了未定义的 `emptyState` 文案键，旧 i18n 检查只找未用键，无法报缺失键。补齐两种语言的空状态和加载文案，检查器现在将缺失的字面键作为失败；动态键仍需交互测试验证。

当时快捷供应商保存 `catalogProviderId=null`，成本计算因此找不到价格，DeepSeek 目录还只有已下线的 `deepseek-chat`。修复加入了未绑定档案的目录推断，更新了 Flash/Pro 的元数据与峰价，并使用实际缓存 usage 估算成本。当前快速入口直接保存内置目录 ID，未知价格请求继续单独计数。发现和匹配规则见 [API.md](API.md#模型配置)。

“发现模型”原本只追加新 ID，忽略已有模型的空字段。改为保留现有值和顺序、补全空字段，并限制补全的输出上限不超过已有上下文。真实 release 测试还发现批量命令将记忆库开关硬编码为开启；现在使用 `config.use_translation_memory`，避免关闭后仍出现记忆命中。

统计区明确区分当前文件的处理记录、Token/费用和历史累计；处理数可重复计数，不能与左侧当前条目状态混淆。没有成功条目但有 usage 的失败响应也保留展示。

### 2026-10-05 - 启动页内联样式是 CSP nonce 的入口

启动页设计调整移除了原有内联 `<style>`，release 设计回归随后检测到 Ant Design 注册样式缺少 nonce。`getStyleCsp()` 读取当前文档的 `style[nonce]`，因此仅保留外链 CSS 不能提供这个入口。

`index.html` 现保留最小的启动重置样式，并说明 Tauri 会给它添加 nonce。恢复入口后，实际 release 中的组件样式 nonce/sheet 检查通过；`devtools.html` 也保留相同的启动机制。调整启动 HTML 时必须运行生产 CSP 回归，不能只看开发服务器的视觉结果。

### 2026-10-04 - 高级设置静态消息与库草稿关闭保护

设计审查在 release 中再次发现高级供应商保存反馈落到视口外：`AIConfigTab` 仍使用静态 `message`，绕过已有 CSP nonce 和主题上下文。统一改用 `App.useApp()`，实际保存虚拟供应商后检查消息矩形及动态样式的 nonce/sheet。

记忆库关闭会直接卸载并丢弃行内编辑；术语库存在同类路径。两个管理器现对关闭按钮、Esc、遮罩与取消统一检查草稿，放弃前确认；记忆库刷新不得覆盖脏快照。编辑字段补充可访问名称。管理器关闭保护不等于主程序退出时保护库草稿。

窄窗口 AI 面板原为覆盖式布局，背景按钮仍可获得键盘焦点。改用 Ant Design Drawer；WebView2 默认 Tab 边界实测仍可离开到 body，抽屉因此复用项目 `FocusTrap`，停用同层默认锁；Modal 保留框架内置焦点管理。库弹窗不能关闭后立即卸载，否则跳过框架焦点恢复；管理器现等待 `afterClose`，关闭的 Drawer 不使用 `forceRender`。可见模态层存在时背景快捷键也需隔离，不能只检查事件目标是否在 dialog 内，外层 portal/body 焦点同样会泄漏 Esc。原生 E2E 在入场动画结束后验证正反 Tab 的归属和命中，并检查关闭库后 Esc 退出助手仍保留 PO 草稿。源码、回归和 release 证据见 [UIRefinement.md](UIRefinement.md)。

### 2026-10-03 - 图谱索引被 Windows 保留名文件阻塞

CBM `0.11.0` 返回 `aborted_previous_preserved`，仓库没有可用索引。根目录历史 `nul` 文件虽然已被 `.gitignore` 忽略，配置控制文件遍历仍先查询其属性；普通路径的 `GetFileAttributesExW` 实测返回错误 87，使清单构建中止。

通过扩展文件路径将未跟踪的 83 字节文件移到仓库内诊断备份，核对内容完整。相同索引参数随后成功，图谱状态 `ready`，2,690 节点、8,160 关系。13 个源码文件另行核对哈希、大小和修改时间全部一致。覆盖检查的部分 `metadata_changed` 提示仍有误报，fast 排除范围也不能视作完整覆盖。详见 [GraphIndexAudit.md](GraphIndexAudit.md)。

### 2026-10-03 - 右上角关闭无响应与销毁权限缺失

原生 `SC_CLOSE` 复现 `Command plugin:window|destroy not allowed by ACL`。Tauri 的 `onCloseRequested` 最终调用 `destroy()`，原主窗口只允许 `close`，失败又发生在框架监听器中。仅模拟 `close()` 的测试漏掉了真实权限失败。

主窗口增加限定窗口的 `allow-destroy`；应用先阻止事件并完成取消/未保存保护，再直接等待销毁，重复请求不会绕过确认，失败可见且可重试。主窗口实际销毁后 Rust 结束整个进程，单独关闭开发工具保留主程序。

默认桌面回归新增四个独立原生关闭场景：无修改、取消/放弃、只读 PO 保存失败后重试、开发工具与主窗口退出。检查进程在 runner 强制清理之前自行结束，保存结果直接读取磁盘。详见 [WindowCloseAudit.md](WindowCloseAudit.md)。

### 2026-10-03 - 生产 CSP 拦截动态样式与主题闪烁

用户反馈设置无响应、调试窗口像无样式 HTML、亮暗切换文字闪烁。真实 release WebView2 证明设置内容已经挂载，但 Ant Design 注入的 style 没有 Tauri nonce，`style.sheet` 为 null；Modal 无定位样式，内容落到视口下方。开发工具同样缺少组件样式。编辑器静态 `message` 又创建独立 React 根，绕过窗口的 CSP/主题上下文。

两个窗口将已有 Tauri nonce 传入 `ConfigProvider`，所有消息使用 `App.useApp()`；命令服务通过窗口绑定的消息实例反馈错误。CSP 保持启用。主题 DOM 更新改为 layout effect，取消全局颜色过渡，切换帧内统一禁止 transition。暗色主题补充 `darkAlgorithm`，避免占位文字沿用黑色亮色 token。

设置和资源弹窗使用可取消的 lazy 加载界面；开发工具打开/初始化失败、通知权限失败、设置与日志读取失败均可见且可重试。日志初始化失败时禁用保存，避免用默认值覆盖未读到的配置。监控通过 generation 丢弃停止/清空后的迟到结果。

新增 release 原生回归检查真正加载的应用 URL、每个动态 style 的 nonce/sheet、Modal 几何、四次主题切换的 80 帧、占位文字对比度和编辑保存。只拿到 webview handle 的 smoke 不能作为界面验收。证据见 [UIRuntimeAudit.md](UIRuntimeAudit.md)。

### 2026-10-03 - 便携测试仍改写普通模式前端偏好

后端数据已隔离，但 `Store.load('app-settings.json')` 使用插件默认 AppData 路径，便携测试仍影响日常主题/语言。新增 `get_app_settings_path` 统一前端与后端应用根目录；便携 store 使用测试副本旁 `.config`，普通模式路径保持原样。开发工具只读加载偏好，并在主窗口广播后更新内存状态。

本轮早期探针确实改变了个人主题/语言；保留恢复前备份并恢复已知中文深色外观。修复后桌面 runner 比较个人偏好文件测试前后 SHA-256，变化即失败；实际原生测试通过。详细隔离与恢复记录见 [UIRuntimeAudit.md](UIRuntimeAudit.md)。

### 2026-10-03 - E2E 清理影响被测程序的原配置

启动脚本原先直接在被测 exe 旁建立便携标记，并递归清除其 `com.potranslator.gui` 配置目录；指定已有 release 路径时可能删除用户数据。

此问题通过独立便携副本隔离。当前夹具复制 exe 到 `src-tauri/target/e2e/run-*`，并在副本旁建立全新便携数据。清理验证目录边界及随机所有权标记，驱动退出后只删除本次副本。回归测试验证原配置字节保留、可执行文件复制以及越界或未持有目录不被删除。

### 2026-10-03 - 配置启动竞态、主题重复监听与缓存零价

UI 原先在偏好初始化完成前挂载，晚到的磁盘状态可能覆盖用户操作；读取模型配置失败又被当成空配置自动打开设置。现等待初始化后挂载，对加载失败显示重试，并保留成功读取空配置时的设置引导。

主题全局副作用收敛到主窗口一个 runtime hook，读取主题的组件不再重复监听和广播；开发工具异步订阅在卸载后完成时立即释放。Channel hook 只维护传输生命周期，UI 状态统一由 session store 持有。

目录价格的缺省值原先与显式 `0` 混合，导致免费缓存写入按普通输入价估算。当时使用 `Option<f64>` 区分缺失与零价，并修复了查询元信息时的字符串泄漏。Rust 内置目录沿用这套价格表示。历史验证见 [ArchitectureReview.md](ArchitectureReview.md)。

### 2026-10-03 - 真实服务空响应漏记 token

授权 DeepSeek 实测时，512 token 上限的一次调用返回空内容。源码复核和本地 HTTP 回归证明：`AITranslator::request` 在内容校验成功后才记录 usage，空响应报错时丢失已报告的 token；命令也在错误返回前漏发最终统计。

现将 usage 记录移到内容校验前，批量与上下文优化失败时先通过 Channel 发送累计 token，再返回错误。不把思考内容当译文，不把失败结果写入记忆。回归先失败（0 输入 token，预期 4），修复后保留 4 输入 + 2 输出 token 和未知价格标记；当次完整 Rust 167 项 lib/bin 测试通过，当前去重后的验证见 [ArchitectureReview.md](ArchitectureReview.md)。

真实 DeepSeek 在 4096 token 上限下通过两次翻译、占位符、复数、术语及确认记忆复用测试；初次错误和后续响应分别留存，不将成功响应 token 当成全部测试账单。详见 [LogicFixes.md](LogicFixes.md)。

### 2026-10-03 - 编辑保存、迟到回写与库并发覆盖

**现象与根因**：编辑草稿只存在组件局部状态，保存读取旧 store，切换文件没有未保存保护；AI 回调只比较文件身份，能够覆盖同文件中的人工修改。输出路径校验错误地要求新文件已经存在。记忆库提前收录未经确认的 AI 结果，管理器整库保存又可能覆盖并发更新；术语缺少语言隔离且未直接注入翻译约束。

**修复**：草稿进入文档 store，保存合并后取快照，条目版本保护迟到结果，离开文档提供保存、放弃、取消；新目标语言创建独立文档并更新 PO 头和复数规则。输出路径校验改为检查已有父目录。明确确认的译文经独立命令入库，库读写共用短时事务锁、revision 比较和原子替换；管理器保留编辑基线。术语以原文、上下文、语言定位，并注入匹配规则。

**关联修复**：供应商配置使用显式 API 协议和基础地址，由请求层拼接操作路径。价格统一为 USD/百万 token，未知价格请求独立计数。偏好写入使用 Tauri 2 运行时判断和串行存储，完成/错误通知接入实际翻译流程。移除目录翻译 IPC；XLIFF/YAML 元数据未支持时返回错误。

**规避与边界**：前端生命周期测试覆盖真实编辑器、保存、文档切换、复数与同文件人工修改；库测试覆盖冲突拒绝、并发更新、语言和上下文；通知和偏好验证使用 mock。旧库格式不迁移，版本冲突不得强制覆盖。原生窗口关闭/通知仍需桌面专项实测；授权后的真实 DeepSeek 验证见 [LogicFixes.md](LogicFixes.md)。

### 2026-10-03 - 供应商和模型配置契约重构

旧配置以数组索引表示活动配置，每条配置绑定一个模型，难以管理同供应商的多个模型及独立默认选择。现改为稳定供应商 ID、模型目录和 `defaultModel`，凭据在 `config.secrets.json` 按 ID 保存；查询和生成类型不包含密钥。

`ConfigDraft.transaction` 在同一写锁内完成更新、校验、持久化和发布，写入失败不改变当前运行配置。读取配置不改写文件；旧未发布配置首次替换前保留备份，不运行兼容迁移。测试覆盖凭据重排、默认模型失效、写入回滚、三种 API 协议和模型发现分页。

配置请求使用专门的保存/测试/发现命令；通用设置更新不得序列化覆盖凭据。未知模型可正常请求，但无价格目录时只记录 token 并标明未计价请求。术语与记忆业务逻辑的原始发现见 [核查报告](archive/2026-10-03/TermMemoryAudit.md)，修复状态见 [LogicFixes.md](LogicFixes.md)。

### 2026-10-02 - PO 保存、翻译结果和发布资源审计修复

**现象与根因**：旧逐行 PO 解析丢失多行字符串、复数和文档元数据，写出缺少转义；替换解析库后，回归测试进一步发现库的 formatter 会裁掉译文末尾空格。旧 Channel 前后端字段不一致，且节流会丢掉逐条结果；仅修字段无法保证完整性。TM 的目标语言别名和上下文键不一致，使命中失效或串用译文。

**修复**：`po_parser.rs` 使用完整文档模型、专用解析库和不裁剪字段的本地 writer，通过同目录临时文件原子替换。单 Channel 传递整批结果与累计统计，最终返回补齐结果；文档 revision 隔离切换文件后的异步回调。TM 使用 `[source, context, canonicalTargetLanguage]` 键，拒绝旧键而不自动覆盖旧文件。取消通过 `tokio::select!` 终止等待中的请求和重试。

**发布与配置**：当时修复了发布资源路径及便携包的配置隔离。当前供应商目录编译在 Rust 可执行文件中，便携包只包含可执行文件和新建的 `.config/PORTABLE` 标记。提示词响应按 UUID 关联，配置版本持久化递增，翻译 HTTP 请求使用配置超时；日志级别立即应用，保留和轮转策略重启生效。i18n 清理扫描叶子键，对动态键保守保留；CI 仅格式检查仍存在的变更文件。

**回归证据**：PO 多行/转义/末尾空格/复数/旧文本/废弃条目往返测试；本地 HTTP 上下文去重与取消测试；前端最终结果补齐、提前取消、文件切换和复数编辑测试；日志交错关联和便携包白名单测试。真实 AI 服务与原生 GUI E2E 不在这些测试覆盖范围内。

---

## 最佳实践（通用，跨项目阶段适用）

### 重构流程

1. **计划阶段**
   - 列出所有需要修改的 API / 接口
   - 全局搜索找出调用点（`grep` / `ast-grep`）
   - 评估影响面与工作量
2. **实现阶段**
   - 自底向上：utils / services → hooks / commands → components
   - 每个阶段完成后跑 `npx tsc --noEmit` / `cargo check`
3. **验证阶段**
   - 前端：`npm run build` + `npm run test:run`
   - 后端：`cargo test --quiet --manifest-path ./src-tauri/Cargo.toml`
   - 手动测试关键功能路径
4. **清理阶段**
   - 删除废弃代码（不保留 legacy wrapper）
   - 同步文档（AGENTS.md、相关 docs）

### 类型安全

**前端**:

- 启用 `strictNullChecks` / `strictFunctionTypes`
- 任何第三方库必须使用官方类型；禁止编写 `*.d.ts` 类型桩（会破坏类型推断）
- `useSWR` 必须提供 fetcher 函数而非魔法 key
- 可选字段用 `?.` / `??`

**后端**:

- 使用 `Result<T, AppError>` 统一错误处理
- 避免 `unwrap()` / `expect()`（Clippy warn）；用 `?` 传播
- 公共 API 变更时同步前端类型；优先用 `ts-rs` 生成
- 并发原语使用 `parking_lot::RwLock`（禁用 `std::sync::RwLock`）

**测试**:

- 使用工厂函数生成测试数据，避免散落定义
- 用 `userEvent.setup()`（禁用 `fireEvent`）

### 异步与事件

- **Tauri listen**：异步订阅使用活动标记；卸载前取得的监听函数在 cleanup 释放，卸载后才返回的监听函数立即释放。
- **useCallback 依赖**：如果依赖一个 hook 返回的对象，**解构出稳定函数**而不是依赖整个对象（避免每次渲染重建）
- **Queue timer**：如果 hook 内管理 setTimeout/setInterval，cleanup 必须清除

### 视觉一致性

- F5/Ctrl+R 导致桌面文件恢复初始状态：WebView 的刷新默认动作会销毁内存草稿。`AppShell` 在模态检查之前阻止刷新键默认动作；不阻止事件传播，使列表的 Ctrl+Shift+R 重翻仍可执行。以 release WebView2 实测为准。
- 快捷键导航出现两条高亮：当前文档索引与列表多选集合分离。只在实际索引变化时同步单选，鼠标多选使用一次性标记；同索引内容更新和 Esc 不恢复旧选择。编辑器快捷键限定工作区焦点，列表导航同步滚动和行焦点，避免操作右侧面板时提交/丢弃后台草稿。
- 译文可拖动变形、计数与未保存提示错位：原生 textarea 仍带浏览器 resize。为实际 textarea 设置 `resize: none`，保留内部滚动和布局控制。

- 首屏出现 `app.title` 等原始翻译键：仅定义初始化函数或在初始化前添加资源不足以让 React 取得字典。`src/i18n/config.ts` 直接同步初始化随包字典，启动入口在 UI 挂载前应用持久化语言；回归检查见 `src/__tests__/i18n.test.ts`。
- 辅助标题占据页面空间：使用 `sr-only` 前必须加载 `src/styles/accessibility.css`，由 `AppShell` 统一引入。
- 设计 token 单一真相源：`src/index.css`（不在 `App.css` 或组件 CSS 模块重复定义同名 token）
- 颜色硬编码禁区：所有色值走 `CSS_COLORS.xxx` 或 `var(--color-xxx)`；禁止 `#ff4d4f` / `rgba(...)` 形式
- `message.*()` 调用的文案必须 i18n，禁止硬编码中文
- i18n 清理必须使用递归叶子键扫描；动态 key 无法静态判断时应保守保留，避免误删活跃命名空间
- icon-only 按钮必须有 `aria-label`

### 配置写入

- 运行时配置使用 `ConfigDraft::global()`（全局单例）
- 读锁/写锁不得跨 `await` 点（编译错：Send bound not satisfied）
- `transaction()` 在同一写锁内完成克隆、修改、校验、持久化和发布；失败时保留原运行配置。`draft/apply/update` 旧入口已移除。

### 术语作用域

- 相同原文在普通 `msgctxt` 和带注释的 PO 上下文中分别保存了不同译法时，不能将两条规则同时交给提示词与输出校验。匹配优先级为精确 PO 上下文、普通 `msgctxt`、全局规则；否则输出会被要求同时等于两个不同译文，导致整批失败。回归覆盖注释与复数上下文、普通上下文回退和不同插入顺序。

---

## 工具推荐

| 工具                                                        | 用途                                                        |
| ----------------------------------------------------------- | ----------------------------------------------------------- |
| `npx tsc --noEmit`                                          | 全项目 TypeScript 类型检查（比 `npm run build` 快，不打包） |
| `cargo clippy --manifest-path src-tauri/Cargo.toml`         | Rust lint                                                   |
| `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` | Rust 格式检查                                               |
| `npm run i18n:check`                                        | 检查缺失的静态翻译键，并报告未使用键候选                    |
| `npm run lint:all`                                          | Prettier + Cargo fmt 双检查                                 |
| Git pre-commit hook                                         | 建议：提交前自动运行上述检查                                |

---

## 参考文档

- 架构总览：`Architecture.md`
- API 契约：`API.md`
- 数据契约：`DataContract.md`
- 主题与色彩：`THEME.md`、`COLOR_SYSTEM.md`
- 密钥存储：`SECURITY_NOTES.md`
- 前端知识库：`../src/AGENTS.md`
- 项目根知识库：`../AGENTS.md`
- 变更历史：`../CHANGELOG.md`
- **历史问题归档**：`archive/errors-history.md`
