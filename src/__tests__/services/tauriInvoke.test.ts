import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { invoke, maskSensitiveData } from '../../services/tauriInvoke';

describe('tauriInvoke', () => {
  afterEach(() => {
    clearMocks();
  });

  it('masks nested sensitive fields', () => {
    expect(
      maskSensitiveData({
        apiKey: 'sk-1234567890',
        nested: { token: 'abcdefghi' },
        visible: 'hello',
      })
    ).toEqual({
      apiKey: 'sk-***...***7890',
      nested: { token: 'abc***...***ghi' },
      visible: 'hello',
    });
  });

  it('uses mocked tauri ipc commands', async () => {
    const handler = vi.fn((command: string, payload?: unknown) => ({
      command,
      payload,
      ok: true,
    }));

    mockIPC(handler);

    await expect(invoke('demo_command', { value: 42 })).resolves.toEqual({
      command: 'demo_command',
      payload: { value: 42 },
      ok: true,
    });

    expect(handler).toHaveBeenCalledWith('demo_command', { value: 42 });
  });

  it('redacts sensitive containers without mutating IPC arguments', () => {
    const args = {
      credentials: { nested: { value: 'secret-value' } },
      authorization: ['secret-value'],
      entries: [{ apiKey: 'short', visible: 1 }],
    };
    expect(maskSensitiveData(args)).toEqual({
      credentials: '***',
      authorization: '***',
      entries: [{ apiKey: '***', visible: 1 }],
    });
    expect(args.credentials.nested.value).toBe('secret-value');
  });

  it('omits localization document contents from transport logs without changing the IPC payload', async () => {
    const logged = vi.spyOn(console, 'log').mockImplementation(() => {});
    const handler = vi.fn((_command: string, _payload?: unknown) => null);
    mockIPC(handler);
    const args = {
      filePath: 'messages.fr.json',
      document: { format: 'json', formatMetadata: '{"private":"full original file"}' },
    };
    try {
      await invoke('save_localization_file', args);
      expect(handler).toHaveBeenCalledWith('save_localization_file', args);
      expect(logged).toHaveBeenCalledWith(expect.stringContaining('save_localization_file'), {
        args: { filePath: args.filePath },
      });
      expect(JSON.stringify(logged.mock.calls)).not.toContain('full original file');
    } finally {
      logged.mockRestore();
    }
  });

  it.each(['success', 'failure'] as const)('logs only a PO save summary on %s', async (outcome) => {
    const info = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const readText = vi.fn(() => 'private source');
    const entries = [
      {
        get msgid() {
          return readText();
        },
      },
    ];
    const args = { filePath: 'messages.po', document: { entries } };
    const summary = { args: { filePath: args.filePath, entryCount: 1 } };
    const failure = { message: 'save failed', document: args.document };
    const handler = vi.fn((_command: string, _payload?: unknown) => {
      if (outcome === 'failure') throw failure;
      return null;
    });
    mockIPC(handler);

    const saving = invoke('save_po_file', args);
    if (outcome === 'failure') {
      await expect(saving).rejects.toBe(failure);
      expect(error).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining('save_po_file'),
        summary
      );
      expect(info).toHaveBeenCalledTimes(1);
    } else {
      await expect(saving).resolves.toBeNull();
      expect(info).toHaveBeenCalledTimes(2);
      expect(info.mock.calls[1]).toEqual([expect.stringContaining('save_po_file')]);
      expect(error).not.toHaveBeenCalled();
    }
    expect(info.mock.calls[0]).toEqual([expect.stringContaining('save_po_file'), summary]);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0][0]).toBe('save_po_file');
    expect(handler.mock.calls[0][1]).toBe(args);
    expect(readText).not.toHaveBeenCalled();
  });
});
