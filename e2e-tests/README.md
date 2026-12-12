# Desktop E2E

## 三格式工作流验收（WebView2 CDP）

在 Windows 上使用 WebView2 Runtime 和 PowerShell 7。运行 `npm ci --prefix e2e-tests/cdp` 安装锁定的 Playwright 客户端，或通过 `TAURI_DESKTOP_PLAYWRIGHT_MODULE` 指定现有模块目录。已有与当前源码匹配的 release exe 时运行 `npm run test:e2e:desktop`，否则先运行 `npm run test:e2e:build`。这个套件无需 EdgeDriver 或下载 Chromium。[Playwright WebView2 指南](https://playwright.dev/docs/webview2)

套件在系统临时目录中启动便携副本，配置和 WebView2 用户目录都在副本内。测试模型请求只发送到 `127.0.0.1` 上的 Stub。文件选择器由测试提供临时路径，应用通过真实 IPC 和 Rust 导入、翻译、保存，套件随后读取磁盘文件核对内容。结束时回收副本、WebView2 进程、Stub 与临时文件。

覆盖 外部修改冲突、复数补齐与审核、CSV 译文语言确认、PO 的 QA 告警、术语纠偏、AI 建议、Spotlight 和回写，JSON 的部分翻译和键顺序，以及 CSV 的 BOM、扩展列和多行单元格。桌面回归还验证生产 CSP、设置、词库、主题同步、快捷键写盘、开发工具与原生关闭，包括取消、放弃和保存失败重试。

GitHub 托管 Windows runner 若以管理员身份启动，WebView2 会忽略进程环境的浏览器参数。测试启动器只在该 runner 上为测试程序临时注册回环调试端口和隔离配置目录，退出时移除对应策略值。本地运行使用进程环境。

## 发版总验收与视觉基线

在 Windows 上准备构建工具链和 Playwright 后，运行：

```powershell
npm run verify:all
```

命令顺序执行 TypeScript、Prettier、Vitest、Rust 测试/格式/Clippy、重新构建 release exe、真机工作流和真机视觉门禁，全程使用本机服务。真机视觉门禁也可单独运行 `npm run test:e2e:visual`。它固定每帧为 1440×900 CSS 像素，验证页面溢出、浮层裁切、建议卡双栏对齐与控件可见性，再比对四张 PNG。暗色格式图上半部为 JSON、下半部为 CSV。差异像素定义为任一通道偏差超过 12，比例超过 0.1% 或尺寸不匹配即失败。

Windows CI 以 `E2E_VISUAL_GEOMETRY_ONLY=1` 运行相同的四个场景及几何断言并上传截图。该开关只跳过像素比对，不能与基线重录或 `verify:all` 一起使用。

原生窗口或屏幕工作区不足时，套件通过 CDP 固定 1440×900 逻辑视口。可随几何模式设置 `E2E_DESKTOP_NARROW_WINDOW=1`，用 1024×768 原生窗口复测回退。页面断言失败时，日志会记录视口和元素边界，`e2e-tests/.artifacts/visual/` 下的 `failure-*.png` 会随正常截图一同上传。

受控基线位于 `e2e-tests/baselines/`，最新截图位于 `e2e-tests/.artifacts/visual/`，标红差异图位于 `e2e-tests/.artifacts/diff/`。使用与基线相同的 WebView2 环境和 Windows 字体。确认差异属于预期改动后才能重录：

```powershell
$env:UPDATE_VISUAL_BASELINES = '1'
try { npm run test:e2e:visual } finally { Remove-Item Env:UPDATE_VISUAL_BASELINES }
npm run test:e2e:visual
```

### Codex 视觉终审

每次发版或 UI 改动后，先跑视觉门禁，再直接读取最新的四张截图，核对文字截断或重叠、浮层遮挡及亮暗主题的文字对比度：

- `01-qa-terms-light.png` 的列表徽章、QA 告警、原文术语与纠偏浮卡可辨识，浮卡操作完整。
- `02-ai-assist-light.png` 的当前与建议译文双栏标题、正文齐顶，操作按钮可读。
- `03-spotlight-dark.png` 的搜索框、结果、高亮和面板四周完整。
- `04-multiformat-dark.png` 的两段工作区、格式标识及原文和译文区域清晰。

Codex 或 Playwright MCP 排查失败时，只可修复脆弱定位器和显式等待。严禁删除或放宽业务、磁盘回写及几何断言。对照当前图、基线和差异图定位问题，重录基线时在提交说明写明具体视觉变化及原因。

## 本地补充验收（WebDriverIO）

本目录使用 WebDriverIO、`tauri-driver` 和真实 WebView2 测试 release exe，覆盖生产 CSP 下的组件样式和常用界面操作。Vitest 继续覆盖状态流及失败分支。

```powershell
npm ci --prefix e2e-tests
npm run test:e2e
```

根命令先构建 `src-tauri/target/release/po-translator-gui.exe`。启动脚本把 exe 复制到 `src-tauri/target/e2e/run-*`，在副本旁创建全新的 `.config/PORTABLE` 和单条 PO 样本。前端偏好通过 `get_app_settings_path` 使用副本的应用目录。退出时只删除带本次所有权标记的测试目录；测试前后比较普通模式偏好文件 SHA-256，变化即失败。

根命令随后执行六组界面回归和四个独立原生关闭场景。已有最新 release 时可单独运行关闭套件：

```powershell
npm run test:e2e:close
```

`window-close.e2e.cjs` 通过 Win32 `SC_CLOSE` 检查无修改退出、重复关闭与取消/放弃、只读 PO 保存失败后重试，以及开发工具单独关闭和随主窗口退出。helper 只控制带所有权标记、完整 exe 路径和 PID 匹配的隔离副本；每个场景在 runner 强制清理前验证进程自行结束。它不替代人工鼠标命中测试，也不调用真实供应商。证据见 [WindowCloseAudit.md](../docs/WindowCloseAudit.md)。

`desktop-close.cjs` 还会对照 WebView2 的按钮位置检查 Win32 `HTMAXBUTTON` 区域，验证最大化与还原，并点击一体化标题栏的关闭按钮检查未保存保护。`desktop-shell.cjs` 在设置弹窗打开时检查拖动区域与关闭按钮可用。系统悬停菜单的实际绘制仍需在支持贴靠的 Windows 11 环境中观察。

已有最新 release 可直接运行，不重复构建，也不调用 MidScene 或 AI 服务：

```powershell
$env:TAURI_APP_PATH = (Resolve-Path 'src-tauri/target/release/po-translator-gui.exe').Path
npm --prefix e2e-tests run test -- --spec ./specs/ui.e2e.cjs
```

需要已安装的 `tauri-driver`、Edge 和 WebView2。匹配 Edge 版本的驱动默认缓存到 `src-tauri/target/e2e/driver`；可用 `EDGE_DRIVER_BIN` 指定已有驱动。

可通过 `TAURI_E2E_WINDOW_X` 和 `TAURI_E2E_WINDOW_Y` 指定测试窗口的桌面坐标，将主窗口与开发工具放到副屏。例如副屏左上角为 `(3840, 0)` 时，运行前设置：

```powershell
$env:TAURI_E2E_WINDOW_X = '3840'
$env:TAURI_E2E_WINDOW_Y = '50'
```

定位 helper 仅移动有所有权标记的隔离副本，并输出实际原生窗口边界。原生键盘回归需要可见窗口和焦点，不使用隐藏窗口代替真实交互；终端子进程保持隐藏。

`specs/ui.e2e.cjs` 验证真正的 `http://tauri.localhost/` UI，不能把 `about:blank` 或仅有 window handle 当成成功。当前六组回归覆盖：

- 生产 CSP 保持启用，每个 Ant Design 动态 style 带 nonce 且 CSSOM 已生效；设置 Modal 在视口内，占位文字可读。
- 五个设置标签、下拉框、关闭和重新打开。
- 四次主题切换，每次采样 20 个绘制帧，检查 DOM 和文字/背景颜色同步。
- 文件菜单、记忆与术语管理弹窗。
- 编辑取消的消息样式，以及保持 textarea 焦点时 Ctrl+S 经真实 Rust IPC 写出 PO。
- 调试窗口加载保存的语言/主题、两个日志标签、暂停状态独立、跨窗口主题同步和重复点击复用窗口。

PO 导入通过发送应用现有 `tauri://drag-drop` 事件驱动正常处理器；这不等于实测 OS 文件对话框或鼠标拖放。通知、真实供应商请求、完整翻译/确认业务和大文件性能不在此套原生测试覆盖内。失败保存截图与 DOM；当前证据目录和修复记录见 [UIRuntimeAudit.md](../docs/UIRuntimeAudit.md)。
