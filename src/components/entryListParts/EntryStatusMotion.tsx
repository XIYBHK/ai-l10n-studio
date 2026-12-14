import { PureComponent, createRef, type ReactNode } from 'react';
import type { AcceptedTranslationUpdate } from '../../store/useTranslationStore';
import type { POEntry } from '../../types/tauri';
import styles from '../EntryList.module.css';
import type { ColumnType } from './VirtualizedColumn';

type Destination = Exclude<ColumnType, 'untranslated'>;
type Pace = 'single' | 'quick' | 'dense';

interface Props {
  children: ReactNode;
  documentRevision: number;
  entries: POEntry[];
  currentEntry: POEntry | null;
  acceptedUpdate: AcceptedTranslationUpdate | null;
  hasProgress: boolean;
  getEntryStatus: (entry: POEntry) => string;
  visible: ColumnType;
}

interface MotionSnapshot {
  at: number;
  moves: Map<number, Destination>;
  pace: Pace;
  viewport: HTMLElement | null;
  scrollTop: number;
  bounds?: DOMRect;
  rows: Map<number, DOMRect>;
  exit?: { node: HTMLElement; rect: DOMRect };
}

const BATCH_WINDOW_MS = 240; // Count nearby real arrivals; never hold a result.
const DENSE_COUNT = 5;
const ROW_SELECTOR = '[data-global-index]';

function forwardMove(from: string, to: string): Destination | undefined {
  if (from === 'untranslated' && to === 'needs-review') return 'needsReview';
  // A draft may have been staged and confirmed before the intermediate view painted.
  if (to === 'translated' && (from === 'needs-review' || from === 'untranslated'))
    return 'translated';
}

function inside(rect: DOMRect, clip: DOMRect, fully = false) {
  if (!rect.width || !rect.height) return false;
  return fully
    ? rect.top >= clip.top - 0.5 && rect.bottom <= clip.bottom + 0.5
    : rect.bottom > clip.top && rect.top < clip.bottom;
}

