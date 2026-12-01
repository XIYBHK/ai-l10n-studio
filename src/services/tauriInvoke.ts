import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { createModuleLogger } from '../utils/logger';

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

function getLoggedArgs(command: string, args?: Record<string, unknown>): unknown {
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
  const loggedArgs = getLoggedArgs(command, args);
  try {
    log.info(`Tauri调用开始: ${command}`, { args: loggedArgs });
    const result = await tauriInvoke<T>(command, args);
    log.info(`Tauri调用成功: ${command}`);
    return result;
  } catch (error) {
    log.error(
      `Tauri调用失败: ${command}`,
      command === 'save_po_file' ? { args: loggedArgs } : { args: loggedArgs, error }
    );
    throw error;
  }
}
