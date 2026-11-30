import type { ModelProviderProfile, ModelProviderSummary } from '../types/aiProvider';
import type { ProviderInfo } from '../types/generated/ProviderInfo';

// Keep the order and localized labels of the Chinese-model quick setup.
export const QUICK_PROVIDER_OPTIONS = [
  { id: 'deepseek', labelKey: 'modelSettings.quick.deepseek' },
  { id: 'qwen', labelKey: 'modelSettings.quick.qwen' },
  { id: 'moonshot', labelKey: 'modelSettings.quick.kimi' },
  { id: 'zhipu', labelKey: 'modelSettings.quick.zhipu' },
  { id: 'minimax', labelKey: 'modelSettings.quick.minimax' },
  { id: 'siliconflow', labelKey: 'modelSettings.quick.siliconflow' },
] as const;

export function createPresetProfile(
  preset: ProviderInfo,
  displayName: string,
  providers: ModelProviderSummary[]
): ModelProviderProfile {
  const ids = new Set(providers.map(({ profile }) => profile.id));
  let id = preset.id;
  let suffix = 2;
  while (ids.has(id)) id = `${preset.id}-${suffix++}`;
  return {
    id,
    displayName,
    catalogProviderId: preset.id,
    baseUrl: preset.default_url,
    api: preset.api,
    models: [{ id: preset.default_model, name: null, contextWindow: null, maxTokens: null }],
    proxy: null,
  };
}
