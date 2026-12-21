import test from 'node:test';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import AdmZip from 'adm-zip';
import { createPortable, resolveArch } from './portable.js';
import { analyze } from './check-unused-i18n.js';
import { releaseVersion, verifyInventory } from './release-assets.js';
import { targets, verifySignature } from './sign-updates.js';
import appFixture from '../e2e-tests/scripts/app-fixture.cjs';

const { createIsolatedApp, cleanupIsolatedApp } = appFixture;

test('Windows setup translations cover the installer languages and every interactive state', () => {
  const installer = new URL('../src-tauri/installer/', import.meta.url);
  const { nsis } = JSON.parse(fs.readFileSync(new URL('../tauri.conf.json', installer))).bundle
    .windows;
  const [headers, ...rows] = fs
    .readFileSync(new URL('strings.tsv', installer), 'utf8')
    .trimEnd()
    .split(/\r?\n/)
    .map((line) => line.split('\t'));
  const source = fs.readFileSync(new URL('Setup.cs', installer), 'utf8');
  const keys = new Set(['install', 'repair', 'upgrade', 'downgrade', 'migrate']);
  for (const [, expression] of source.matchAll(/text\[([^\]]+)\]/g)) {
    for (const [, key] of expression.matchAll(/"(\w+)"/g)) keys.add(key);
  }
  for (const key of keys) {
    assert.ok(headers.includes(key), 'Missing setup translation column: ' + key);
  }
  const locales = new Set(rows.map(([locale]) => locale));
  assert.equal(locales.size, rows.length);
  assert.equal(locales.size, nsis.languages.length);
  assert.equal(rows[0][0], 'en', 'Default language must be loaded first');
  assert.equal(nsis.languages[0], 'English');
  assert.equal(nsis.displayLanguageSelector, false);
  for (const row of rows) {
    assert.equal(row.length, headers.length, row[0]);
    assert.ok(
      row.every((field) => field.trim()),
      row[0]
    );
  }
});

test('E2E fixture copies the executable without changing existing portable data', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-fixture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'release');
  fs.mkdirSync(path.join(source, '.config', 'com.potranslator.gui'), { recursive: true });
  const existingState = path.join(source, '.config', 'com.potranslator.gui', 'config.json');
  fs.writeFileSync(existingState, 'original configuration');
  fs.writeFileSync(path.join(source, 'app.exe'), 'exe');
  const oldCatalogDir = path.join(source, '_up_', 'plugins', 'provider');
  fs.mkdirSync(oldCatalogDir, { recursive: true });
  fs.writeFileSync(path.join(oldCatalogDir, 'plugin.toml'), 'unused');
  const fixture = createIsolatedApp(path.join(source, 'app.exe'), path.join(root, 'fixtures'));
  assert.equal(fs.readFileSync(fixture.appPath, 'utf8'), 'exe');
  assert.equal(fs.existsSync(path.join(fixture.directory, '_up_')), false);
  assert.deepEqual(fs.readdirSync(path.join(fixture.directory, '.config')), ['PORTABLE']);
  cleanupIsolatedApp(fixture);
  assert.equal(fs.existsSync(fixture.directory), false);
  assert.equal(fs.readFileSync(existingState, 'utf8'), 'original configuration');
});

test('E2E cleanup rejects directories outside its root and missing ownership', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-fixture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'fixtures'));
  const unowned = path.join(root, 'fixtures', 'run-unowned');
  const outside = path.join(root, 'run-outside');
  fs.mkdirSync(unowned);
  fs.mkdirSync(outside);
  for (const directory of [unowned, outside]) {
    assert.throws(() =>
      cleanupIsolatedApp({ root: path.join(root, 'fixtures'), directory, token: 'wrong' })
    );
    assert.equal(fs.existsSync(directory), true);
  }
});

test('portable archive contains only the executable, license and marker', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const release = path.join(root, 'release');
  fs.mkdirSync(path.join(release, 'resources'), { recursive: true });
  fs.writeFileSync(path.join(release, 'po-translator-gui.exe'), 'exe');
  fs.writeFileSync(path.join(release, 'resources', 'provider.rs'), 'retired source');
  fs.writeFileSync(path.join(release, 'resources', 'stale.dll'), 'retired binary');
  fs.mkdirSync(path.join(release, '.config'));
  fs.writeFileSync(path.join(release, '.config', 'config.secrets.json'), 'secret');
  const zipPath = createPortable({
    releaseDir: release,
    outputDir: root,
    platform: 'win32',
    target: 'x86_64-pc-windows-msvc',
  });
  const zip = new AdmZip(zipPath);
  assert.deepEqual(
    zip.readFile('LICENSE'),
    fs.readFileSync(new URL('../LICENSE', import.meta.url))
  );
  const entries = zip.getEntries().map((entry) => entry.entryName);
  assert.deepEqual(entries.sort(), ['.config/PORTABLE', 'LICENSE', 'po-translator-gui.exe']);
});

