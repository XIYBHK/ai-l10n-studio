import { render } from '@testing-library/react';
import { EntryStatusMotion } from '../../components/entryListParts/EntryStatusMotion';
import type { POEntry } from '../../types/tauri';

const row: POEntry = {
  msgid: 'Source',
  msgstr: '',
  msgctxt: '',
  comments: [],
  translator_comments: '',
  occurrences: [],
  line_start: 1,
  msgid_plural: null,
  msgstr_plural: [],
  flags: [],
  obsolete: false,
  previous_msgid: null,
  previous_msgid_plural: null,
  previous_msgctxt: null,
};
const entries = Array.from({ length: 7 }, (_, index) => ({
  ...row,
  msgid: `Source ${index}`,
}));
const translated = (indices: number[]) =>
  entries.map((entry, index) =>
    indices.includes(index) ? { ...entry, msgstr: 'Translation', needsReview: true } : entry
  );

function Fixture({
  rows,
  accepted,
  revision = 1,
}: {
  rows: POEntry[];
  accepted?: number[];
  revision?: number;
}) {
  return (
    <EntryStatusMotion
      currentEntry={null}
      acceptedUpdate={accepted ? { indices: accepted } : null}
      documentRevision={revision}
      entries={rows}
      getEntryStatus={(entry) => (entry.msgstr ? 'needs-review' : 'untranslated')}
      hasProgress={false}
      visible="untranslated"
    >
      <span data-entry-motion-lens="needsReview" aria-hidden="true" />
      <div>
        <div data-entry-motion-viewport="untranslated" role="list">
          {rows.flatMap((entry, index) =>
            entry.msgstr
              ? []
              : [
                  <div key={index} data-global-index={index} role="listitem" tabIndex={0}>
                    {entry.msgid}
                  </div>,
                ]
          )}
        </div>
      </div>
    </EntryStatusMotion>
  );
}

const motion = vi.fn(function (_frames, options: KeyframeAnimationOptions) {
  return { id: options.id, cancel: vi.fn() };
});
const originalAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate');

beforeEach(() => {
  motion.mockClear();
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: motion });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    if (!this.matches('[data-global-index]')) return new DOMRect(0, 0, 300, 580);
    const siblings = Array.from(this.parentElement!.children);
    return new DOMRect(0, siblings.indexOf(this) * 80, 300, 76);
  });
});

afterEach(() => {
  if (originalAnimate) Object.defineProperty(HTMLElement.prototype, 'animate', originalAnimate);
  else Reflect.deleteProperty(HTMLElement.prototype, 'animate');
});

const effects = () => motion.mock.calls.map(([, options]) => options.id);

it('removes a single real row immediately and leaves only a local noninteractive snapshot', () => {
  const { container, rerender } = render(<Fixture rows={entries} />);
  rerender(<Fixture rows={translated([1])} accepted={[1]} />);
  expect(container.querySelector('[data-global-index="1"]')).toBeNull();
  const ghost = container.querySelector<HTMLElement>('[data-entry-motion="dissolve"]');
  expect(ghost).toHaveAttribute('aria-hidden', 'true');
  expect(ghost).not.toHaveAttribute('role');
  expect(ghost).not.toHaveAttribute('tabindex');
  expect(ghost?.textContent).toBe('Source 1');
  expect(ghost?.style.top).toBe('80px');
  expect(effects()).toEqual(
    expect.arrayContaining(['entry-status-dissolve', 'entry-status-settle', 'entry-status-lens'])
  );
});

it('keeps one text-free surface for a small batch, and only acknowledges dense moves', () => {
  const { container, rerender } = render(<Fixture rows={entries} />);
  rerender(<Fixture rows={translated([0, 1])} accepted={[0, 1]} />);
  const ghosts = container.querySelectorAll('[data-entry-motion="dissolve"]');
  expect(ghosts).toHaveLength(1);
  expect(ghosts[0]).toBeEmptyDOMElement();
  motion.mockClear();
  rerender(<Fixture rows={translated([0, 1, 2, 3, 4])} accepted={[2, 3, 4]} />);
  expect(effects()).toEqual(['entry-status-lens']);
  expect(container.querySelector('[data-entry-motion-layer]')).toBeNull();
});

it('does not decorate unrelated updates, no-ops, or a replacement document', () => {
  const { rerender } = render(<Fixture rows={entries} />);
  rerender(<Fixture rows={translated([0])} />);
  rerender(<Fixture rows={translated([0])} accepted={[0]} />);
  rerender(<Fixture rows={translated([0, 1])} accepted={[1]} revision={2} />);
  expect(effects()).toEqual([]);
});
