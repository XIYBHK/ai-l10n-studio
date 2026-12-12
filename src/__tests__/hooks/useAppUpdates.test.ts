import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppUpdates } from '../../hooks/useAppUpdates';

const mocks = vi.hoisted(() => ({
  check: vi.fn(),
  restart: vi.fn(),
  releasePage: vi.fn(),
  get: vi.fn(),
  set: vi.fn(),
}));
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }));
vi.mock('../../services/updateCommands', () => ({ updateCommands: mocks }));
vi.mock('../../store/tauriStore', () => ({ tauriStore: mocks }));

describe('application updates', () => {
  const guard = async (install: () => Promise<void>) => {
    await install();
    return true;
  };
  const update = { version: '1.0.2', close: vi.fn(), download: vi.fn(), install: vi.fn() };
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    mocks.set.mockResolvedValue(undefined);
    mocks.get.mockResolvedValue(null);
    mocks.check.mockResolvedValue({ update, manual: false });
    update.close.mockResolvedValue(undefined);
    update.download.mockResolvedValue(undefined);
    update.install.mockResolvedValue(undefined);
  });
  afterEach(() => vi.useRealTimers());
  it('delays the background check, ignores a skipped version and permits manual checks', async () => {
    mocks.get.mockImplementation(async (key) => (key === 'skippedUpdate' ? update.version : null));
    const { result, unmount } = renderHook(() => useAppUpdates(guard));
    await act(() => vi.advanceTimersByTimeAsync(29999));
    expect(mocks.check).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(mocks.check).toHaveBeenCalledOnce();
    expect(update.close).toHaveBeenCalledOnce();
    expect(result.current.update).toBeNull();
    await act(async () => result.current.open());
    expect(result.current.update).toBe(update);
    await act(() => result.current.skip());
    expect(mocks.set).toHaveBeenCalledWith('skippedUpdate', update.version);
    unmount();
  });
  it('suppresses automatic network requests when disabled and checks every 12 hours when enabled', async () => {
    mocks.get.mockImplementation(async (key) => (key === 'autoCheckUpdates' ? false : null));
    mocks.check.mockResolvedValue({ update: null, manual: false });
    const { result, unmount } = renderHook(() => useAppUpdates(guard));
    await act(() => vi.advanceTimersByTimeAsync(30000));
    expect(mocks.check).not.toHaveBeenCalled();
    await act(() => result.current.toggle(true));
    await act(() => vi.advanceTimersByTimeAsync(12 * 3600000));
    expect(mocks.check).toHaveBeenCalledOnce();
    unmount();
    await vi.advanceTimersByTimeAsync(12 * 3600000);
    expect(mocks.check).toHaveBeenCalledOnce();
  });
  it('only opens the release page for portable copies', async () => {
    mocks.check.mockResolvedValue({ update, manual: true });
    const { result } = renderHook(() => useAppUpdates(guard));
    await act(async () => result.current.open());
    await act(() => result.current.proceed());
    expect(mocks.releasePage).toHaveBeenCalledOnce();
    expect(update.download).not.toHaveBeenCalled();
    expect(update.install).not.toHaveBeenCalled();
  });
  it('never installs failed downloads and waits for explicit approval after verification', async () => {
    update.download.mockRejectedValueOnce(new Error('invalid signature'));
    const approve = vi.fn(guard).mockResolvedValueOnce(false);
    const { result } = renderHook(() => useAppUpdates(approve));
    await act(async () => result.current.open());
    await act(() => result.current.proceed());
    expect(result.current.error).toBe('updates.downloadFailed');
    expect(result.current.update).toBeNull();
    await act(() => result.current.proceed());
    expect(mocks.check).toHaveBeenCalledTimes(2);
    await act(() => result.current.proceed());
    expect(result.current.phase).toBe('ready');
    await act(() => result.current.proceed());
    expect(update.install).not.toHaveBeenCalled();
    await act(() => result.current.proceed());
    expect(update.install).toHaveBeenCalledOnce();
    expect(mocks.restart).toHaveBeenCalledOnce();
  });
});
