# 应用图标验收

日期：2026-10-05。方向为通用的多格式翻译工作台：折角文档、“A／文”双语标记、叠层结构及轻微青绿渐变。见 [设计说明](../../../AppIconDesign.md)和 [预览图](preview.png)。

## 资源

- 源 SVG：`assets/icon/studio.svg`；全部为矢量路径，没有字体元素。
- 原始 PNG：512px，`assets/icon/icon.png` 与 `src-tauri/icons/icon.png` 哈希一致。
- Windows ICO：包含 16、24、32、48、64、256px。
- 同时导出 ICNS、Appx、iOS 和 Android 图标资源；这些平台未进行实际运行测试。
- [rendered](rendered/) 保留 16–64px 和 256/512px 的渲染，用于观察小尺寸轮廓与留白。

## 原生资源问题与修复

初次重新构建时，前端已经加载新 SVG，Windows 内嵌图标仍为上一个抽象图案，见 [initial-embedded-icon.png](initial-embedded-icon.png)。构建脚本的变化跟踪没有包含图标目录，复用了旧的 `resource.lib`。

`src-tauri/build.rs` 现增加 `cargo:rerun-if-changed=icons/`。修复后的 `resource.rc` 引用当前 `icons/icon.ico`，`resource.lib` 已重新编译。从新 EXE 的临时副本提取原生图标后，确认实际图形已更新，见 [embedded-icon.png](embedded-icon.png)。临时 EXE 在提取结束后删除。

## 最终 EXE

- `src-tauri/target/release/po-translator-gui.exe`
- 8,462,336 字节。
- 构建完成于 2026-10-05 03:32:27 +08:00。
- SHA-256：`89ECEEF5D785E8657384B826646F4132B635118D49A3280CE2EE638161B21BBB`。

构建命令 `npm run tauri:build -- --no-bundle`，包含 TypeScript 检查、Vite 生产构建和 Rust release 编译。SVG XML、PNG/ICO 尺寸、格式与 Git 空白检查通过。

## 桌面验证

使用副屏 `(3840, 50)` 的隔离便携副本，执行现有设计套件中的欢迎页与编辑工作台两个场景，检查生产 CSP、图标加载、亮暗主题、英文和 1000×700 窄窗口。没有发出 AI 请求，也没有使用个人 PO 文件。

实际截图和结果位于 [runtime](runtime/)；个人偏好、配置、密钥、记忆库和术语库测试前后的文件哈希一致，见 [personal-state-integrity.json](runtime/personal-state-integrity.json)。这次未重复运行上一轮业务单元测试或全部退出场景。
