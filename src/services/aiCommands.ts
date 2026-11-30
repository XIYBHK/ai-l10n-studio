import type {
  ModelConfiguration,
  ModelDefinition,
  ModelProviderProfile,
  ModelSelection,
  TestConnectionResult,
} from '../types/aiProvider';
import type { ModelInfo } from '../types/generated/ModelInfo';
import type { ProviderInfo } from '../types/generated/ProviderInfo';
import type { EntryAssistRequest } from '../types/generated/EntryAssistRequest';
import { invoke } from './apiClient';
import i18n from '../i18n/config';

export const entryAssistCommands = {
  suggest(request: EntryAssistRequest): Promise<string> {
    return invoke<string>('assist_single_entry', { request }, { silent: true });
  },
};

export const modelConfigurationCommands = {
  async get(): Promise<ModelConfiguration> {
    return invoke<ModelConfiguration>('get_model_configuration', undefined, {
      errorMessage: i18n.t('modelSettings.loadFailed'),
    });
  },
  async saveProvider(
    profile: ModelProviderProfile,
    apiKey: string | null,
    defaultModelId?: string
  ): Promise<void> {
    return invoke<void>(
      'save_model_provider',
      { request: { profile, apiKey, defaultModelId: defaultModelId ?? null } },
      { errorMessage: i18n.t('modelSettings.saveFailed') }
    );
  },
  async removeProvider(providerId: string): Promise<void> {
    return invoke<void>(
      'remove_model_provider',
      { providerId },
      { errorMessage: i18n.t('modelSettings.removeFailed') }
    );
  },
  async setDefault(selection: ModelSelection | null): Promise<void> {
    return invoke<void>(
      'set_default_model',
      { selection },
      { errorMessage: i18n.t('modelSettings.defaultFailed') }
    );
  },
  async testProvider(
    profile: ModelProviderProfile,
    apiKey: string | null,
    modelId: string
  ): Promise<TestConnectionResult> {
    return invoke<TestConnectionResult>(
      'test_model_provider',
      { request: { profile, apiKey, modelId } },
      { errorMessage: i18n.t('modelSettings.testFailed') }
    );
  },
  async discoverModels(
    profile: ModelProviderProfile,
    apiKey: string | null
  ): Promise<ModelDefinition[]> {
    return invoke<ModelDefinition[]>(
      'discover_provider_models',
      { request: { profile, apiKey } },
      { errorMessage: i18n.t('modelSettings.discoverFailed') }
    );
  },
};

export const aiModelCommands = {
  async getModelInfo(providerId: string, modelId: string): Promise<ModelInfo | null> {
    return invoke<ModelInfo | null>(
      'get_model_info',
      { providerId, modelId },
      {
        errorMessage: i18n.t('errors.ipc.modelInfo'),
      }
    );
  },
};

export const aiProviderCommands = {
  async getAll(): Promise<ProviderInfo[]> {
    return invoke<ProviderInfo[]>('get_all_providers', undefined, {
      errorMessage: i18n.t('errors.ipc.providers'),
    });
  },
};

export const systemPromptCommands = {
  async get(): Promise<string> {
    return invoke<string>('get_system_prompt', undefined, {
      errorMessage: i18n.t('errors.ipc.getSystemPrompt'),
    });
  },

  async set(prompt: string): Promise<void> {
    return invoke<void>(
      'update_system_prompt',
      { prompt },
      {
        errorMessage: i18n.t('errors.ipc.setSystemPrompt'),
      }
    );
  },

  async reset(): Promise<void> {
    return invoke<void>('reset_system_prompt', undefined, {
      errorMessage: i18n.t('errors.ipc.resetSystemPrompt'),
    });
  },
};
