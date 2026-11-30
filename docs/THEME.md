# 主题配置指南

主工作区以液态玻璃衬托内容画布。Ant Design 6 `ConfigProvider` 与 CSS 使用同一套亮暗主题变量。

`src/index.css` 是颜色、字体、圆角、阴影和时长 token 的唯一来源。`src/theme/config.ts` 通过 Vite 的 `?inline` 导入同一份 CSS，解析浅深主题变量，为 Ant Design 色板算法提供实际值；不读取或修改 DOM，也不维护第二份色板。

| 用途                    | 亮色                        | 暗色                        |
| ----------------------- | --------------------------- | --------------------------- |
| 窗口底色                | `#F2F2F7`                   | `#141416`                   |
| 编辑画布 / 浮层         | `#FFFFFF` / `#FFFFFF`       | `#18181B` / `#202024`       |
| 玻璃底色                | `rgba(255, 255, 255, 0.72)` | `rgba(34, 34, 38, 0.72)`    |
| 玻璃细边                | `rgba(0, 0, 0, 0.08)`       | `rgba(255, 255, 255, 0.10)` |
| 系统蓝 / 顶栏主操作悬停 | `#007AFF` / `#0066D6`       | `#0A84FF` / `#0066D6`       |
| 已翻译 / 待确认         | `#15803D` / `#B45309`       | `#4ADE80` / `#FBBF24`       |

玻璃面使用 `blur(20px) saturate(180%)` 和 1px 顶部内高光。顶栏按品牌与语言、文件进度、操作三组布置。进度环在翻译期间显示任务进度，平时显示已确认译文占比。操作键高 30px，批量翻译采用系统蓝，导入和保存采用浅色渐变与细描边。主按钮图标跟随文字颜色，批量翻译在较深的悬停底色上使用浅色文字。

工作区外缘和栏间预留 10px。左栏采用 14px 圆角玻璃面，状态分段器使用内阴影凹槽与带轻投影的滑块，滑块过渡曲线为 `cubic-bezier(0.22, 1, 0.36, 1)`。编辑画布采用实底和 12px 圆角。原文为 17px，译文为 16px，上下文和注释为 12px，行高均为 1.65。译文输入区无边框，聚焦时原译文分隔线显示系统蓝微光。条目操作键为 30px，状态栏与正文对齐。原文保留独立滚动，列表快捷键帮助仍集中在编辑器底部。

翻译助手默认收起，从底部文件状态栏一键切换。开始翻译时会自动展开。宽屏展开后占用右侧 300px，窄屏继续使用可在后台编辑的非模态抽屉。

设置、记忆库与术语库使用同一套 Sheet 样式。遮罩模糊为 10px，容器采用 14px 圆角玻璃边、顶部内高光和柔和阴影，沿用 20px 模糊和 180% 饱和度。设置导航使用凹槽底与浮起选中态，模型标签使用淡蓝胶囊。词库筛选条采用中性凹槽底，表头带极淡蓝调。主要按钮使用系统蓝渐变，次级按键使用玻璃渐变。

## 修改入口

- 配色及设计 token：编辑 `src/index.css`。两种 Ant Design 主题从这些值生成；不要在 `config.ts` 复制色板。
- Ant Design 组件映射：编辑 `src/theme/config.ts` 的组件级配置。
- 自定义组件颜色：使用 `CSS_COLORS`（`src/hooks/useCssColors.ts`）或 `var(--color-*)`。
- 全局 token：只在 `src/index.css` 修改；不要在 `App.css` 或组件 CSS 中重复定义同名 token。

## 切换行为

`useTheme` 从 Zustand 读取 `light`、`dark` 或 `system`，计算 `appliedTheme` 并返回主题配置和 actions。它没有全局副作用，菜单和设置控件可同时使用。

主窗口只在 `AppShell` 调用一次 `useThemeRuntime`：监听 `prefers-color-scheme` 并发送 `theme:changed`。每个窗口通过 `useThemeDocument` 在 layout effect 中同步 `<html>`、`<body>` 的 `data-theme` 和根元素 class，在浏览器绘制前保持 React token 与 CSS token 一致。独立开发工具窗口只读加载持久化偏好，接收主题和语言事件，不向磁盘回写；异步注册在卸载后完成时立即注销。

CSS 通过 `:root` 与 `[data-theme='dark']` 提供两套 `--color-*` 值。主题切换的两个绘制帧内统一禁用 CSS transition，避免文字/背景经过不同的中间颜色；普通按钮 hover 动画仍保留。减少动画偏好也在 `src/index.css` 中定义。

`darkTheme` 使用 Ant Design 的 `darkAlgorithm`，再映射项目 token；亮暗主题都明确设置占位文字颜色及主按钮前景色。主窗口和开发工具的 `ConfigProvider` 都传入 `getStyleCsp()` 返回的 Tauri nonce 和当前语言的 Ant Design locale，使动态组件样式通过生产 CSP，表单反馈与界面语言一致。消息提示必须使用 `App.useApp()`，不能使用会创建独立 React 根的静态 `message` API。原生验证和截图见 [UIRuntimeAudit.md](UIRuntimeAudit.md) 与 [UIRefinement.md](UIRefinement.md)。

## 约束

`getStyleCsp()` 从文档的 `style[nonce]` 读取 Tauri 注入的 nonce。主窗口与开发工具的启动 HTML 必须保留最小内联 `<style>` 入口；移除后，仅外链 CSS 无法为组件动态样式提供 nonce。修改启动 HTML 后需运行 release CSP 回归。

- 不在组件中硬编码色值或重复定义 `--color-*`、`--radius-*`、`--shadow-*`、`--duration-*`。
- Ant Design 组件使用组件库 token；自定义布局使用 CSS token。
- 新增颜色时检查浅色、暗色、对比度和键盘焦点。

相关文件：[颜色系统](COLOR_SYSTEM.md)、[`src/theme/config.ts`](../src/theme/config.ts)、[`src/hooks/useTheme.ts`](../src/hooks/useTheme.ts)、[`src/index.css`](../src/index.css)。