function boxStyle(rect: DOMRect, origin: DOMRect) {
  return {
    inset: 'auto',
    top: `${rect.top - origin.top}px`,
    left: `${rect.left - origin.left}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
  };
}

function snapshotRow(row: HTMLElement, materialOnly: boolean) {
  const node = row.cloneNode(!materialOnly) as HTMLElement;
  node.dataset.entryMotion = 'dissolve';
  node.inert = true;
  node.classList.add(styles.statusMotionProxy);
  if (materialOnly) node.classList.add(styles.statusMotionContour);
  for (const control of node.querySelectorAll('button, input, select, textarea, a'))
    control.remove();
  for (const element of [node, ...node.querySelectorAll('*')]) {
    for (const name of element.getAttributeNames()) {
      if (
        name.startsWith('aria-') ||
        ['id', 'role', 'title', 'tabindex', 'data-global-index'].includes(name)
      )
        element.removeAttribute(name);
    }
  }
  node.setAttribute('aria-hidden', 'true');
  return node;
}

/** Before/after layout is measured only for accepted status changes and only in the visible list. */
export class EntryStatusMotion extends PureComponent<Props, object, MotionSnapshot | null> {
  private root = createRef<HTMLDivElement>();
  private motion = window.matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)');
  private rowAnimations = new Set<Animation>();
  private lensAnimations = new Map<Destination, Animation>();
  private recent: { at: number; count: number }[] = [];
  private layer?: HTMLDivElement;
  private frame?: number;
  private follow?: { to: Destination; snapshot: MotionSnapshot };

  componentDidMount() {
    this.motion.addEventListener('change', this.handleMotionPreference);
    window.addEventListener('resize', this.clearRows);
  }

  componentWillUnmount() {
    this.motion.removeEventListener('change', this.handleMotionPreference);
    window.removeEventListener('resize', this.clearRows);
    this.clearMotion();
  }

  getSnapshotBeforeUpdate(previous: Props): MotionSnapshot | null {
    const { acceptedUpdate, entries, getEntryStatus, visible } = this.props;
    if (
      !acceptedUpdate ||
      acceptedUpdate === previous.acceptedUpdate ||
      previous.documentRevision !== this.props.documentRevision ||
      this.motion.matches ||
      !this.root.current?.animate
    )
      return null;
    const moves = new Map<number, Destination>();
    for (const index of acceptedUpdate.indices) {
      const old = previous.entries[index];
      const next = entries[index];
      if (!old || old === next || !next) continue;
      const to = forwardMove(previous.getEntryStatus(old), getEntryStatus(next));
      if (to) moves.set(index, to);
      // Each update comes from one operation with one destination; dense motion needs only its cue.
      if (moves.size >= DENSE_COUNT) break;
    }
    if (!moves.size) return null;

    const at = performance.now();
    const density = this.recent
      .filter((item) => at - item.at < BATCH_WINDOW_MS)
      .reduce((sum, item) => sum + item.count, moves.size);
    const pace = density >= DENSE_COUNT ? 'dense' : density > 1 ? 'quick' : 'single';
    const viewport = this.viewport(previous.visible);
    const snapshot: MotionSnapshot = {
      at,
      moves,
      pace,
      viewport,
      scrollTop: viewport?.scrollTop ?? 0,
      rows: new Map(),
    };
    if (!viewport || pace === 'dense' || previous.visible !== visible) return snapshot;
    const bounds = viewport.getBoundingClientRect();
    snapshot.bounds = bounds;
    for (const row of viewport.querySelectorAll<HTMLElement>(ROW_SELECTOR)) {
      const index = Number(row.dataset.globalIndex);
      const rect = row.getBoundingClientRect();
      snapshot.rows.set(index, rect);
      const to = moves.get(index);
      if (!snapshot.exit && to && to !== visible && inside(rect, bounds, true)) {
        snapshot.exit = { node: snapshotRow(row, pace === 'quick'), rect };
      }
    }
    return snapshot;
  }

  componentDidUpdate(previous: Props, _state: object, snapshot: MotionSnapshot | null) {
    const { currentEntry, getEntryStatus, visible } = this.props;
    if (previous.documentRevision !== this.props.documentRevision) {
      this.clearMotion();
      return;
    }
    if (previous.hasProgress !== this.props.hasProgress) this.clearRows();
    if (previous.visible !== visible) {
      this.clearRows();
      const follow = this.follow;
      this.follow = undefined;
      if (
        !snapshot &&
        follow?.to === visible &&
        performance.now() - follow.snapshot.at < BATCH_WINDOW_MS
      ) {
        const viewport = this.viewport(visible);
        // Let the newly mounted virtualizer measure its viewport before checking arrivals.
        this.frame = requestAnimationFrame(() => {
          this.frame = undefined;
          if (viewport && viewport === this.viewport(visible) && this.props.visible === visible)
            this.reveal(viewport, follow.snapshot);
        });
      }
    }
    if (!snapshot) return;
    this.clearRows();
    this.follow = undefined;
    this.recent = [
      ...this.recent.filter((item) => snapshot.at - item.at < BATCH_WINDOW_MS),
      { at: snapshot.at, count: snapshot.moves.size },
    ];
    for (const to of new Set(snapshot.moves.values())) this.pulse(to, snapshot.pace);
    if (snapshot.pace === 'dense') return;

    if (currentEntry && currentEntry !== previous.currentEntry) {
      const status = getEntryStatus(currentEntry);
      const to = status === 'needs-review' ? 'needsReview' : status;
      if (to !== visible) {
        if (to === 'needsReview' || to === 'translated') this.follow = { to, snapshot };
        // StatusColumns owns automatic following. Do not paint an old column over its destination.
        return;
      }
    }
    const viewport = this.viewport(visible);
    if (!viewport) return;
    this.settle(viewport, snapshot);
    this.reveal(viewport, snapshot);
  }

  private viewport(column: ColumnType) {
    return (
      this.root.current?.querySelector<HTMLElement>(`[data-entry-motion-viewport="${column}"]`) ??
      null
    );
  }

  private timing() {
    const style = getComputedStyle(this.root.current ?? document.documentElement);
    const duration = (name: string) => {
      const value = style.getPropertyValue(`--duration-${name}`).trim();
      return (parseFloat(value) || 0) * (value.endsWith('ms') ? 1 : 1000);
    };
    return {
      fast: duration('fast'),
      base: duration('base'),
      slow: duration('slow'),
      soft: style.getPropertyValue('--ease-in-out').trim() || 'ease-in-out',
      spring: style.getPropertyValue('--ease-spring').trim() || 'ease-out',
    };
  }

  private playRow(node: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions) {
    const animation = node.animate(frames, options);
    this.rowAnimations.add(animation);
    animation.onfinish = animation.oncancel = () => {
      this.rowAnimations.delete(animation);
      if (animation.id === 'entry-status-dissolve' && this.layer?.contains(node)) {
        this.layer.remove();
        this.layer = undefined;
      }
    };
  }

  private settle(viewport: HTMLElement, snapshot: MotionSnapshot) {
    const { rows, exit, bounds, pace } = snapshot;
    const nextBounds = viewport.getBoundingClientRect();
    if (
      viewport !== snapshot.viewport ||
      !bounds ||
      Math.abs(bounds.width - nextBounds.width) > 1 ||
      Math.abs(snapshot.scrollTop - viewport.scrollTop) > 1
    )
      return;
    const { fast, base, slow, soft, spring } = this.timing();
    const quick = pace === 'quick';
    if (exit && viewport.parentElement && inside(exit.rect, nextBounds, true)) {
      const parent = viewport.parentElement;
      const layer = document.createElement('div');
      layer.className = styles.statusMotionLayer;
      layer.dataset.entryMotionLayer = '';
      layer.setAttribute('aria-hidden', 'true');
      layer.inert = true;
      Object.assign(layer.style, boxStyle(nextBounds, parent.getBoundingClientRect()));
      Object.assign(exit.node.style, boxStyle(exit.rect, nextBounds), { transform: 'none' });
      layer.append(exit.node);
      parent.append(layer);
      this.layer = layer;
      this.playRow(
        exit.node,
        [
          { opacity: 1, filter: 'blur(0px)', easing: soft },
          { opacity: 0.56, filter: 'blur(.45px)', offset: 0.24, easing: spring },
          { opacity: 0, filter: 'blur(2.5px)' },
        ],
        { id: 'entry-status-dissolve', duration: quick ? fast : base * 1.16, fill: 'both' }
      );
    }
    for (const row of viewport.querySelectorAll<HTMLElement>(ROW_SELECTOR)) {
      const previous = rows.get(Number(row.dataset.globalIndex));
      if (!previous) continue;
      const rect = row.getBoundingClientRect();
      if (!inside(rect, nextBounds) && !inside(previous, bounds)) continue;
      const dy = previous.top - rect.top;
      if (Math.abs(dy) < 1) continue;
      this.playRow(row, [{ translate: `0 ${dy}px` }, { translate: '0 0' }], {
        id: 'entry-status-settle',
        duration: quick ? base : slow,
        delay: exit ? fast * (quick ? 0.06 : 0.22) : 0,
        easing: spring,
        fill: 'backwards',
      });
    }
  }

  private reveal(viewport: HTMLElement, snapshot: MotionSnapshot) {
    if (this.motion.matches) return;
    const clip = viewport.getBoundingClientRect();
    const { base, slow, spring } = this.timing();
    for (const row of viewport.querySelectorAll<HTMLElement>(ROW_SELECTOR)) {
      const index = Number(row.dataset.globalIndex);
      if (
        snapshot.moves.get(index) !== this.props.visible ||
        !inside(row.getBoundingClientRect(), clip)
      )
        continue;
      this.playRow(
        row,
        [
          { opacity: 0.45, filter: 'blur(1.1px)' },
          { opacity: 1, filter: 'none' },
        ],
        {
          id: 'entry-status-reveal',
          duration: snapshot.pace === 'quick' ? base : slow,
          easing: spring,
        }
      );
    }
  }

  private pulse(to: Destination, pace: Pace) {
    const node = this.root.current?.querySelector<HTMLElement>(`[data-entry-motion-lens="${to}"]`);
    if (!node) return;
    const old = this.lensAnimations.get(to);
    const active = old && getComputedStyle(node);
    const { fast, base, slow, soft, spring } = this.timing();
    const start = {
      opacity: active ? Number(active.opacity) : 0,
      transform: active?.transform || 'scale(.76, .66)',
      easing: soft,
    };
    old?.cancel();
    const animation = node.animate(
      [
        start,
        { opacity: 1, transform: 'scale(1, .98)', offset: 0.36, easing: spring },
        { opacity: 0, transform: 'scale(1.035, 1)' },
      ],
      {
        id: 'entry-status-lens',
        duration: pace === 'single' ? slow + fast * 0.5 : base + fast * 0.5,
        delay: old || pace !== 'single' ? 0 : fast * 0.3,
        fill: 'both',
      }
    );
    this.lensAnimations.set(to, animation);
    animation.onfinish = animation.oncancel = () => {
      if (this.lensAnimations.get(to) !== animation) return;
      this.lensAnimations.delete(to);
      animation.cancel();
    };
  }

  private clearRows = () => {
    for (const animation of this.rowAnimations) animation.cancel();
    this.rowAnimations.clear();
    this.layer?.remove();
    this.layer = undefined;
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
  };

  private clearMotion() {
    this.clearRows();
    for (const animation of this.lensAnimations.values()) animation.cancel();
    this.lensAnimations.clear();
    this.recent = [];
    this.follow = undefined;
  }

  private handleMotionPreference = () => {
    if (this.motion.matches) this.clearMotion();
  };

  render() {
    return (
      <div
        ref={this.root}
        className={styles.columnsContainer}
        onScrollCapture={(event) => {
          if (event.target === this.viewport(this.props.visible)) this.clearRows();
        }}
      >
        {this.props.children}
      </div>
    );
  }
}
