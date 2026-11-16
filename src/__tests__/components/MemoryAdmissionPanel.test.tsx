import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from 'antd';
import { MemoryAdmissionPanel } from '../../components/MemoryAdmissionPanel';
import { renderWithProviders } from '../../test/renderWithProviders';
import { isMemoryCandidatePhrase } from '../../utils/memoryAdmission';

const candidates = [
  {
    entryIndex: 1,
    source: 'Open menu',
    translation: '打开菜单',
    context: 'menu',
    language: 'zh_CN',
    entryVersion: 1,
  },
  {
    entryIndex: 2,
    source: 'Save file',
    translation: '保存文件',
    context: null,
    language: 'zh-CN',
    entryVersion: 2,
  },
];

function renderPanel(props: Partial<React.ComponentProps<typeof MemoryAdmissionPanel>> = {}) {
  return renderWithProviders(
    <App>
      <MemoryAdmissionPanel
        candidates={candidates}
        onConfirm={vi.fn().mockResolvedValue(undefined)}
        onCancel={vi.fn()}
        {...props}
      />
    </App>
  );
}

it('cancels without confirming candidates', async () => {
  const user = userEvent.setup();
  const onConfirm = vi.fn().mockResolvedValue(undefined);
  const onCancel = vi.fn();
  renderPanel({ onConfirm, onCancel });
  await user.click(screen.getByRole('button', { name: /暂不入库|not now/i }));
  expect(onCancel).toHaveBeenCalledOnce();
  expect(onConfirm).not.toHaveBeenCalled();
});

it('confirms only the selected subset', async () => {
  const user = userEvent.setup();
  const onConfirm = vi.fn().mockResolvedValue(undefined);
  renderPanel({ onConfirm });
  const checkboxes = screen.getAllByRole('checkbox');
  await user.click(checkboxes[1]);
  await user.click(screen.getByRole('button', { name: /确认.*入库|confirm.*learn/i }));
  await waitFor(() => expect(onConfirm).toHaveBeenCalledWith([2]));
});

it('keeps the panel and selection after a failed confirmation', async () => {
  const user = userEvent.setup();
  const onConfirm = vi.fn().mockRejectedValue(new Error('failed'));
  renderPanel({ onConfirm });
  await user.click(screen.getByRole('button', { name: /确认.*入库|confirm.*learn/i }));
  await waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
  expect(screen.getByText('Open menu')).toBeInTheDocument();
  expect(screen.getAllByRole('checkbox')[1]).toBeChecked();
});

it('preserves the selected subset when a stale candidate is removed', async () => {
  const user = userEvent.setup();
  const onConfirm = vi.fn().mockResolvedValue(undefined);
  const onCancel = vi.fn();
  const { rerender } = renderPanel({ onConfirm, onCancel });
  await user.click(screen.getAllByRole('checkbox')[2]);
  rerender(
    <App>
      <MemoryAdmissionPanel
        candidates={[candidates[1]]}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    </App>
  );
  await waitFor(() => expect(screen.getAllByRole('checkbox')[1]).not.toBeChecked());
  expect(screen.getByRole('button', { name: /确认.*入库|confirm.*learn/i })).toBeDisabled();
});

it('retains selection across pages when there are many candidates', async () => {
  const user = userEvent.setup();
  const onConfirm = vi.fn().mockResolvedValue(undefined);
  const manyCandidates = Array.from({ length: 6 }, (_, index) => ({
    ...candidates[0],
    entryIndex: index,
    source: `Phrase ${index}`,
  }));
  renderPanel({ candidates: manyCandidates, onConfirm });
  expect(screen.queryByText('Phrase 5')).not.toBeInTheDocument();
  await user.click(screen.getAllByRole('checkbox')[1]);
  await user.click(screen.getByTitle('Next Page'));
  expect(screen.getByText('Phrase 5')).toBeInTheDocument();
  expect(screen.getAllByRole('checkbox')[1]).toBeChecked();
  await user.click(screen.getByRole('button', { name: /确认.*入库|confirm.*learn/i }));
  await waitFor(() =>
    expect(onConfirm).toHaveBeenCalledWith(Array.from({ length: 5 }, (_, index) => index + 1))
  );
});

it('disables confirmation when no candidate is selected', async () => {
  const user = userEvent.setup();
  renderPanel({ candidates: [] });
  expect(screen.getByRole('button', { name: /确认.*入库|confirm.*learn/i })).toBeDisabled();
  expect(screen.getByText(/暂无|empty/i)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: /暂不入库|not now/i }));
});

it('leaves background editing available and selects new arrivals without restoring unchecked rows', async () => {
  const user = userEvent.setup();
  const onConfirm = vi.fn().mockResolvedValue(undefined);
  const onCancel = vi.fn();
  const renderWorkspace = (items: typeof candidates) => (
    <App>
      <textarea aria-label="Document editor" />
      <MemoryAdmissionPanel candidates={items} onConfirm={onConfirm} onCancel={onCancel} />
    </App>
  );
  const { rerender } = renderWithProviders(renderWorkspace(candidates));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await user.click(screen.getAllByRole('checkbox')[1]);
  const editor = screen.getByRole('textbox', { name: 'Document editor' });
  await user.type(editor, 'Continue my work');
  expect(editor).toHaveFocus();
  expect(editor).toHaveValue('Continue my work');
  rerender(renderWorkspace([...candidates, { ...candidates[0], entryIndex: 3, source: 'Close' }]));
  await waitFor(() => expect(screen.getAllByRole('checkbox')).toHaveLength(4));
  expect(screen.getAllByRole('checkbox')[1]).not.toBeChecked();
  expect(screen.getAllByRole('checkbox')[3]).toBeChecked();
  expect(editor).toHaveFocus();
  await user.click(screen.getByRole('button', { name: /确认.*入库|confirm.*learn/i }));
  await waitFor(() => expect(onConfirm).toHaveBeenCalledWith([2, 3]));
});

describe('isMemoryCandidatePhrase', () => {
  it.each([
    ['Open menu', true],
    ['one two three four five', true],
    ['one two three four five six', false],
    ['line\nbreak', false],
    ['Save {name}', false],
    ['Open <b>menu</b>', false],
    ['Save file.', false],
    ['Whether to save', false],
    [' how to save', false],
    ['Save file. ', false],
    ['短'.repeat(12), false],
  ])('%s => %s', (source, expected) => {
    expect(isMemoryCandidatePhrase(source)).toBe(expected);
  });
});
