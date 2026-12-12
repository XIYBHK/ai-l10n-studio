const path = require('node:path');
const { spawnSync } = require('node:child_process');
const appTitle = require('../../src-tauri/tauri.conf.json').app.windows[0].title;

function nativeWindow(action, title = appTitle, fixture, point) {
  const result = spawnSync(
    'pwsh.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-File',
      path.join(__dirname, 'native-window.ps1'),
      '-ExecutablePath',
      fixture?.appPath ?? process.env.TAURI_APP_PATH,
      '-ExpectedOwner',
      fixture?.token ?? process.env.TAURI_E2E_OWNER,
      '-Action',
      action,
      '-WindowTitle',
      title,
      ...(point ? ['-X', String(point.x), '-Y', String(point.y)] : []),
      ...(fixture ? ['-TemporaryFixture'] : []),
    ],
    { encoding: 'utf8', shell: false, windowsHide: true }
  );
  if (result.error || result.status !== 0) {
    throw result.error || new Error('Native window probe failed: ' + result.stderr);
  }
  return JSON.parse(result.stdout.trim());
}

module.exports = { nativeWindow };
