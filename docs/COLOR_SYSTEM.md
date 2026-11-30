# 颜色系统

全局设计 token 的唯一来源是 [`src/index.css`](../src/index.css)。`App.css`、CSS module 和组件样式不得重复定义同名 `--color-*`、`--radius-*`、`--shadow-*` 或 `--duration-*`。

自定义组件使用 `CSS_COLORS`（[`src/hooks/useCssColors.ts`](../src/hooks/useCssColors.ts)）或 CSS 变量：

```tsx
<div style={{ backgroundColor: CSS_COLORS.bgPrimary }} />
```

```css
.card {
  color: var(--color-textPrimary);
  border-color: var(--color-borderPrimary);
}
```

Ant Design 组件使用 `src/theme/config.ts` 从同一份 CSS 解析生成的主题 token。不要在 JSX 或主题配置中重复写应用色板字面量，也不要用全局 CSS 覆盖组件库 token 来修正单个组件。

`src/index.css` 为 `:root` 和 `[data-theme='dark']` 提供浅色、暗色变量，包含状态、交互和翻译来源 token；具体值以源码为准。

新增或修改样式后，检查两套主题、键盘焦点、文字对比度和减少动画偏好。主题切换行为见 [`docs/THEME.md`](THEME.md)。

系统蓝强调色在亮色主题为 `#007AFF`，暗色主题为 `#0A84FF`。编辑器以这一强调色和 `--shadow-focus` 标示译文焦点。实心主按钮使用纯白 `#FFFFFF` 文字与图标，默认渐变从亮色下的 `#006CDA` 或暗色下的 `#006DDD` 过渡到 `#0066D6`。悬停底色为 `#0066D6`，按下底色为 `#0059BD`，三种状态的文字对比度均至少为 4.5:1。

工作区玻璃使用 `--glass-bg`、`--glass-border`、`--glass-filter` 与 `--shadow-glass`。设置、记忆库和术语库共用这些变量，表面混入 55% 的 `--color-bgElevated` 以提高内容可读性。次级按键复用 `--bezel-bg` 和 `--shadow-bezel`。设置导航复用分段器的凹槽和浮起滑块，模型胶囊使用 `--color-selectedBg`。

未翻译状态使用中性灰，待确认使用琥珀色，已翻译使用绿色，各状态保留文字。翻译来源文字与各自底色在两套主题中均需达到 4.5:1，自动检查位于 `src/__tests__/theme/config.test.ts`。
