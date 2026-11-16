import userEvent from '@testing-library/user-event';
import { screen, waitFor, within } from '@testing-library/react';
import { renderWithProviders } from '../../test/renderWithProviders';
import { AIWorkspace } from '../../components/AIWorkspace';
import { useSessionStore } from '../../store/useSessionStore';
import { useStatsStore } from '../../store/useStatsStore';
import type { TranslationStats } from '../../types/tauri';
import i18n from '../../i18n/config';

vi.mock('../../hooks/useConfig', () => ({
  useActiveAIConfig: () => ({ activeAIConfig: null }),
}));

const stats = (overrides: Partial<TranslationStats> = {}): TranslationStats => ({
  total: 0,
  tm_hits: 0,
  deduplicated: 0,
  ai_translated: 0,
  tm_learned: 0,
  token_stats: {
    input_tokens: 0,
    output_tokens: 0,
    total_tokens: 0,
    cost: 0,
    unpriced_requests: 0,
  },
  ...overrides,
});

describe('translation activity', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('zh-CN');
    useSessionStore.getState().resetSessionStats();
    useStatsStore.getState().resetCumulativeStats();
  });

  it('shows raw processing counts, explains the scope and folds all-time totals', async () => {
    const user = userEvent.setup();
    const records = stats({ total: 28, ai_translated: 27, tm_hits: 1 });
    useSessionStore.getState().setSessionStats(records);
    useStatsStore.getState().updateCumulativeStats(records);
    renderWithProviders(<AIWorkspace isTranslating={false} />);
    const current = screen.getByRole('region', { name: '当前文件 · 处理记录' });
    const aiCard = within(current).getByText('AI 翻译').parentElement!;
    expect(within(aiCard).getByText('27')).toBeInTheDocument();
    expect(current.textContent).not.toContain('96.4%');
    expect(within(current).getByText(/从打开文件起累计/)).toBeInTheDocument();
    expect(screen.queryByText(/包含此前文件的处理记录/)).not.toBeInTheDocument();
    await user.click(screen.getByText('历史累计'));
    await waitFor(() => expect(screen.getByText(/包含此前文件的处理记录/)).toBeVisible());
  });

  it('keeps billed usage visible even when a request yields no translated entries', () => {
    useSessionStore.getState().setSessionStats(
      stats({
        token_stats: {
          input_tokens: 2003,
          output_tokens: 3414,
          total_tokens: 5417,
          cost: 0,
          unpriced_requests: 4,
        },
      })
    );
    renderWithProviders(<AIWorkspace isTranslating={false} />);
    expect(screen.getByText('2,003')).toBeInTheDocument();
    expect(screen.getByText('5,417')).toBeInTheDocument();
    expect(screen.getByText('4 次请求缺少价格')).toBeInTheDocument();
    expect(screen.queryByText(/US\$0/)).not.toBeInTheDocument();
    expect(screen.queryByText('准备好开始了')).not.toBeInTheDocument();
  });

  it('shows duplicate-only reuse and keeps learning separate from generated translations', () => {
    useSessionStore.getState().setSessionStats(stats({ deduplicated: 3 }));
    renderWithProviders(<AIWorkspace isTranslating={false} />);
    const current = screen.getByRole('region', { name: '当前文件 · 处理记录' });
    const reuse = within(current).getByText('重复复用').parentElement!;
    expect(within(reuse).getByText('3')).toBeInTheDocument();
    const learning = within(current).getByText('确认入库').parentElement!;
    expect(within(learning).getByText('0')).toBeInTheDocument();
  });

  it.each([0, 1, 2])('uses the correct English unit for %s processing results', async (count) => {
    await i18n.changeLanguage('en-US');
    const user = userEvent.setup();
    const records = stats({
      ai_translated: count,
      tm_learned: count,
      token_stats: { ...stats().token_stats, input_tokens: 1 },
    });
    useSessionStore.getState().setSessionStats(records);
    useStatsStore.getState().updateCumulativeStats(records);
    const view = renderWithProviders(<AIWorkspace isTranslating={false} />);
    const current = screen.getByRole('region', { name: 'Current file · Activity' });
    const learning = within(current).getByText('Added to memory').parentElement!;
    expect(within(learning).getByText(count === 1 ? 'item' : 'items')).toBeInTheDocument();
    expect(screen.getByText(`${count} ${count === 1 ? 'item' : 'items'}`)).toBeInTheDocument();
    await user.click(screen.getByText('All-time activity'));
    const cards = screen.getAllByText('Added to memory');
    const historyLearning = cards[cards.length - 1].parentElement!;
    expect(within(historyLearning).getByText(count === 1 ? 'item' : 'items')).toBeInTheDocument();
    view.unmount();
    await i18n.changeLanguage('zh-CN');
  });
  it('opens the compact assistant without making it modal or capturing background focus', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <>
        <textarea aria-label="Background document" />
        <AIWorkspace isTranslating={false} compact open />
      </>
    );
    const drawer = await screen.findByRole('dialog');
    expect(drawer).toHaveAttribute('aria-modal', 'false');
    expect(document.querySelector('.ant-drawer-mask')).toBeNull();
    const editor = screen.getByRole('textbox', { name: 'Background document' });
    await user.type(editor, 'Editing with assistant open');
    expect(editor).toHaveFocus();
    expect(editor).toHaveValue('Editing with assistant open');
  });
});
