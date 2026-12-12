'use strict';

const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { createIsolatedApp, cleanupIsolatedApp } = require('./app-fixture.cjs');

async function availablePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve()))
  );
  return port;
}

function portIsOpen(port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    socket.setTimeout(500);
    const finish = (connected) => {
      socket.destroy();
      resolve(connected);
    };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.once('timeout', () => finish(false));
  });
}

function loadChromium() {
  const localModule = process.env.TAURI_DESKTOP_PLAYWRIGHT_MODULE;
  try {
    return require(localModule ? path.resolve(localModule) : '../cdp/node_modules/playwright-core')
      .chromium;
  } catch (cause) {
    throw new Error(
      'Install Playwright with npm ci --prefix e2e-tests/cdp or set TAURI_DESKTOP_PLAYWRIGHT_MODULE.',
      { cause }
    );
  }
}

function createDesktopRuntime() {
  assert.equal(process.platform, 'win32', 'Desktop CDP acceptance requires Windows and WebView2');
  const chromium = loadChromium();
  const source = path.resolve(__dirname, '../../src-tauri/target/release/po-translator-gui.exe');
  assert.ok(fs.existsSync(source), 'Build the release binary first with npm run test:e2e:build');
  // The PowerShell guards use GetTempPath(), which checks TMP before TEMP.
  const fixture = createIsolatedApp(source, process.env.TMP || os.tmpdir());
  const home = path.join(fixture.directory, '.config', 'com.potranslator.gui');
  const profile = path.join(fixture.directory, 'webview');
  const userProfile = path.join(fixture.directory, 'profile');
  const appData = path.join(userProfile, 'AppData');
  let app;
  let browser;
  let page;
  let port;
  let ownsCdp = false;
  let hostedPolicy = false;
  let startupError;
  let output = '';

  const inspectProcesses = (action) =>
    JSON.parse(
      execFileSync(
        'pwsh.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-File',
          path.join(__dirname, 'desktop-processes.ps1'),
          '-Directory',
          fixture.directory,
          '-Owner',
          fixture.token,
          '-Action',
          action,
          '-Port',
          String(port || 0),
        ],
        { encoding: 'utf8', windowsHide: true, timeout: 10000 }
      )
    );

  async function findEndpoint() {
    for (let i = 0; i < 125; i++) {
      if (startupError || app.exitCode !== null)
        throw startupError || new Error(`Tauri exited at startup: ${app.exitCode}\n${output}`);
      if (await portIsOpen(port)) {
        inspectProcesses('port');
        ownsCdp = true;
        return 'http://127.0.0.1:' + port;
      }
      await delay(200);
    }
    throw new Error(
      `WebView2 did not listen on 127.0.0.1:${port} for the isolated CDP session\n${output}`
    );
  }

  return {
    fixture,
    home,
    get page() {
      return page;
    },
    async start() {
      port = await availablePort();
      const env = Object.fromEntries(
        [
          'SystemRoot',
          'SystemDrive',
          'PATH',
          'ComSpec',
          'ProgramFiles',
          'ProgramFiles(x86)',
          'ProgramData',
        ]
          .filter((name) => process.env[name])
          .map((name) => [name, process.env[name]])
      );
      Object.assign(env, {
        // Chromium resolves the default profile via the Windows Local AppData known folder.
        APPDATA: path.join(appData, 'Roaming'),
        LOCALAPPDATA: path.join(appData, 'Local'),
        USERPROFILE: userProfile,
        TEMP: path.join(fixture.directory, 'temp'),
        TMP: path.join(fixture.directory, 'temp'),
        WEBVIEW2_USER_DATA_FOLDER: profile,
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1 --disable-background-networking --no-proxy-server`,
      });
      for (const folder of [env.APPDATA, env.LOCALAPPDATA, env.USERPROFILE, env.TEMP, profile])
        fs.mkdirSync(folder, { recursive: true });
      if (process.env.TAURI_DESKTOP_HOSTED_POLICIES === '1') {
        hostedPolicy = inspectProcesses('policy-start');
      }
      app = spawn(fixture.appPath, [], {
        cwd: fixture.directory,
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      app.once('error', (error) => {
        startupError = error;
      });
      for (const stream of [app.stdout, app.stderr])
        stream.on('data', (chunk) => {
          output = (output + chunk).slice(-3000);
        });
      const cdp = await findEndpoint();
      browser = await chromium.connectOverCDP(cdp, { timeout: 15000 });
      const context = browser.contexts()[0];
      assert.ok(context, 'The isolated WebView2 context must exist');
      context.setDefaultTimeout(15000);
      // CDP can attach after navigation or while WebView2 still has a blank target.
      const deadline = Date.now() + 15000;
      do {
        page = context
          .pages()
          .find((candidate) => candidate.url().startsWith('http://tauri.localhost/'));
        if (page) break;
        if (app.exitCode !== null)
          throw new Error(`Tauri exited at startup: ${app.exitCode}\n${output}`);
        await delay(100);
      } while (Date.now() < deadline);
      assert.ok(
        page,
        `Missing Tauri page. WebView2 targets: ${context.pages().map((p) => p.url())}`
      );
      await page.getByTestId('app-shell').waitFor();
      const preferencePath = await page.evaluate(() =>
        window.__TAURI_INTERNALS__.invoke('get_app_settings_path')
      );
      assert.equal(
        fs.realpathSync.native(path.dirname(preferencePath)).toLowerCase(),
        fs.realpathSync.native(home).toLowerCase(),
        'The running app must resolve preferences to the portable fixture'
      );
      return page;
    },
    async waitForExit() {
      if (app.exitCode === null && !app.signalCode) {
        await once(app, 'exit', { signal: AbortSignal.timeout(8000) });
      }
      assert.equal(app.exitCode, 0, 'The app must exit cleanly through its native close path');
    },
    async close() {
      try {
        await browser?.close();
      } finally {
        try {
          if (app?.pid && app.exitCode === null && !app.signalCode) app.kill();
          if (app?.pid) inspectProcesses('stop');
          let remaining;
          for (let i = 0; i < 10; i++) {
            remaining = inspectProcesses('probe');
            if (!remaining.length) break;
            await delay(200);
          }
          assert.deepEqual(remaining, [], 'Owned Tauri/WebView2 processes still running');
          if (ownsCdp) assert.equal(await portIsOpen(port), false, 'CDP port still listening');
        } finally {
          if (hostedPolicy) inspectProcesses('policy-stop');
        }
        cleanupIsolatedApp(fixture);
        assert.equal(
          fs.existsSync(fixture.directory),
          false,
          'Isolated temp directory still exists'
        );
      }
    },
  };
}

module.exports = { createDesktopRuntime };
