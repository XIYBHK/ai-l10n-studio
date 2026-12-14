import { useState } from 'react';
import { ConfigProvider } from 'antd';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import DeliveryCheckDialog from '../../components/DeliveryCheckDialog';
import i18n from '../../i18n/config';
import { useTranslationStore } from '../../store/useTranslationStore';
import { renderWithProviders } from '../../test/renderWithProviders';
import type { POEntry } from '../../types/tauri';
import { checkDelivery } from '../../utils/deliveryCheck';

function entry(fields: Partial<POEntry> = {}): POEntry {
  return {
    msgid: 'Open chest',
    msgstr: '打开宝箱',
    line_start: 10,
    msgctxt: '',
    msgid_plural: null,
    msgstr_plural: [],
    comments: [],
    translator_comments: '',
    flags: [],
    occurrences: [],
    obsolete: false,
    previous_msgid: null,
    previous_msgid_plural: null,
    previous_msgctxt: null,
    ...fields,
  };
}

function setup(entries: POEntry[]) {
  useTranslationStore.getState().setDocument(
    {
      header: null,
      metadata: { Language: 'fr', 'Plural-Forms': 'nplurals=2; plural=n>1;' },
      metadata_is_fuzzy: false,
      entries,
    },
    '/fixture/example.po'
  );
  const onSaveAs = vi.fn<(draft: boolean) => Promise<boolean>>().mockResolvedValue(true);
  const onSelectEntry = vi.fn();
  function Harness() {
    const [open, setOpen] = useState(true);
    return (
      <ConfigProvider theme={{ token: { motion: false } }}>
        <DeliveryCheckDialog
          open={open}
          onClose={() => setOpen(false)}
          afterClose={() => undefined}
          onSelectEntry={onSelectEntry}
          onSaveAs={onSaveAs}
        />
      </ConfigProvider>
    );
  }
  renderWithProviders(<Harness />);
  return { user: userEvent.setup(), onSaveAs, onSelectEntry };
}

beforeEach(async () => {
  useTranslationStore.getState().reset();
  await i18n.changeLanguage('zh-CN');
});

it('reports incomplete plurals and draft repairs using the actual current translation slots', () => {
  const entries = [
    entry({ msgid: '', msgstr: 'Header' }),
    entry({ obsolete: true, msgid: 'Archived {0}', msgstr: '' }),
    entry({ msgid: 'Read {0} note', msgid_plural: 'Read {0} notes', msgstr_plural: ['读笔记'] }),
  ];
  const metadata = { 'Plural-Forms': 'nplurals=2; plural=n>1;' };
  const missing = checkDelivery(entries, metadata, {});
  expect(missing.total).toBe(1);
  expect(missing.groups.untranslated.map(({ index }) => index)).toEqual([2]);
  expect(missing.groups.qa.map(({ index }) => index)).toEqual([2]);
  const fixed = checkDelivery(entries, metadata, {
    '2:0': { entryIndex: 2, pluralIndex: 0, value: '读 {0} 篇笔记' },
    '2:1': { entryIndex: 2, pluralIndex: 1, value: '读 {0} 篇笔记' },
  });
  expect(fixed.groups.untranslated).toHaveLength(0);
  expect(fixed.groups.qa).toHaveLength(0);
  expect(fixed.groups.needsReview.map(({ index }) => index)).toEqual([2]);
  expect(fixed.ready).toBe(false);
  expect(checkDelivery(entries.slice(0, 2), metadata, {}).ready).toBe(false);
});

it('shows missing, pending and structural issues independently and jumps to a selected entry', async () => {
  const { user, onSelectEntry, onSaveAs } = setup([
    entry({ msgid: 'First pending', flags: ['fuzzy'] }),
    entry({ msgid: 'Missing target', msgstr: '' }),
    entry({ msgid: 'Press {Key}', msgstr: '按下', line_start: 34 }),
  ]);
  const dialog = within(await screen.findByRole('dialog', { name: '交付检查' }));
  for (const label of ['未译：1', '待审：1', '结构与格式异常：1']) {
    expect(dialog.getByText(label)).toBeInTheDocument();
  }
  expect(dialog.queryByText('当前译文检查通过')).not.toBeInTheDocument();
  expect(dialog.getByRole('button', { name: '另存为草稿…' })).toBeEnabled();
  await user.click(dialog.getByRole('button', { name: /Press \{Key\}/ }));
  expect(onSelectEntry).toHaveBeenCalledWith(2);
  expect(onSaveAs).not.toHaveBeenCalled();
});

it('requests a draft-only copy for a report with pending review', async () => {
  const { user, onSaveAs } = setup([entry({ flags: ['fuzzy'] })]);
  const dialog = within(await screen.findByRole('dialog', { name: '交付检查' }));
  await user.click(dialog.getByRole('button', { name: '另存为草稿…' }));
  expect(onSaveAs).toHaveBeenCalledExactlyOnceWith(true);
});

it('offers a checked copy only after all issues are clear and leaves the dialog on canceled Save As', async () => {
  const { user, onSaveAs } = setup([entry()]);
  onSaveAs.mockResolvedValueOnce(false);
  const dialog = within(await screen.findByRole('dialog', { name: '交付检查' }));
  expect(dialog.getByText('当前译文检查通过')).toBeInTheDocument();
  expect(dialog.getByText(/导入验证/)).toBeInTheDocument();
  await user.click(dialog.getByRole('button', { name: '另存为副本…' }));
  expect(dialog.getByText('当前译文检查通过')).toBeInTheDocument();
  expect(onSaveAs).toHaveBeenCalledExactlyOnceWith(false);
});
