import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const packages = {
  'windows-x64': { 'setup.exe': 'nsis', 'installer.msi': 'msi', 'portable.zip': null },
  'macos-arm64': { dmg: 'dmg', 'app.tar.gz': 'macos' },
  'macos-x64': { dmg: 'dmg', 'app.tar.gz': 'macos' },
  'linux-amd64': { deb: 'deb' },
};

export function releaseVersion() {
  const version = JSON.parse(fs.readFileSync('package.json', 'utf8')).version;
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.equal(JSON.parse(fs.readFileSync('src-tauri/tauri.conf.json', 'utf8')).version, version);
  assert.equal(
    fs.readFileSync('src-tauri/Cargo.toml', 'utf8').match(/^version\s*=\s*"([^"]+)"/m)?.[1],
    version
  );
  return version;
}

function filename(id, type) {
  return (
    'AI-L10n-Studio-' + id + (type.startsWith('app.') || !type.includes('.') ? '.' : '-') + type
  );
}

export function verifyInventory(dir) {
  const manifest = Object.entries(packages).flatMap(([id, types]) =>
    Object.keys(types).map((type) => filename(id, type))
  );
  assert.deepEqual(
    fs.readdirSync(dir).sort(),
    manifest.sort(),
    'Incomplete or unexpected release assets'
  );
  for (const name of manifest) {
    const stat = fs.lstatSync(path.join(dir, name));
    assert.ok(stat.isFile() && stat.size > 0, 'Empty or invalid asset ' + name);
  }
}

async function collect(id, target) {
  const version = releaseVersion();
  const dir = path.join('src-tauri', 'target', target, 'release', 'bundle');
  fs.mkdirSync('release', { recursive: true });
  for (const [type, folder] of Object.entries(packages[id])) {
    let file;
    if (folder) {
      const base = path.join(dir, folder);
      const entries = fs
        .readdirSync(base)
        .filter((name) =>
          name.endsWith(type === 'app.tar.gz' ? '.app.tar.gz' : path.extname(type) || '.' + type)
        );
      assert.equal(entries.length, 1, 'Expected one ' + type + ' in ' + base);
      file = path.join(base, entries[0]);
    } else {
      file = 'PO-Translator_' + version + '_x64_portable.zip';
      const { default: AdmZip } = await import('adm-zip');
      const zip = new AdmZip(file);
      assert.deepEqual(
        zip
          .getEntries()
          .map((e) => e.entryName)
          .sort(),
        ['.config/PORTABLE', 'LICENSE', 'po-translator-gui.exe']
      );
      assert.ok(zip.getEntry('po-translator-gui.exe').header.size > 0);
    }
    assert.ok(fs.statSync(file).size > 0, 'Empty ' + file);
    fs.copyFileSync(file, path.join('release', filename(id, type)));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, target] = process.argv.slice(2);
  if (mode === 'version') console.log(releaseVersion());
  else if (mode === 'verify') verifyInventory('release');
  else await collect(mode, target);
}
