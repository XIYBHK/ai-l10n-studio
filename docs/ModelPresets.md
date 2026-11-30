# 国产模型快速接入

核验日期：2026-11-30。入口为设置中的「AI 模型配置 → 国产模型快速接入」。选择供应商后，填写 API Key，点击「保存并使用」即可将预设模型设为默认翻译模型。

## 供应商预设

端点、协议和默认模型以 [Rust 内置目录](../src-tauri/src/services/ai/builtin_catalog.rs) 为准。设置页通过 `get_all_providers` 读取 8 个内置供应商。快速区使用以下 6 个，OpenAI 和 Gemini 可从「添加内置供应商」选择。[modelPresets.ts](../src/config/modelPresets.ts) 保存快速区的顺序与本地化标签，并用目录数据组装档案。

| 供应商   | 目录 ID       | Base URL                                            | 协议                 | 目录默认模型                    |
| -------- | ------------- | --------------------------------------------------- | -------------------- | ------------------------------- |
| DeepSeek | `deepseek`    | `https://api.deepseek.com`                          | `openai-completions` | `deepseek-flash`                |
| 通义千问 | `qwen`        | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `openai-completions` | `qwen-plus`                     |
| Kimi     | `moonshot`    | `https://api.moonshot.cn/v1`                        | `openai-completions` | `kimi-k2-0905-preview`          |
| 智谱 GLM | `zhipu`       | `https://open.bigmodel.cn/api/paas/v4`              | `openai-completions` | `glm-4.7-flash`                 |
| MiniMax  | `minimax`     | `https://api.minimax.io/anthropic/v1`               | `anthropic-messages` | `MiniMax-M2.1`                  |
| 硅基流动 | `siliconflow` | `https://api.siliconflow.cn/v1`                     | `openai-completions` | `deepseek-ai/DeepSeek-V4-Flash` |

表中值是应用提供的连接默认项。账户可用模型以在线结果为准。千问预设使用阿里云百炼中国内地（北京）的普通 API Key。

## 在线发现与保存

- 输入 Key 后，可点击「发现模型」。列表使用该 Key 请求供应商的 `GET /models`。如果当前选项或目录默认项在返回列表中，优先保留该模型，否则选中首项。可在下拉列表改选，再用「保存并使用」将所选模型设为默认。
- 发现失败会保留已输入的 Key 和当前选项。更换 Key 会清空发现结果，切换预设会同时清空 Key 和发现结果。
- 「高级设置」保留已输入的 Key 和当前模型，可修改连接参数或添加更多模型。无 Key 的本地服务可通过「添加自定义 API」配置。
- 新档案关联内置目录 ID。重复添加时会使用新的档案 ID（如 `deepseek-2`），原有档案和 Key 保留。
- 内置价格用于本地估算。千问和硅基流动目前只有连接预设，使用未计价模型的请求会单独计数。

模型发现的参数、认证和回退规则见 [API.md](API.md#模型配置)。
