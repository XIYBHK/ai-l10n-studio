# 参与开发 / Contributing

欢迎用中文或英文提交问题和改动。优先提供能复现问题的最小样例，例如把 [Game.po](examples/Game.po) 中的一条任务文本替换为虚构的测试内容。请勿提交客户文件、密钥或私人日志。

Issues and pull requests are welcome in English or Chinese. A small example helps us reproduce the issue. You can adapt a single entry in [Game.po](examples/Game.po) using fictional text. Keep client files, credentials and private logs out of submissions.

## 开发环境 / Development

按照[中文说明](README.md#从源码运行)或 [English guide](README.en.md) 安装依赖。Use Node.js 22.12+, stable Rust and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
npm ci
npm run tauri:dev
```

## 验证 / Verification

按改动范围运行相关检查，说明实测平台、结果和未覆盖的部分。Run the checks relevant to your changes and include the platforms, results and any gaps in the pull request.

```sh
npm run test:run
npm run test:scripts
npm run build
cargo test --manifest-path src-tauri/Cargo.toml --locked --features ts-rs
```

涉及文件读写时，使用副本做导入、保存和重新打开测试，检查标识、变量和未编辑条目。涉及界面时，检查中英文和明暗主题。参见[桌面回归](e2e-tests/README.md)和[数据约定](docs/DataContract.md)。

For file changes, import a copy, save it and reopen it. Check identifiers, placeholders and untouched entries. For UI changes, check both languages and themes. See the [desktop tests](e2e-tests/README.md) and [data contract](docs/DataContract.md).
