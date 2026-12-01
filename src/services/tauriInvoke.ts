import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { createModuleLogger } from '../utils/logger';
import i18n from '../i18n/config';

const log = createModuleLogger('TauriInvoke');
const sensitiveKeys = [
  'api_key',
  'apikey',
  'password',
  'token',
  'secret',
  'key',
  'authorization',
  'bearer',
  'credentials',
  'auth',
];

function maskValue(value: unknown): unknown {
  if (typeof value !== 'string') return value == null ? value : '***';
  if (!value) return value;
  if (value.startsWith('sk-')) {
    return `sk-***...***${value.length >= 8 ? value.slice(-4) : ''}`;
  }
  if (value.length <= 8) return '***';
  return `${value.slice(0, 3)}***...***${value.slice(-3)}`;
}

export function maskSensitiveData(data: unknown): unknown {
  if (!data || typeof data !== 'object') return data;
  if (Array.isArray(data)) return data.map(maskSensitiveData);
  return Object.fromEntries(
    Object.entries(data).map(([key, value]) => [
      key,
      sensitiveKeys.some((sensitive) => key.toLowerCase().includes(sensitive))
        ? maskValue(value)
        : maskSensitiveData(value),
    ])
  );
}

const providerErrorLabels = new Map([
  ['save_model_provider', 'modelSettings.saveFailed'],
  ['test_model_provider', 'modelSettings.testFailed'],
  ['discover_provider_models', 'modelSettings.discoverFailed'],
]);

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function parseEndpoint(value: unknown): URL | undefined {
  if (typeof value !== 'string') return;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : undefined;
  } catch {
    return undefined;
  }
}

function providerLogContext(request: unknown, errorLabel: string) {
  const { profile, apiKey } = fields(request);
  const { id, api, baseUrl } = fields(profile);
  const endpoint = parseEndpoint(baseUrl);
  const key = typeof apiKey === 'string' ? apiKey : '';
  const safeLabel = (value: string) =>
    !(key && value.toLowerCase().includes(key.toLowerCase())) && !/sk-|bearer/i.test(value);
  return {
    summary: {
      providerId:
        typeof id === 'string' && /^[a-z][a-z0-9-]*$/.test(id) && safeLabel(id) ? id : undefined,
      api:
        api === 'openai-completions' || api === 'openai-responses' || api === 'anthropic-messages'
          ? api
          : undefined,
      origin: endpoint && safeLabel(endpoint.origin) ? endpoint.origin : undefined,
    },
    // The outer API client also logs failures. Only native diagnostic strings can pass on.
    publicError(error: unknown) {
      if (
        typeof error === 'string' &&
        endpoint &&
        !endpoint.username &&
        !endpoint.password &&
        !endpoint.search &&
        !endpoint.hash &&
        (!key || !error.includes(key)) &&
        !/https?:\/\/|sk-|bearer\s/i.test(error)
      )
        return error;
      return new Error(i18n.t(errorLabel));
    },
  };
}

function getLoggedArgs(command: string, args?: Record<string, unknown>): unknown {
  if (command === 'update_app_config') return {};
  if (command !== 'save_po_file' && command !== 'save_localization_file')
    return maskSensitiveData(args);

  const filePath = typeof args?.filePath === 'string' ? args.filePath : undefined;
  const document = args?.document;
  if (
    command === 'save_po_file' &&
    document &&
    typeof document === 'object' &&
    'entries' in document &&
    Array.isArray(document.entries)
  ) {
    return { filePath, entryCount: document.entries.length };
  }
  return { filePath };
}

export async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const label = providerErrorLabels.get(command);
  const provider = label ? providerLogContext(args?.request, label) : undefined;
  const loggedArgs = provider?.summary ?? getLoggedArgs(command, args);
  try {
    log.info(`Tauri调用开始: ${command}`, { args: loggedArgs });
    const result = await tauriInvoke<T>(command, args);
    log.info(`Tauri调用成功: ${command}`);
    return result;
  } catch (error) {
    log.error(
      `Tauri调用失败: ${command}`,
      command === 'save_po_file' || command === 'update_app_config' || provider
        ? { args: loggedArgs }
        : { args: loggedArgs, error }
    );
    throw provider ? provider.publicError(error) : error;
  }
}