test('i18n analysis keeps nested, namespaced and dynamic keys', () => {
  const locale = { app: { title: 'Title', old: 'Old' }, settings: { label: 'Label' } };
  const result = analyze(
    "const { t } = useTranslation('settings'); t('label'); t(getKey());",
    locale
  );
  assert.equal(result.dynamic, true);
  assert.deepEqual(result.unused, []);
  assert.deepEqual(result.keys.sort(), ['app.old', 'app.title', 'settings.label'].sort());
});

test('i18n examines leaf keys and resolves namespace-local literals', () => {
  const locale = { app: { title: 'Title', old: 'Old' }, settings: { label: 'Label' } };
  const result = analyze(
    "const { t } = useTranslation('settings'); t( 'label'); t('app.title');",
    locale
  );
  assert.equal(result.dynamic, false);
  assert.deepEqual(result.unused, ['app.old']);
});

test('i18n reports missing literal keys even when dynamic keys exist', () => {
  const result = analyze("t('emptyState.title.columnEmpty'); t(getKey());", {
    emptyState: { title: { noFile: 'No file' } },
  });
  assert.deepEqual(result.missing, ['emptyState.title.columnEmpty']);
  assert.equal(result.dynamic, true);
});

test('portable fails before creating an archive when release input or architecture is invalid', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.throws(() => resolveArch('unsupported'));
  assert.throws(
    () =>
      createPortable({
        releaseDir: path.join(root, 'missing'),
        outputDir: root,
        platform: 'win32',
      }),
    /Could not find the release directory/
  );
  assert.throws(
    () => createPortable({ releaseDir: root, outputDir: root, platform: 'win32' }),
    /Could not find executable/
  );
  assert.equal(
    fs.readdirSync(root).some((file) => file.endsWith('.zip')),
    false
  );
});

test('release verification rejects modified packages, comments and mismatched keys', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const id = randomBytes(8);
  const bytes = Buffer.from('installer');
  const signature = sign(null, createHash('blake2b512').update(bytes).digest(), privateKey);
  const comment = 'timestamp:1234';
  const global = sign(null, Buffer.concat([signature, Buffer.from(comment)]), privateKey);
  const packet = (magic, keyId, data) =>
    Buffer.concat([Buffer.from(magic), keyId, data]).toString('base64');
  const key = (keyId) =>
    Buffer.from(
      [
        'untrusted comment: key',
        packet('Ed', keyId, publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)),
      ].join('\n')
    ).toString('base64');
  const envelope = (text) =>
    Buffer.from(
      [
        'untrusted comment: signature',
        packet('ED', id, signature),
        'trusted comment: ' + text,
        global.toString('base64'),
      ].join('\n')
    ).toString('base64');
  verifySignature(bytes, envelope(comment), key(id));
  assert.throws(
    () => verifySignature(Buffer.from('modified'), envelope(comment), key(id)),
    /Invalid update/
  );
  assert.throws(
    () => verifySignature(bytes, envelope('modified'), key(id)),
    /Invalid signature envelope/
  );
  assert.throws(
    () => verifySignature(bytes, envelope(comment), key(randomBytes(8))),
    /Wrong updater key/
  );
});

test('release requires matching versions and a complete, non-empty platform inventory', (t) => {
  releaseVersion();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'packages-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (suffix, content = 'asset') =>
    fs.writeFileSync(path.join(root, 'AI-L10n-Studio-' + suffix), content);
  for (const name of [
    'windows-x64-setup.exe',
    'windows-x64-installer.msi',
    'windows-x64-portable.zip',
    'linux-amd64.deb',
    'macos-arm64.dmg',
    'macos-arm64.app.tar.gz',
    'macos-x64.app.tar.gz',
  ])
    put(name);
  assert.throws(() => verifyInventory(root), /Incomplete/);
  put('macos-x64.dmg', '');
  assert.throws(() => verifyInventory(root), /Empty/);
  put('macos-x64.dmg');
  verifyInventory(root);
  for (const name of Object.values(targets)) {
    assert.ok(fs.existsSync(path.join(root, 'AI-L10n-Studio-' + name)));
  }
  put('stray.log');
  assert.throws(() => verifyInventory(root), /unexpected/);
});
