//! Built-in provider and model metadata.

use super::ModelInfo;
use super::provider::{AIProvider, with_global_registry_mut};
use crate::services::model_config::ModelApi;
use anyhow::Result;

#[derive(Clone, Copy)]
struct CatalogProvider {
    id: &'static str,
    display_name: &'static str,
    default_url: &'static str,
    api: ModelApi,
    default_model: &'static str,
    supports_cache: bool,
    supports_images: bool,
    models: &'static [CatalogModel],
}

struct CatalogModel {
    id: &'static str,
    name: &'static str,
    context_window: usize,
    max_output_tokens: usize,
    input_price: f64,
    output_price: f64,
    cache_reads_price: Option<f64>,
    cache_writes_price: Option<f64>,
    recommended: bool,
    description: Option<&'static str>,
}

impl AIProvider for CatalogProvider {
    fn id(&self) -> &str {
        self.id
    }

    fn display_name(&self) -> &str {
        self.display_name
    }

    fn default_url(&self) -> &str {
        self.default_url
    }

    fn api(&self) -> ModelApi {
        self.api
    }

    fn default_model(&self) -> &str {
        self.default_model
    }

    fn supports_model(&self, model_id: &str) -> bool {
        self.default_model == model_id || self.models.iter().any(|model| model.id == model_id)
    }

    fn get_models(&self) -> Vec<ModelInfo> {
        self.models
            .iter()
            .map(|model| ModelInfo {
                id: model.id.to_string(),
                name: model.name.to_string(),
                provider: self.display_name.to_string(),
                context_window: model.context_window,
                max_output_tokens: model.max_output_tokens,
                input_price: model.input_price,
                output_price: model.output_price,
                cache_reads_price: model.cache_reads_price,
                cache_writes_price: model.cache_writes_price,
                supports_cache: self.supports_cache,
                supports_images: self.supports_images,
                recommended: model.recommended,
                description: model.description.map(str::to_string),
            })
            .collect()
    }
}

pub(crate) fn register_builtin_providers() -> Result<usize> {
    with_global_registry_mut(|registry| {
        for provider in BUILTIN_PROVIDERS {
            registry.register(*provider)?;
        }
        Ok(BUILTIN_PROVIDERS.len())
    })
}

