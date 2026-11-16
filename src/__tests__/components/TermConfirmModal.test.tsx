import { act, cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TermConfirmModal } from '../../components/TermConfirmModal';
import { renderWithProviders } from '../../test/renderWithProviders';
import i18n from '../../i18n/config';
import type { TermDifference } from '../../types/termLibrary';

const replacement: TermDifference = {
  type: 'term_replacement',
  confidence: 0.8,
  ai_term: '灯塔',
  user_term: '信标',
};

function renderDialog(difference: TermDifference = replacement) {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  const view = renderWithProviders(
    <TermConfirmModal
      visible
      original="Light the beacon"
      aiTranslation="点亮灯塔"
      userTranslation="点亮信标"
      difference={difference}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
  return { ...view, onConfirm, onCancel };
}

beforeEach(async () => {
  await i18n.changeLanguage('en-US');
});

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage('zh-CN');
});

it.each([
  ['exact_match', 'Translation change detected'],
  ['term_replacement', 'Terminology preference detected'],
  ['style_refinement', 'Style adjustment detected'],
  ['unknown', 'Change detected'],
] as const)('localizes the %s dialog at English startup', (type, title) => {
  renderDialog({ ...replacement, type, confidence: 0.3 });
  const dialog = screen.getByRole('dialog', { name: new RegExp(title) });
  expect(within(dialog).getByText('Source:')).toBeInTheDocument();
  expect(within(dialog).getByText('AI translation:')).toBeInTheDocument();
  expect(within(dialog).getByText('Your revision:')).toBeInTheDocument();
  expect(within(dialog).getByRole('button', { name: 'Apply once' })).toBeInTheDocument();
  expect(within(dialog).getByRole('button', { name: /Add to glossary/ })).toBeInTheDocument();
  expect(within(dialog).getByText('Note')).toBeInTheDocument();
  expect(dialog).not.toHaveTextContent('加入术语库');
});

it('updates an open dialog on language change and preserves review callbacks', async () => {
  const user = userEvent.setup();
  const { onConfirm } = renderDialog();
  expect(
    screen.getByRole('dialog', { name: /Terminology preference detected/ })
  ).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Apply once' }));
  expect(onConfirm).toHaveBeenLastCalledWith(false);

  await act(async () => {
    await i18n.changeLanguage('zh-CN');
  });
  const chinese = screen.getByRole('dialog', { name: /发现术语偏好/ });
  expect(within(chinese).getByText('术语对比')).toBeInTheDocument();
  expect(within(chinese).getByText('点亮信标')).toBeInTheDocument();
  await user.click(within(chinese).getByRole('button', { name: /加入术语库/ }));
  expect(onConfirm).toHaveBeenLastCalledWith(true);

  await act(async () => {
    await i18n.changeLanguage('en-US');
  });
  expect(
    screen.getByRole('dialog', { name: /Terminology preference detected/ })
  ).toBeInTheDocument();
  expect(screen.getByText('Term comparison')).toBeInTheDocument();
});
