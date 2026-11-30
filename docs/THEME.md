# 主题配置指南

「静谧编辑台」以纸面、墨色与留白区分阅读、编辑和操作区域。Ant Design 6 `ConfigProvider` 使用同一套亮暗主题变量。

`src/index.css` 是颜色、字体、圆角、阴影和时长 token 的唯一来源。`src/theme/config.ts` 通过 Vite 的 `?inline` 导入同一份 CSS，解析浅深主题变量，为 Ant Design 色板算法提供实际值；不读取或修改 DOM，也不维护第二份色板。

| 用途                     | 亮色                              | 暗色                              |
| ------------------------ | --------------------------------- | --------------------------------- |
| 壳层与侧栏               | 暖石白 `#F5F4F0`                  | 曜石炭黑 `#111113`                |
| 编辑纸面 / 浮层          | `#FFFFFF` / `#FFFFFF`             | `#18181B` / `#202024`             |
| 细分隔线                 | `rgba(28, 25, 23, 0.08)`          | `rgba(255, 255, 255, 0.08)`       |
| 主文字 / 次文字          | `#1C1917` / `#57534E`             | `#F4F4F5` / `#C2BFC1`             |
| 主按钮底色 / 悬停 / 文字 | `#1C1917` / `#292524` / `#FFFFFF` | `#F4F4F5` / `#E4E4E7` / `#111113` |
| 已翻译 / 待确认          | `#15803D` / `#B45309`             | `#4ADE80` / `#FBBF24`             |

亮色弱暖灰 `#A8A29E` 用于装饰图标和禁用态，辅助正文使用更深的暖灰以保持至少 4.5:1 的对比度。主按钮前景由 `Button.primaryColor` 指定，图标继承同一颜色。

顶栏高 48px，工作区底部展示文件状态。中栏预留 12px 外间距，在窄窗口收为 8px。编辑纸面采用 12px 圆角和漫射阴影，暗色用一层轻微内高光衬出上沿。原文与透明无框的译文输入区由 1px 细线分隔，两区正文采用 16px 字号、1.65 行高，原文字重为 500。原文保留独立滚动，译文占据剩余空间。

条目列表用 8px 圆角区分选中项。亮色采用白底和轻阴影，暗色采用 `#232328` 与细亮边。快捷键帮助仍集中在编辑器底部。设置、记忆库与术语库弹窗采用 14px 圆角、柔和阴影和 4px 遮罩模糊。设置页在页签内滚动，词库保留紧凑工具条和平铺表单。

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