const BUILTIN_PROVIDERS: &[CatalogProvider] = &[
    CatalogProvider {
        id: "deepseek",
        display_name: "DeepSeek",
        default_url: "https://api.deepseek.com",
        api: ModelApi::OpenaiCompletions,
        default_model: "deepseek-flash",
        supports_cache: true,
        supports_images: false,
        models: &[
            CatalogModel {
                id: "deepseek-flash",
                name: "DeepSeek-V4.1-Flash",
                context_window: 1048576,
                max_output_tokens: 393216,
                input_price: 0.3,
                output_price: 1.2,
                cache_reads_price: Some(0.006),
                cache_writes_price: Some(0.0),
                recommended: true,
                description: Some("DeepSeek V4.1 Flash，支持图像输入"),
            },
            CatalogModel {
                id: "deepseek-v4-pro",
                name: "DeepSeek-V4-Pro",
                context_window: 1048576,
                max_output_tokens: 393216,
                input_price: 1.32,
                output_price: 3.96,
                cache_reads_price: Some(0.044),
                cache_writes_price: Some(0.0),
                recommended: false,
                description: Some("DeepSeek V4 Pro"),
            },
        ],
    },
    CatalogProvider {
        id: "gemini",
        display_name: "Gemini",
        default_url: "https://generativelanguage.googleapis.com/v1beta/openai",
        api: ModelApi::OpenaiCompletions,
        default_model: "gemini-2.0-flash-exp",
        supports_cache: false,
        supports_images: true,
        models: &[
            CatalogModel {
                id: "gemini-2.0-flash-exp",
                name: "Gemini-2.0-Flash-Exp",
                context_window: 2097152,
                max_output_tokens: 8192,
                input_price: 0.075,
                output_price: 0.3,
                cache_reads_price: Some(0.0),
                cache_writes_price: Some(0.0),
                recommended: true,
                description: Some("Gemini-2.0 Flash实验版本，2M tokens超长上下文，最新多模态能力"),
            },
            CatalogModel {
                id: "gemini-1.5-pro-latest",
                name: "Gemini-1.5-Pro",
                context_window: 2097152,
                max_output_tokens: 8192,
                input_price: 1.25,
                output_price: 5.0,
                cache_reads_price: Some(0.0),
                cache_writes_price: Some(0.0),
                recommended: false,
                description: Some("Gemini-1.5-Pro稳定版，2M tokens上下文，高质量推理与生成"),
            },
            CatalogModel {
                id: "gemini-1.5-flash-latest",
                name: "Gemini-1.5-Flash",
                context_window: 1048576,
                max_output_tokens: 8192,
                input_price: 0.075,
                output_price: 0.3,
                cache_reads_price: Some(0.0),
                cache_writes_price: Some(0.0),
                recommended: true,
                description: Some("Gemini-1.5-Flash高速版，1M tokens上下文，极速响应，性价比优秀"),
            },
            CatalogModel {
                id: "gemini-1.5-flash-8b-latest",
                name: "Gemini-1.5-Flash-8B",
                context_window: 1048576,
                max_output_tokens: 8192,
                input_price: 0.0375,
                output_price: 0.15,
                cache_reads_price: Some(0.0),
                cache_writes_price: Some(0.0),
                recommended: true,
                description: Some("Gemini-1.5-Flash 8B参数版本，1M tokens上下文，超高性价比"),
            },
        ],
    },
    CatalogProvider {
        id: "minimax",
        display_name: "MiniMax",
        default_url: "https://api.minimax.io/anthropic/v1",
        api: ModelApi::AnthropicMessages,
        default_model: "MiniMax-M2.1",
        supports_cache: true,
        supports_images: true,
        models: &[
            CatalogModel {
                id: "MiniMax-M2.1",
                name: "MiniMax M2.1",
                context_window: 200000,
                max_output_tokens: 8192,
                input_price: 0.3,
                output_price: 1.18,
                cache_reads_price: Some(0.03),
                cache_writes_price: Some(0.37),
                recommended: true,
                description: Some("MiniMax M2.1 最新版，200K上下文，中文优秀，支持缓存"),
            },
            CatalogModel {
                id: "MiniMax-M2",
                name: "MiniMax M2",
                context_window: 200000,
                max_output_tokens: 8192,
                input_price: 0.3,
                output_price: 1.18,
                cache_reads_price: Some(0.03),
                cache_writes_price: Some(0.37),
                recommended: false,
                description: Some("MiniMax M2 标准版，200K上下文"),
            },
        ],
    },
    CatalogProvider {
        id: "moonshot",
        display_name: "Moonshot AI",
        default_url: "https://api.moonshot.cn/v1",
        api: ModelApi::OpenaiCompletions,
        default_model: "kimi-k2-0905-preview",
        supports_cache: true,
        supports_images: true,
        models: &[
            CatalogModel {
                id: "kimi-k2.5",
                name: "Kimi K2.5",
                context_window: 262144,
                max_output_tokens: 8192,
                input_price: 0.57,
                output_price: 3.0,
                cache_reads_price: Some(0.1),
                cache_writes_price: Some(0.0),
                recommended: false,
                description: Some("Kimi K2.5 多模态版，262K上下文，支持视觉，最强模型"),
            },
            CatalogModel {
                id: "kimi-k2-0905-preview",
                name: "Kimi K2 0905",
                context_window: 262144,
                max_output_tokens: 8192,
                input_price: 0.57,
                output_price: 2.29,
                cache_reads_price: Some(0.14),
                cache_writes_price: Some(0.0),
                recommended: true,
                description: Some("Kimi K2 稳定版，262K上下文，代码能力强"),
            },
            CatalogModel {
                id: "kimi-k2-turbo-preview",
                name: "Kimi K2 Turbo",
                context_window: 262144,
                max_output_tokens: 8192,
                input_price: 1.14,
                output_price: 8.29,
                cache_reads_price: Some(0.14),
                cache_writes_price: Some(0.0),
                recommended: false,
                description: Some("Kimi K2 Turbo 高速版，262K上下文，60-100 tokens/s"),
            },
        ],
    },
    CatalogProvider {
        id: "openai",
        display_name: "OpenAI",
        default_url: "https://api.openai.com/v1",
        api: ModelApi::OpenaiCompletions,
        default_model: "gpt-4o-mini",
        supports_cache: true,
        supports_images: true,
        models: &[
            CatalogModel {
                id: "gpt-4o-mini",
                name: "GPT-4o Mini",
                context_window: 128000,
                max_output_tokens: 16384,
                input_price: 0.15,
                output_price: 0.6,
                cache_reads_price: Some(0.08),
                cache_writes_price: Some(0.1875),
                recommended: true,
                description: Some("性价比最高的小模型，适合大批量翻译，128K上下文"),
            },
            CatalogModel {
                id: "gpt-4o",
                name: "GPT-4o",
                context_window: 128000,
                max_output_tokens: 16384,
                input_price: 2.5,
                output_price: 10.0,
                cache_reads_price: Some(1.25),
                cache_writes_price: Some(3.125),
                recommended: false,
                description: Some("强大的多模态模型，支持视觉和文本"),
            },
            CatalogModel {
                id: "gpt-4.1",
                name: "GPT-4.1",
                context_window: 1047576,
                max_output_tokens: 16384,
                input_price: 2.0,
                output_price: 8.0,
                cache_reads_price: Some(1.0),
                cache_writes_price: Some(2.5),
                recommended: true,
                description: Some("GPT-4.1 标准版，1M 超长上下文，性价比优秀"),
            },
            CatalogModel {
                id: "gpt-4.1-mini",
                name: "GPT-4.1 Mini",
                context_window: 1047576,
                max_output_tokens: 16384,
                input_price: 0.4,
                output_price: 1.6,
                cache_reads_price: Some(0.2),
                cache_writes_price: Some(0.5),
                recommended: false,
                description: Some("GPT-4.1 轻量版，1M 超长上下文，超高性价比"),
            },
        ],
    },
    // These presets provide connection defaults; their models have no local price entries.
    CatalogProvider {
        id: "qwen",
        display_name: "通义千问",
        default_url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        api: ModelApi::OpenaiCompletions,
        default_model: "qwen-plus",
        supports_cache: false,
        supports_images: false,
        models: &[],
    },
    CatalogProvider {
        id: "siliconflow",
        display_name: "硅基流动",
        default_url: "https://api.siliconflow.cn/v1",
        api: ModelApi::OpenaiCompletions,
        default_model: "deepseek-ai/DeepSeek-V4-Flash",
        supports_cache: false,
        supports_images: false,
        models: &[],
    },
    CatalogProvider {
        id: "zhipu",
        display_name: "智谱AI",
        default_url: "https://open.bigmodel.cn/api/paas/v4",
        api: ModelApi::OpenaiCompletions,
        default_model: "glm-4.7-flash",
        supports_cache: true,
        supports_images: true,
        models: &[
            CatalogModel {
                id: "glm-4.7-flash",
                name: "GLM-4.7 Flash",
                context_window: 200000,
                max_output_tokens: 128000,
                input_price: 0.0,
                output_price: 0.0,
                cache_reads_price: Some(0.0),
                cache_writes_price: Some(0.0),
                recommended: true,
                description: Some("GLM-4.7 Flash 免费版，200K上下文，完全免费"),
            },
            CatalogModel {
                id: "glm-4.7-flashx",
                name: "GLM-4.7 FlashX",
                context_window: 200000,
                max_output_tokens: 128000,
                input_price: 0.07,
                output_price: 0.42,
                cache_reads_price: Some(0.014),
                cache_writes_price: Some(0.0),
                recommended: true,
                description: Some("GLM-4.7 FlashX 高速版，200K上下文，性价比极高"),
            },
            CatalogModel {
                id: "glm-4.5-air",
                name: "GLM-4.5 Air",
                context_window: 128000,
                max_output_tokens: 96000,
                input_price: 0.11,
                output_price: 0.28,
                cache_reads_price: Some(0.022),
                cache_writes_price: Some(0.0),
                recommended: false,
                description: Some("GLM-4.5 Air 轻量版，128K上下文，高性价比"),
            },
            CatalogModel {
                id: "glm-4.6",
                name: "GLM-4.6",
                context_window: 200000,
                max_output_tokens: 128000,
                input_price: 0.28,
                output_price: 1.12,
                cache_reads_price: Some(0.056),
                cache_writes_price: Some(0.0),
                recommended: false,
                description: Some("GLM-4.6 旗舰版，200K上下文，强大推理与编码能力"),
            },
            CatalogModel {
                id: "glm-4.7",
                name: "GLM-4.7",
                context_window: 200000,
                max_output_tokens: 128000,
                input_price: 0.28,
                output_price: 1.12,
                cache_reads_price: Some(0.056),
                cache_writes_price: Some(0.0),
                recommended: false,
                description: Some("GLM-4.7 最新旗舰，200K上下文，编程更强更稳"),
            },
        ],
    },
];

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use crate::services::ai::{CostCalculator, provider::with_global_registry};

    #[test]
    fn builtin_catalog_registers_expected_providers_and_models() {
        let expected = [
            (
                "deepseek",
                ModelApi::OpenaiCompletions,
                "https://api.deepseek.com",
                "deepseek-flash",
                &["deepseek-flash", "deepseek-v4-pro"][..],
            ),
            (
                "gemini",
                ModelApi::OpenaiCompletions,
                "https://generativelanguage.googleapis.com/v1beta/openai",
                "gemini-2.0-flash-exp",
                &[
                    "gemini-2.0-flash-exp",
                    "gemini-1.5-pro-latest",
                    "gemini-1.5-flash-latest",
                    "gemini-1.5-flash-8b-latest",
                ][..],
            ),
            (
                "minimax",
                ModelApi::AnthropicMessages,
                "https://api.minimax.io/anthropic/v1",
                "MiniMax-M2.1",
                &["MiniMax-M2.1", "MiniMax-M2"][..],
            ),
            (
                "moonshot",
                ModelApi::OpenaiCompletions,
                "https://api.moonshot.cn/v1",
                "kimi-k2-0905-preview",
                &["kimi-k2.5", "kimi-k2-0905-preview", "kimi-k2-turbo-preview"][..],
            ),
            (
                "openai",
                ModelApi::OpenaiCompletions,
                "https://api.openai.com/v1",
                "gpt-4o-mini",
                &["gpt-4o-mini", "gpt-4o", "gpt-4.1", "gpt-4.1-mini"][..],
            ),
            (
                "zhipu",
                ModelApi::OpenaiCompletions,
                "https://open.bigmodel.cn/api/paas/v4",
                "glm-4.7-flash",
                &[
                    "glm-4.7-flash",
                    "glm-4.7-flashx",
                    "glm-4.5-air",
                    "glm-4.6",
                    "glm-4.7",
                ][..],
            ),
        ];

        let presets = [
            (
                "qwen",
                "https://dashscope.aliyuncs.com/compatible-mode/v1",
                "qwen-plus",
            ),
            (
                "siliconflow",
                "https://api.siliconflow.cn/v1",
                "deepseek-ai/DeepSeek-V4-Flash",
            ),
        ];
        assert_eq!(
            register_builtin_providers().unwrap(),
            expected.len() + presets.len()
        );
        with_global_registry(|registry| {
            for (id, api, url, default_model, model_ids) in expected {
                let provider = registry.get_provider(id).unwrap();
                let info = provider.get_provider_info();
                assert_eq!(info.id, id);
                assert_eq!(info.api, api, "{id}");
                assert_eq!(info.default_url, url);
                assert_eq!(info.default_model, default_model);
                assert!(
                    !["/chat/completions", "/responses", "/messages"]
                        .iter()
                        .any(|suffix| info.default_url.ends_with(suffix))
                );
                assert!(provider.supports_model(default_model));
                assert_eq!(
                    provider
                        .get_models()
                        .iter()
                        .map(|model| model.id.as_str())
                        .collect::<Vec<_>>(),
                    model_ids
                );
            }
            for (id, url, default_model) in presets {
                let provider = registry.get_provider(id).unwrap();
                assert_eq!(provider.api(), ModelApi::OpenaiCompletions);
                assert_eq!(provider.default_url(), url);
                assert_eq!(provider.default_model(), default_model);
                assert!(provider.supports_model(default_model));
                assert!(provider.get_model_info(default_model).is_none());
            }
        });
    }

    #[test]
    fn catalog_preserves_zero_and_missing_cache_prices_in_costs() {
        const FREE_CACHE: CatalogModel = CatalogModel {
            id: "free-cache",
            name: "Free Cache",
            context_window: 4096,
            max_output_tokens: 1024,
            input_price: 1.0,
            output_price: 2.0,
            cache_reads_price: Some(0.0),
            cache_writes_price: Some(0.0),
            recommended: false,
            description: None,
        };
        let provider = CatalogProvider {
            id: "cost_test",
            display_name: "Cost Test",
            default_url: "https://api.example.com/v1",
            api: ModelApi::OpenaiCompletions,
            default_model: "free-cache",
            supports_cache: false,
            supports_images: false,
            models: &[
                FREE_CACHE,
                CatalogModel {
                    id: "default-cache",
                    name: "Default Cache",
                    cache_reads_price: None,
                    cache_writes_price: None,
                    ..FREE_CACHE
                },
            ],
        };

        let models = provider.get_models();
        assert_eq!(models[0].cache_reads_price, Some(0.0));
        assert_eq!(models[0].cache_writes_price, Some(0.0));
        assert_eq!(models[1].cache_reads_price, None);
        assert_eq!(models[1].cache_writes_price, None);

        let free_cost =
            CostCalculator::calculate_openai(&models[0], 1_000_000, 0, 500_000, 500_000);
        assert_eq!(free_cost.cache_read_cost, 0.0);
        assert_eq!(free_cost.cache_write_cost, 0.0);

        let default_cost =
            CostCalculator::calculate_openai(&models[1], 1_000_000, 0, 500_000, 500_000);
        assert_eq!(default_cost.cache_read_cost, 0.5);
        assert_eq!(default_cost.cache_write_cost, 0.5);
    }
}
