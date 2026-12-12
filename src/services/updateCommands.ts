import { check } from '@tauri-apps/plugin-updater';
import { invoke } from './apiClient';

export const updateCommands = {
  async check() {
    const target = await invoke<string | null>('get_update_target', {}, { silent: true });
    const update = await check({ target: target ?? undefined, timeout: 15000 });
    return { update, manual: !target };
  },
  releasePage: () => invoke<void>('open_release_page', {}, { silent: true }),
  restart: () => invoke<void>('restart_after_update', {}, { silent: true }),
};
