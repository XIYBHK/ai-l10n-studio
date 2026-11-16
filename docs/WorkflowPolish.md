# 工作流与交互修复

核验日期：2026-10-05。保留既有 Ant Design、模型价格和图标改动，处理本轮七项反馈。

## 当前行为

| 反馈                     | 处理                                                                                                                                                |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 短语入库弹窗打断编辑     | 改为右侧 AI 工作区的入库列表，每页 5 条，可全选、选子集确认或暂不入库。后续任务合并有效候选，未提交项保留；编辑草稿、确认或文档切换使过期候选移除。 |
| 译文框可拉伸导致布局错位 | 同时覆盖 Ant Design 的原生 textarea 和容器形式，禁用手动 resize，保留内部滚动。计数、未保存提示和状态栏继续由工作台布局定位。                       |
| 拖动按钮文字产生文本选择 | 按钮、Segmented、标签页和复选标签禁用文本选择；原文、译文输入和候选文本仍可复制。                                                                   |
| F5 重置文档              | 阻止 F5、Ctrl/Cmd+R 和刷新变体的默认动作。保留事件传播，列表 Ctrl+Shift+R 仍执行重翻。                                                              |
| 界面缺少动效             | 加入 200ms 的候选面板入场、150ms 的按钮反馈和 1px 按压位移；沿用 Ant Design 的弹层动效。系统减少动画时缩短时长并取消位移反馈。                      |
| 当前项、选择和焦点不同步 | 导航改变索引时同步单选、范围锚点、分组和滚动。列表导航让行焦点跟随；从译文框导航保留输入焦点。同索引内容更新保留多选，Esc 清空后不会恢复旧选择。    |
| TM 命中直接进入已翻译    | AI、去重和 TM 复用结果全部先进入待确认。TM 来源标签及复用统计保留，人工确认才进入已翻译。                                                           |

窄窗口的助手入口显示待入库数量，不自动展开。用户主动展开时采用无蒙层、非模态侧栏，不捕获后台编辑器焦点。设置和库管理器仍使用真正的模态对话框。编辑器的确认、取消和导航快捷键限定其作用范围，侧栏操作不会提交或丢弃后台草稿。

底部状态栏也区分未翻译、待确认和已翻译。AI/TM 结果或正在编辑的译文不会因文本非空就显示为已翻译。

工具栏“确认译文”和 Ctrl+Enter 采用相同条件：非空的待确认译文或修改过的草稿均可确认；焦点在右侧或设置中时不会确认后台编辑器。

入库操作复用现有 `confirm_translations` 事务；目标语言和上下文仍参与 TM 键。TM 复用的译文已存在于库中，因此不重复加入短语候选，但仍须人工审核。短语条件只是候选筛选，不能替代核对译文。候选不跨软件重启持久化，PO 保存仍是独立操作。

## 动效取舍

调研了 [Ant Design Motion 原则](https://ant.design/docs/spec/motion/)、[Ant Motion](https://github.com/ant-design/ant-motion)、[Motion React](https://motion.dev/docs/react-animation) 和 [AutoAnimate](https://auto-animate.formkit.com/)。本轮的入场与按压反馈可用现有 Ant Design 和 CSS 完成，无需新增运行时依赖。没有给虚拟列表的位置变换或主题文字颜色加入过渡，避免导航干扰和文字闪烁。

动画值在 `src/index.css` 统一定义；组件通过变量引用全局关键帧，防止 CSS Modules 改写名称造成动画无效。Ant Design textarea 的实际 `resize` 必须在 release 中检查，不能只检查组件 CSS 源码。

## 验证范围

前端测试覆盖候选队列、提交子集、失败保留、编辑过期、跨分组导航、焦点隔离、多选、取消选择和刷新键保护。原生测试使用隔离的 release 副本及本地 HTTP 服务，通过真实 PO 解析、IPC、翻译请求、TM 文件和 WebView2 键盘事件验证工作流；不把本地夹具当作外部供应商质量或计费验证。

副屏测试窗口位于 `x=3840, y=50`。运行器校验个人配置、凭据、记忆库、术语和偏好文件哈希，结束后确认测试进程退出并清理自建夹具。

减少动画测试通过测试 WebView 的 DevTools 地址设置 [Emulation.setEmulatedMedia](https://chromedevtools.github.io/devtools-protocol/tot/Emulation/#method-setEmulatedMedia)，读取实际计算样式后恢复；不修改 Windows 系统偏好。

## 最终结果

| 检查         | 结果                                                  |
| ------------ | ----------------------------------------------------- |
| 前端回归     | 32 个文件、156 项通过                                 |
| 脚本回归     | 7 项通过                                              |
| TypeScript   | release 构建中的 `tsc` 通过                           |
| i18n         | 无缺失字面量键；保留动态键候选提示                    |
| release 构建 | `npm run tauri:build -- --no-bundle` 通过             |
| 实机工作流   | 8 项通过，含刷新保护、审核入库、TM 待确认与确认快捷键 |
| 实机界面     | 6 项通过，含生产 CSP、设置、主题逐帧、保存和开发工具  |
| 原生关闭     | 4 场景通过，清理前均已自行退出                        |
| 实机设计     | 3 项通过，含双主题、窄窗口与非模态助手                |

以上 21 项桌面回归使用同一个最终 release。实际 textarea 样式为 `resize: none`、`overflow-y: auto`；减少动画时，面板动画和按钮过渡从正常值缩短到 `0.00001s`。个人配置、凭据、记忆库、术语和偏好文件的前后哈希全部相同。

构建时间：2026-10-05 06:02:50（本地时间）。文件大小：8,462,336 字节。SHA-256：`594D5BD7FDECB1B9B7CA2FEC231B5ABE39828726448D9CB459E794EFF3DA12A3`。该 EXE 可直接从 `src-tauri/target/release/po-translator-gui.exe` 运行。

证据：[验证日志](audits/2026-10-05/workflow-polish/validation/)、[入库列表](audits/2026-10-05/workflow-polish/native/nonblocking-memory-review.png)、[键盘导航](audits/2026-10-05/workflow-polish/native/keyboard-navigation.png)、[窄窗口入口](audits/2026-10-05/workflow-polish/native/compact-review-indicator.png)、[实际 resize 样式](audits/2026-10-05/workflow-polish/native/refresh-layout.json)、[减少动画样式](audits/2026-10-05/workflow-polish/native/reduced-motion.json)。

本轮交互实现未新增 Rust 接口；此前报告的 Rust 测试结果不计作本轮重跑。图谱对当前未提交文件的覆盖报告存在变更或未跟踪标记，本轮相关结论均通过当前源码核验。
