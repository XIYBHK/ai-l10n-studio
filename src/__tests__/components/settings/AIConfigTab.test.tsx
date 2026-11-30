import userEvent from '@testing-library/user-event';
import { screen, waitFor, within } from '@testing-library/react';
import { renderWithProviders } from '../../../test/renderWithProviders';
import { AIConfigTab } from '../../../components/settings/AIConfigTab';
import type { ModelConfiguration, ModelProviderProfile } from '../../../types/aiProvider';
import type { ProviderInfo } from '../../../types/generated/ProviderInfo';
import i18n from '../../../i18n/config';

const { state, mutate, getAll, saveProvider, setDefault, discoverModels, testProvider } =
  vi.hoisted(() => ({
    state: { configuration: { providers: [], defaultModel: null } as ModelConfiguration },
    mutate: vi.fn(),
    getAll: vi.fn(),
    saveProvider: vi.fn(),
    setDefault: vi.fn(),
    discoverModels: vi.fn(),
    testProvider: vi.fn(),
  }));
vi.mock('../../../hooks/useConfig', () => ({
  useModelConfiguration: () => ({
    configuration: state.configuration,
    loading: false,
    error: null,
    mutate,
  }),
}));
vi.mock('../../../services/aiCommands', () => ({
  aiProviderCommands: { getAll },
  modelConfigurationCommands: {
    saveProvider,
    setDefault,
    discoverModels,
    testProvider,
    removeProvider: vi.fn(),
  },
}));
const catalogProvider: ProviderInfo = {
  id: 'catalog',
  display_name: 'Catalog',
  default_url: 'https://catalog.test/v1',
  api: 'openai-completions',
  default_model: 'default',
};
const quickCatalog: ProviderInfo[] = [
  {
    id: 'deepseek',
    display_name: 'DeepSeek',
    default_url: 'https://api.deepseek.com',
    api: 'openai-completions',
    default_model: 'deepseek-flash',
  },
  {
    id: 'qwen',
    display_name: '通义千问',
    default_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    api: 'openai-completions',
    default_model: 'qwen-plus',
  },
  {
    id: 'moonshot',
    display_name: 'Moonshot AI',
    default_url: 'https://api.moonshot.cn/v1',
    api: 'openai-completions',
    default_model: 'kimi-k2-0905-preview',
  },
  {
    id: 'zhipu',
    display_name: '智谱AI',
    default_url: 'https://open.bigmodel.cn/api/paas/v4',
    api: 'openai-completions',
    default_model: 'glm-4.7-flash',
  },
  {
    id: 'minimax',
    display_name: 'MiniMax',
    default_url: 'https://api.minimax.io/anthropic/v1',
    api: 'anthropic-messages',
    default_model: 'MiniMax-M2.1',
  },
  {
    id: 'siliconflow',
    display_name: '硅基流动',
    default_url: 'https://api.siliconflow.cn/v1',
    api: 'openai-completions',
    default_model: 'deepseek-ai/DeepSeek-V4-Flash',
  },
];
const profile: ModelProviderProfile = {
  id: 'saved',
  displayName: 'Saved',
  catalogProviderId: null,
  api: 'openai-completions',
  baseUrl: 'https://saved.test/v1',
  models: [{ id: 'model', name: 'Model', contextWindow: null, maxTokens: null }],
  proxy: null,
};
const fillRequired = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByLabelText('供应商 ID'));
  await user.paste('local-provider');
  await user.click(screen.getByLabelText('显示名称'));
  await user.paste('Local');
  await user.click(screen.getByLabelText('Base URL'));
  await user.paste('https://local.test/v1');
};

const quickLabel = (id: string) => i18n.t(`modelSettings.quick.${id === 'moonshot' ? 'kimi' : id}`);
const findPresetButton = (id: string) => {
  const preset = quickCatalog.find((item) => item.id === id)!;
  return screen.findByRole('button', { name: `${quickLabel(id)}${preset.default_model}` });
};
const quickForm = () => within(screen.getByLabelText('API Key').closest('form')!);

