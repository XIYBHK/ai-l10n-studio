import { getCurrentWindow } from '@tauri-apps/api/window';
import { invoke } from './apiClient';
import { createModuleLogger } from '../utils/logger';

const log = createModuleLogger('WindowSnap');
const plugin = 'plugin:window-integration';

export function attachWindowSnap(button: HTMLButtonElement) {
  const appWindow = getCurrentWindow();
  let active = true;
  let pressed = false;
  let installed = false;
  const cleanups: Array<() => void> = [];

  async function listen(event: string, update: (value: boolean) => void) {
    const off = await appWindow.listen<boolean>(plugin + ':' + event, ({ payload }) => {
      if (active) update(payload);
    });
    if (active) cleanups.push(off);
    else off();
  }

  async function install() {
    await Promise.all([
      listen('snap-hover', (hover) => {
        button.toggleAttribute('data-hover', hover);
        if (!hover) {
          pressed = false;
          button.removeAttribute('data-pressed');
        }
      }),
      listen('snap-press', (down) => {
        button.toggleAttribute('data-pressed', down);
        if (pressed && !down) button.click();
        pressed = down;
      }),
    ]);
    if (!active) return;
    // The native hit-test layer uses physical client pixels and follows resize and DPI changes.
    const rect = button.getBoundingClientRect();
    const pixels = (value: number) => Math.round(value * window.devicePixelRatio);
    if (!rect.width || !rect.height) return;
    installed = true;
    await invoke<void>(
      plugin + '|update_snap_geometry',
      {
        x: pixels(rect.left),
        y: pixels(rect.top),
        width: pixels(rect.width),
        height: pixels(rect.height),
        titlebarHeight: pixels(rect.bottom) + 1,
        controlBandWidth: pixels(window.innerWidth - rect.left + rect.width),
      },
      { silent: true }
    );
  }

  void install().catch((error) => log.warn('Native snap layout unavailable', error));
  return () => {
    active = false;
    for (const off of cleanups) off();
    if (installed) {
      void invoke<void>(plugin + '|clear_snap_geometry', {}, { silent: true }).catch((error) =>
        log.warn('Snap cleanup failed', error)
      );
    }
  };
}
