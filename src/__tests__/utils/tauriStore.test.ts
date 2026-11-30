import { TauriStore } from '../../store/tauriStore';
import { useSessionStore } from '../../store/useSessionStore';
import { loadStats, useStatsStore } from '../../store/useStatsStore';
import type { TranslationStats } from '../../types/tauri';

const mocks = vi.hoisted(() => ({ load: vi.fn(), runtime: vi.fn(() => true), path: vi.fn() }));
vi.mock('../../services/configCommands', () => ({
  configCommands: { getSettingsPath: mocks.path },
}));
vi.mock('@tauri-apps/api/core', () => ({ isTauri: mocks.runtime }));
vi.mock('@tauri-apps/plugin-store', () => ({ Store: { load: mocks.load } }));

const initialStats: TranslationStats = {
  total: 8,
  tm_hits: 1,
  deduplicated: 2,
  ai_translated: 5,
  tm_learned: 3,
  token_stats: {
    input_tokens: 110,
    output_tokens: 35,
    total_tokens: 145,
    cost: 0.5,
    unpriced_requests: 2,
  },
};
const delta: TranslationStats = {
  total: 6,
  tm_hits: 3,
  deduplicated: 1,
  ai_translated: 2,
  tm_learned: 4,
  token_stats: {
    input_tokens: 75,
    output_tokens: 15,
    total_tokens: 90,
    cost: 0.25,
    unpriced_requests: 1,
  },
};
const combinedStats: TranslationStats = {
  total: 14,
  tm_hits: 4,
  deduplicated: 3,
  ai_translated: 7,
  tm_learned: 7,
  token_stats: {
    input_tokens: 185,
    output_tokens: 50,
    total_tokens: 235,
    cost: 0.75,
    unpriced_requests: 3,
  },
};

it('adds entry, token, cost and unpriced-request deltas to the session', () => {
  useSessionStore.getState().setSessionStats(structuredClone(initialStats));
  const previous = useSessionStore.getState().sessionStats;
  useSessionStore.getState().updateSessionStats(delta);
  expect(useSessionStore.getState().sessionStats).toEqual(combinedStats);
  expect(previous).toEqual(initialStats);
  useSessionStore.getState().resetSessionStats();
  expect(useSessionStore.getState().sessionStats.total).toBe(0);
  expect(useSessionStore.getState().sessionStats.token_stats.unpriced_requests).toBe(0);
});

describe('Tauri 2 persistence and write order', () => {
  let disk: Map<string, unknown>;
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.path.mockResolvedValue('F:/isolated/.config/com.potranslator.gui/app-settings.json');
    disk = new Map();
    mocks.load.mockImplementation(async () => ({
      get: async (key: string) => disk.get(key),
      set: async (key: string, value: unknown) => {
        disk.set(key, value);
      },
      save: async () => {},
    }));
  });

  it('uses the native store without a Tauri v1 global and restores saved preferences', async () => {
    const first = new TauriStore();
    await first.setTheme('dark');
    const restarted = new TauriStore();
    expect(await restarted.getTheme()).toBe('dark');
    expect(mocks.runtime).toHaveBeenCalled();
    expect(mocks.load).toHaveBeenCalledTimes(2);
    expect(mocks.load).toHaveBeenCalledWith(
      'F:/isolated/.config/com.potranslator.gui/app-settings.json'
    );
  });

  it('serializes concurrent statistic updates and retains unknown cost provenance', async () => {
    let release!: () => void;
    let firstWrite = true;
    const save = vi.fn(async (key: string, value: unknown) => {
      if (firstWrite) {
        firstWrite = false;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      disk.set(key, value);
    });
    mocks.load.mockResolvedValue({
      get: async (key: string) => disk.get(key),
      set: save,
      save: async () => {},
    });
    const store = new TauriStore();
    const first = store.updateCumulativeStats({ totalTranslated: 1, unpricedRequests: 1 });
    const second = store.updateCumulativeStats({ totalTranslated: 2, unpricedRequests: 2 });
    while (!release) await Promise.resolve();
    expect(save).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([first, second]);
    expect((await store.getCumulativeStats()).totalTranslated).toBe(2);
    expect((await store.getCumulativeStats()).unpricedRequests).toBe(2);
  });

  it('fills missing counters in older flat statistics without discarding saved values', async () => {
    const legacy = {
      totalTranslated: 12,
      totalTokens: 600,
      totalCost: 1.25,
      tmHits: 4,
      sessionCount: 2,
      lastUpdated: 123,
    };
    disk.set('cumulativeStats', legacy);
    const store = new TauriStore();
    expect(await store.getCumulativeStats()).toEqual({
      ...legacy,
      unpricedRequests: 0,
      deduplicated: 0,
      aiTranslated: 0,
      tmLearned: 0,
      inputTokens: 0,
      outputTokens: 0,
    });
    expect(disk.get('cumulativeStats')).toBe(legacy);

    await store.updateCumulativeStats({ unpricedRequests: 1 });
    expect(await new TauriStore().getCumulativeStats()).toMatchObject({
      ...legacy,
      lastUpdated: expect.any(Number),
      unpricedRequests: 1,
    });
  });

  it('persists the newest cumulative snapshot in the same flat format and loads it back', async () => {
    useStatsStore.getState().setCumulativeStats(initialStats);
    useStatsStore.getState().updateCumulativeStats(delta);
    expect(useStatsStore.getState().cumulativeStats).toEqual(combinedStats);
    await vi.waitFor(() =>
      expect(disk.get('cumulativeStats')).toEqual({
        totalTranslated: 14,
        tmHits: 4,
        deduplicated: 3,
        aiTranslated: 7,
        tmLearned: 7,
        totalTokens: 235,
        inputTokens: 185,
        outputTokens: 50,
        totalCost: 0.75,
        unpricedRequests: 3,
        sessionCount: 1,
        lastUpdated: expect.any(Number),
      })
    );

    useStatsStore.setState({ cumulativeStats: initialStats });
    await loadStats();
    expect(useStatsStore.getState().cumulativeStats).toEqual(combinedStats);

    useStatsStore.getState().resetCumulativeStats();
    await vi.waitFor(() =>
      expect(disk.get('cumulativeStats')).toEqual({
        totalTranslated: 0,
        tmHits: 0,
        deduplicated: 0,
        aiTranslated: 0,
        tmLearned: 0,
        totalTokens: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalCost: 0,
        unpricedRequests: 0,
        sessionCount: 0,
        lastUpdated: expect.any(Number),
      })
    );
  });

  it('can retry initialization after a transient native store failure', async () => {
    mocks.load.mockRejectedValueOnce(new Error('temporary storage failure'));
    const store = new TauriStore();
    await expect(store.init()).rejects.toThrow('temporary storage failure');
    await store.setTheme('dark');
    expect(await store.getTheme()).toBe('dark');
  });
});