describe('AIConfigTab', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('zh-CN');
    state.configuration = { providers: [], defaultModel: null };
    vi.clearAllMocks();
    getAll.mockResolvedValue([catalogProvider, ...quickCatalog]);
    saveProvider.mockResolvedValue(undefined);
    mutate.mockResolvedValue(undefined);
    setDefault.mockResolvedValue(undefined);
    discoverModels.mockResolvedValue([
      { id: 'discovered', name: 'Discovered', contextWindow: 1000, maxTokens: 100 },
    ]);
  }, 15000);

  it('saves a custom provider with two models and complete profile metadata', async () => {
    const user = userEvent.setup();
    renderWithProviders(<AIConfigTab />);
    await user.click(screen.getByRole('button', { name: /添加自定义 API/ }));
    await fillRequired(user);
    const editor = within(screen.getByLabelText('供应商 ID').closest('form')!);
    await user.click(editor.getByLabelText('模型 ID'));
    await user.paste('model-a');
    await user.click(editor.getByRole('button', { name: /添加模型/ }));
    await user.click(editor.getAllByLabelText('模型 ID')[1]);
    await user.paste('model-b');
    await user.click(editor.getByRole('button', { name: '保存供应商' }));
    await waitFor(() =>
      expect(saveProvider).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'local-provider',
          displayName: 'Local',
          catalogProviderId: null,
          api: 'openai-completions',
          baseUrl: 'https://local.test/v1',
          proxy: null,
          models: expect.arrayContaining([
            expect.objectContaining({ id: 'model-a' }),
            expect.objectContaining({ id: 'model-b' }),
          ]),
        }),
        null
      )
    );
  }, 15000);

  it('never prefills a saved key, preserves it when blank and clears only explicitly', async () => {
    state.configuration = { providers: [{ profile, hasApiKey: true }], defaultModel: null };
    const user = userEvent.setup();
    renderWithProviders(<AIConfigTab />);
    await user.click(screen.getByRole('button', { name: /编\s*辑/ }));
    expect(screen.getByLabelText('API Key')).toHaveValue('');
    await user.click(screen.getByRole('button', { name: '保存供应商' }));
    await waitFor(() => expect(saveProvider).toHaveBeenCalledWith(expect.anything(), null));
    await waitFor(() => expect(screen.queryByLabelText('API Key')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: /编\s*辑/ }));
    await user.click(screen.getByRole('checkbox', { name: '清除已保存的密钥' }));
    await user.click(screen.getByRole('button', { name: '保存供应商' }));
    await waitFor(() => expect(saveProvider).toHaveBeenLastCalledWith(expect.anything(), ''));
  }, 15000);

  it('selects a default model independently from the provider editor', async () => {
    state.configuration = { providers: [{ profile, hasApiKey: false }], defaultModel: null };
    const user = userEvent.setup();
    renderWithProviders(<AIConfigTab />);
    await user.click(screen.getByRole('combobox', { name: '默认模型' }));
    await user.click(await screen.findByText('Saved / Model'));
    await waitFor(() =>
      expect(setDefault).toHaveBeenCalledWith({ providerId: 'saved', modelId: 'model' })
    );
  }, 15000);

  it('loads built-in provider metadata and its catalog models', async () => {
    getAll.mockResolvedValue([
      catalogProvider,
      { ...quickCatalog[0], default_model: 'fresh-model' },
    ]);
    const user = userEvent.setup();
    renderWithProviders(<AIConfigTab />);
    expect(await screen.findByRole('button', { name: 'DeepSeekfresh-model' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Kimi|Catalog/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('combobox', { name: '添加内置供应商' }));
    await user.click(await screen.findByText('Catalog'));
    await waitFor(() =>
      expect(discoverModels).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'catalog', catalogProviderId: 'catalog' }),
        null
      )
    );
    expect(await screen.findByDisplayValue('discovered')).toBeInTheDocument();
    expect(getAll).toHaveBeenCalledOnce();
  }, 15000);

  it('discovers models before a custom provider has any model IDs', async () => {
    const user = userEvent.setup();
    renderWithProviders(<AIConfigTab />);
    await user.click(screen.getByRole('button', { name: /添加自定义 API/ }));
    await fillRequired(user);
    await user.click(screen.getByRole('button', { name: '发现模型' }));
    await waitFor(() =>
      expect(discoverModels).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'local-provider',
          catalogProviderId: null,
          baseUrl: 'https://local.test/v1',
        }),
        null
      )
    );
    expect(await screen.findByDisplayValue('discovered')).toBeInTheDocument();
  }, 15000);

  it('fills missing metadata for saved models and saves the discovered values', async () => {
    state.configuration = {
      providers: [
        {
          profile: {
            ...profile,
            models: [{ id: 'deepseek-flash', name: null, contextWindow: null, maxTokens: null }],
          },
          hasApiKey: false,
        },
      ],
      defaultModel: null,
    };
    discoverModels.mockResolvedValueOnce([
      { id: 'deepseek-flash', name: 'DeepSeek Flash', contextWindow: 128000, maxTokens: 8192 },
    ]);
    const user = userEvent.setup();
    renderWithProviders(<AIConfigTab />);
    await user.click(screen.getByRole('button', { name: /编\s*辑/ }));
    await user.click(screen.getByRole('button', { name: '发现模型' }));
    await screen.findByDisplayValue('DeepSeek Flash');
    await user.click(screen.getByRole('button', { name: /保存供应商/ }));
    await waitFor(() =>
      expect(saveProvider).toHaveBeenCalledWith(
        expect.objectContaining({
          models: [
            {
              id: 'deepseek-flash',
              name: 'DeepSeek Flash',
              contextWindow: 128000,
              maxTokens: 8192,
            },
          ],
        }),
        null
      )
    );
  }, 15000);

  it('preserves custom metadata and model order while appending discovered models', async () => {
    state.configuration = {
      providers: [
        {
          profile: {
            ...profile,
            models: [
              { id: 'first', name: 'Custom name', contextWindow: 10, maxTokens: 5 },
              { id: 'deepseek-flash', name: 'Flash custom', contextWindow: 30, maxTokens: 20 },
            ],
          },
          hasApiKey: false,
        },
      ],
      defaultModel: null,
    };
    discoverModels.mockResolvedValueOnce([
      { id: 'deepseek-flash', name: 'Discovered flash', contextWindow: 128000, maxTokens: 8192 },
      { id: 'new-model', name: 'New model', contextWindow: 1000, maxTokens: 100 },
    ]);
    const user = userEvent.setup();
    renderWithProviders(<AIConfigTab />);
    await user.click(screen.getByRole('button', { name: /编\s*辑/ }));
    await user.click(screen.getByRole('button', { name: '发现模型' }));
    await screen.findByDisplayValue('New model');
    await user.click(screen.getByRole('button', { name: /保存供应商/ }));
    await waitFor(() =>
      expect(saveProvider).toHaveBeenCalledWith(
        expect.objectContaining({
          models: [
            { id: 'first', name: 'Custom name', contextWindow: 10, maxTokens: 5 },
            { id: 'deepseek-flash', name: 'Flash custom', contextWindow: 30, maxTokens: 20 },
            { id: 'new-model', name: 'New model', contextWindow: 1000, maxTokens: 100 },
          ],
        }),
        null
      )
    );
  }, 15000);

  it('caps discovered max tokens at the retained context window', async () => {
    state.configuration = {
      providers: [
        {
          profile: {
            ...profile,
            models: [{ id: 'deepseek-flash', name: null, contextWindow: 8192, maxTokens: null }],
          },
          hasApiKey: false,
        },
      ],
      defaultModel: null,
    };
    discoverModels.mockResolvedValueOnce([
      { id: 'deepseek-flash', name: 'DeepSeek Flash', contextWindow: 1048576, maxTokens: 393216 },
    ]);
    const user = userEvent.setup();
    renderWithProviders(<AIConfigTab />);
    await user.click(screen.getByRole('button', { name: /编\s*辑/ }));
    await user.click(screen.getByRole('button', { name: '发现模型' }));
    await screen.findByDisplayValue('DeepSeek Flash');
    await user.click(screen.getByRole('button', { name: /保存供应商/ }));
    await waitFor(() =>
      expect(saveProvider).toHaveBeenCalledWith(
        expect.objectContaining({
          models: [
            { id: 'deepseek-flash', name: 'DeepSeek Flash', contextWindow: 8192, maxTokens: 8192 },
          ],
        }),
        null
      )
    );
  }, 15000);

  it.each(quickCatalog)(
    'quick preset $id saves with its catalog profile and default model',
    async (preset) => {
      const modelId = preset.default_model;
      const user = userEvent.setup();
      renderWithProviders(<AIConfigTab />);
      await user.click(await findPresetButton(preset.id));
      const key = screen.getByLabelText('API Key');
      await user.type(key, '  sk-quick-test  ');
      await user.click(screen.getByRole('button', { name: /保存并使用/ }));
      await waitFor(() =>
        expect(saveProvider).toHaveBeenCalledWith(
          expect.objectContaining({
            id: preset.id,
            displayName: quickLabel(preset.id),
            catalogProviderId: preset.id,
            api: preset.api,
            baseUrl: preset.default_url,
            models: [{ id: modelId, name: null, contextWindow: null, maxTokens: null }],
            proxy: null,
          }),
          'sk-quick-test',
          modelId
        )
      );
      expect(setDefault).not.toHaveBeenCalled();
      expect(discoverModels).not.toHaveBeenCalled();
      await waitFor(() => expect(screen.queryByLabelText('API Key')).not.toBeInTheDocument());
    },
    15000
  );

  it('blocks quick preset save for a blank API key', async () => {
    const user = userEvent.setup();
    renderWithProviders(<AIConfigTab />);
    await user.click(await findPresetButton('deepseek'));
    const apiKey = screen.getByLabelText('API Key');
    const form = within(apiKey.closest('form')!);
    const discover = form.getByRole('button', { name: '发现模型' });
    expect(discover).toBeDisabled();
    await user.click(apiKey);
    await user.paste('   ');
    expect(apiKey).toHaveValue('   ');
    expect(discover).toBeDisabled();
    await user.click(discover);
    expect(discoverModels).not.toHaveBeenCalled();
    await user.click(form.getByRole('button', { name: /保存并使用/ }));
    expect(await form.findByText(i18n.t('modelSettings.quick.keyRequired'))).toBeInTheDocument();
    expect(saveProvider).not.toHaveBeenCalled();
  }, 10000);

  it('discovers models with the unsaved key and saves the selected model as default', async () => {
    const onlineModel = {
      id: 'online-model',
      name: 'Online model',
      contextWindow: 32000,
      maxTokens: 4096,
    };
    discoverModels.mockResolvedValueOnce([
      { id: 'first-online', name: null, contextWindow: null, maxTokens: null },
      onlineModel,
    ]);
    const user = userEvent.setup();
    renderWithProviders(<AIConfigTab />);
    await user.click(await findPresetButton('deepseek'));
    await user.type(screen.getByLabelText('API Key'), '  online-key  ');
    await user.click(screen.getByRole('button', { name: '发现模型' }));
    expect(discoverModels).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        catalogProviderId: 'deepseek',
        baseUrl: 'https://api.deepseek.com',
      }),
      'online-key'
    );
    expect(saveProvider).not.toHaveBeenCalled();
    const picker = await quickForm().findByRole('combobox', { name: '默认模型' });
    expect(quickForm().getByText('first-online')).toBeInTheDocument();
    await user.click(picker);
    expect(screen.queryByRole('option', { name: 'deepseek-flash' })).not.toBeInTheDocument();
    await user.click(await screen.findByText('Online model'));
    await user.click(screen.getByRole('button', { name: /保存并使用/ }));
    await waitFor(() =>
      expect(saveProvider).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ catalogProviderId: 'deepseek', models: [onlineModel] }),
        'online-key',
        onlineModel.id
      )
    );
    expect(setDefault).not.toHaveBeenCalled();
  }, 15000);

  it('keeps the key and preset default after model discovery fails', async () => {
    discoverModels.mockRejectedValueOnce(new Error('model list unavailable'));
    const user = userEvent.setup();
    renderWithProviders(<AIConfigTab />);
    await user.click(await findPresetButton('deepseek'));
    await user.type(screen.getByLabelText('API Key'), 'retry-key');
    const discover = screen.getByRole('button', { name: '发现模型' });
    await user.click(discover);
    expect(discoverModels).toHaveBeenCalledOnce();
    await waitFor(() => expect(discover).toBeEnabled());
    expect(screen.getByLabelText('API Key')).toHaveValue('retry-key');
    expect(quickForm().queryByRole('combobox', { name: '默认模型' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /保存并使用/ }));
    await waitFor(() =>
      expect(saveProvider).toHaveBeenCalledWith(
        expect.objectContaining({ models: [expect.objectContaining({ id: 'deepseek-flash' })] }),
        'retry-key',
        'deepseek-flash'
      )
    );
  }, 15000);

  it('clears discovered models on key changes and clears both fields on preset switches', async () => {
    const user = userEvent.setup();
    renderWithProviders(<AIConfigTab />);
    await user.click(await findPresetButton('deepseek'));
    const key = screen.getByLabelText('API Key');
    await user.type(key, 'stale-key');
    await user.click(screen.getByRole('button', { name: '发现模型' }));
    expect(await quickForm().findByRole('combobox', { name: '默认模型' })).toBeInTheDocument();
    await user.clear(key);
    expect(quickForm().queryByRole('combobox', { name: '默认模型' })).not.toBeInTheDocument();
    await user.type(key, 'replacement');
    await user.click(screen.getByRole('button', { name: '发现模型' }));
    expect(await quickForm().findByRole('combobox', { name: '默认模型' })).toBeInTheDocument();
    await user.click(await findPresetButton('qwen'));
    expect(screen.getByLabelText('API Key')).toHaveValue('');
    expect(quickForm().queryByRole('combobox', { name: '默认模型' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '发现模型' })).toBeDisabled();
  }, 15000);

  it('uses a suffixed provider id when a preset id already exists', async () => {
    state.configuration = {
      providers: [{ profile: { ...profile, id: 'deepseek' }, hasApiKey: false }],
      defaultModel: null,
    };
    const user = userEvent.setup();
    renderWithProviders(<AIConfigTab />);
    await user.click(await findPresetButton('deepseek'));
    await user.type(screen.getByLabelText('API Key'), 'new-key');
    await user.click(screen.getByRole('button', { name: /保存并使用/ }));
    await waitFor(() =>
      expect(saveProvider).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'deepseek-2', catalogProviderId: 'deepseek' }),
        'new-key',
        expect.any(String)
      )
    );
  });

  it('keeps advanced preset fields when opening advanced settings', async () => {
    const user = userEvent.setup();
    renderWithProviders(<AIConfigTab />);
    await user.click(await findPresetButton('minimax'));
    await user.type(screen.getByLabelText('API Key'), 'retry-key');
    await user.click(screen.getByRole('button', { name: /高级设置/ }));
    expect(screen.getByLabelText('API Key')).toHaveValue('retry-key');
    expect(screen.getByLabelText('Base URL')).toHaveValue('https://api.minimax.io/anthropic/v1');
    expect(screen.getByLabelText('模型 ID')).toHaveValue('MiniMax-M2.1');
    await user.click(screen.getByRole('button', { name: '保存供应商' }));
    await waitFor(() =>
      expect(saveProvider).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'minimax',
          catalogProviderId: 'minimax',
          api: 'anthropic-messages',
        }),
        'retry-key'
      )
    );
  });

  it('keeps the quick key after a failed save and allows retry', async () => {
    const user = userEvent.setup();
    saveProvider.mockRejectedValueOnce(new Error('temporary failure')).mockResolvedValue(undefined);
    renderWithProviders(<AIConfigTab />);
    await user.click(await findPresetButton('deepseek'));
    await user.type(screen.getByLabelText('API Key'), 'retry-key');
    await user.click(screen.getByRole('button', { name: /保存并使用/ }));
    await waitFor(() => expect(saveProvider).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('button', { name: /保存并使用/ })).toBeEnabled());
    expect(screen.getByLabelText('API Key')).toHaveValue('retry-key');
    await user.click(screen.getByRole('button', { name: /保存并使用/ }));
    await waitFor(() => expect(saveProvider).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByLabelText('API Key')).not.toBeInTheDocument());
  });
});
