# Ant Design 桌面设计优化

日期：2026-10-05。按用户确认继续使用 Ant Design，完善现有桌面界面、图标、动效与应用 Logo。采用已安装的 UI/UX Pro Max 与 frontend-design 技能，结合实际 PO 编辑流程调整；没有增加 UI 或动效依赖。

## 设计与实现

- 中性背景搭配少量青绿操作强调色。亮暗主题共享字体、控件高度、圆角、阴影与时长 token，唯一来源为 `src/index.css`。青绿是本轮设计选择，不是用户预先指定的品牌颜色。
- 主工作台统一工具栏、文件信息、紧凑条目列表、原文/译文面板和翻译助手。保存文件增加直接入口；复数形式使用 Ant Design Select；原文上下文、翻译来源和未保存状态保留清晰的文字说明。
- 设置页使用统一导航、页标题和说明。外观、通知、系统提示词、日志与供应商设置采用一致的表单层级；记忆库、术语库与实际开发工具页面同步控件和容器样式。
- 实测截图中发现术语库重复显示两次空状态，现合并为表格中的单一说明；日志区固定随窗口填充，避免手动缩放后挤压统计信息。
- 正文与编辑区使用 Windows 本地 Segoe UI 字体和中文回退；日志与系统提示词使用等宽字体。没有请求网络字体。
- 图标使用已安装的 [Ant Design Icons](https://github.com/ant-design/ant-design-icons)，遵循其 [MIT 许可证](https://github.com/ant-design/ant-design-icons/blob/master/LICENSE)。优先使用一致的线性图标，减少装饰性图形。
- 动效参考 [Ant Design Motion](https://ant.design/docs/spec/motion/)，仅用于按钮按压、资源入口悬停和欢迎页短暂进入反馈。尊重 `prefers-reduced-motion`；主题切换继续在绘制边界禁用过渡。
- 初版 Logo 以两侧对话括号与连接线表达语言转换。用户随后认为过于抽象，现改为通用文档与“A／文”双语标记，见 [AppIconDesign.md](AppIconDesign.md)。源文件仍为 `assets/icon/studio.svg`，通过 Tauri 图标命令生成平台资源。工具栏、启动页、favicon 与原生应用图标使用同一标记；下方截图与构建哈希保留初版验收时的记录。

## 验收与证据

使用新构建的 release 程序进行实际 WebView2 桌面验证，测试副本拥有独立配置和 PO 文件。主窗口与开发工具放在副屏 `(3840, 50)`，终端子进程隐藏；需要原生键盘和关闭操作的测试使用副屏可见窗口。

测试范围包含亮暗主题、中文和英文、1400×850 与 1000×700 窗口、260px 条目列表、设置入口和各标签、助手与资源库焦点、编辑草稿保存、开发工具和原生窗口关闭。截图与测量记录保存在 `docs/audits/2026-10-05/ant-design`。

本轮通过 103 个前端测试、6 个脚本测试和 13 个实际桌面场景（3 个设计、6 个常规界面、4 个原生退出）。最后的库空状态与列表样式清理另外通过已有组件回归；类型、国际化和格式检查通过。直接保存按钮与 Ctrl+S 分别核对实际 PO 磁盘内容，原生关闭检查在 runner 清理前确认进程自行退出。

最终被测程序 SHA-256 为 `35DAD73E4FD8E86A72AF70CBE76B5AEA366A020BAFCB2B812872B63F9858A9D4`，大小 8,507,392 字节。命令和范围见 [validation.json](audits/2026-10-05/ant-design/validation.json)，桌面套件时间和退出码见 [desktop-suites.json](audits/2026-10-05/ant-design/desktop-suites.json)，交互测量见 [results.json](audits/2026-10-05/ant-design/results.json)。个人偏好文件测试前后的 SHA-256 一致，应用、驱动与测试副本均已清理；复用的驱动缓存保留。

| 界面       | 浅色                                                            | 深色                                                           |
| ---------- | --------------------------------------------------------------- | -------------------------------------------------------------- |
| 欢迎页     | [截图](audits/2026-10-05/ant-design/welcome-light.png)          | [截图](audits/2026-10-05/ant-design/welcome-dark.png)          |
| 中文工作台 | [截图](audits/2026-10-05/ant-design/editor-light.png)           | [截图](audits/2026-10-05/ant-design/editor-dark.png)           |
| 英文窄窗口 | [截图](audits/2026-10-05/ant-design/editor-narrow-en-light.png) | [截图](audits/2026-10-05/ant-design/editor-narrow-en-dark.png) |

其他截图：[设置页](audits/2026-10-05/ant-design/settings-dark.png)、[英文窄窗口设置](audits/2026-10-05/ant-design/settings-narrow-en-light.png)、[助手抽屉](audits/2026-10-05/ant-design/assistant-narrow-en-light.png)、[术语库](audits/2026-10-05/ant-design/runtime/after-open-term-manager.png)、[开发工具](audits/2026-10-05/ant-design/runtime/after-devtools.png)。

启动页调整曾使组件样式的 CSP nonce 入口丢失，生产回归在首次测试时检出；恢复最小内联样式入口后检查通过。初次失败证据保存在 `initial-csp-regression` 子目录，具体机制见 [ERRORS.md](ERRORS.md)。

没有发送真实 AI 请求。桌面验证是上述场景的有界覆盖，不能替代所有业务路径、辅助技术或 AI 服务验证。资源库弹窗的未保存关闭保护不等于主程序退出时保护库草稿；后者仍未实现。
