import {
  aiModelCommands,
  aiProviderCommands,
  systemPromptCommands,
} from '../../services/aiCommands';
import i18n from '../../i18n/config';

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), report: vi.fn() }));
vi.mock('../../services/tauriInvoke', () => ({ invoke: mocks.invoke }));
vi.mock('../../services/uiFeedback', () => ({ reportUiError: mocks.report }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.invoke.mockRejectedValue(new Error('transport unavailable'));
});
afterEach(async () => {
  await i18n.changeLanguage('zh-CN');
});

it('localizes AI settings failure feedback using the language active at each invocation', async () => {
  await i18n.changeLanguage('en-US');
  await expect(aiModelCommands.getModelInfo('demo', 'model')).rejects.toThrow(
    'transport unavailable'
  );
  expect(mocks.report).toHaveBeenLastCalledWith('Failed to load model information');
  await expect(systemPromptCommands.set('Original demo guidance')).rejects.toThrow(
    'transport unavailable'
  );
  expect(mocks.report).toHaveBeenLastCalledWith('Failed to save system prompt');

  await i18n.changeLanguage('zh-CN');
  await expect(systemPromptCommands.get()).rejects.toThrow('transport unavailable');
  expect(mocks.report).toHaveBeenLastCalledWith('获取系统提示词失败');
  await expect(aiProviderCommands.getAll()).rejects.toThrow('transport unavailable');
  expect(mocks.report).toHaveBeenLastCalledWith('获取供应商列表失败');
});
