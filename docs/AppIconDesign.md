# 应用图标设计

日期：2026-10-05。基于用户提出的多格式翻译方向，重新设计容易识别、简约且有层次的应用图标。

## 图形含义

- 折角文档表达翻译文件的读取、编辑和保存，不包含特定格式的后缀。
- “A／文”是跨语言翻译的直观标记，不限定软件只能在英语与中文之间翻译。
- 前后叠放表达原文与译文的关系；轻微投影和青绿渐变增加层次。
- 图标沿用当前界面的青绿强调色。这是现有设计的配色选择，并非用户指定的固定品牌色。

不在小图标中同时塞入模型、记忆库、术语库和确认等全部功能，保留主要的文档与翻译含义。未来支持更多文件格式时可以继续使用该标记；图标设计本身不代表新增了格式支持。

## 资源与使用

源文件为 [studio.svg](../assets/icon/studio.svg)，字形和文档均为原创矢量路径，不依赖字体或外部图片。

工具栏、启动占位和 favicon 复用此 SVG。平台资源通过 Tauri 的图标命令生成：

```powershell
npx tauri icon assets/icon/studio.svg --output src-tauri/icons
Copy-Item -LiteralPath src-tauri/icons/icon.png -Destination assets/icon/icon.png
```

Windows ICO 包含 16、24、32、48、64、256px，主 PNG 为 512px；同时生成 ICNS、Appx、iOS 和 Android 资源。当前运行的 EXE 需要重新构建后才会带上新的内嵌图标。

`src-tauri/build.rs` 跟踪 `icons/` 的变化，避免只更新前端图标而复用旧 Windows 资源。构建后从 EXE 提取图标，核验实际嵌入内容。

## 预览与验证

[预览图](audits/2026-10-05/app-icon/preview.png)同时展示亮暗背景及 16–64px 实际大小，主要检查轮廓、留白和图形可辨识度。矢量中的字形路径不会受本机字体变化影响。

![图标预览](audits/2026-10-05/app-icon/preview.png)

构建与实际 release 验证记录保存在 [app-icon](audits/2026-10-05/app-icon/)。该目录中的 `previous.svg` 保留上一个抽象图标，用于对照。
