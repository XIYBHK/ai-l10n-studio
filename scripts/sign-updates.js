import assert from 'node:assert/strict';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { releaseVersion, verifyInventory } from './release-assets.js';

export const targets = {
  'windows-x86_64': 'windows-x64-setup.exe',
  'windows-x86_64-msi': 'windows-x64-installer.msi',
  'darwin-x86_64': 'macos-x64.app.tar.gz',
  'darwin-aarch64': 'macos-arm64.app.tar.gz',
  'linux-x86_64': 'linux-amd64.deb',
};

function decode(text) {
  return Buffer.from(text, 'base64').toString('utf8').trimEnd().split(/\r?\n/);
}

// Tauri CLI emits a base64-encoded minisign envelope. Check both Ed25519
// signatures, including the trusted comment, before publishing a download.
export function verifySignature(bytes, signature, pubkey) {
  const key = Buffer.from(decode(pubkey)[1], 'base64');
  const [, line, comment, envelope] = decode(signature);
  const packet = Buffer.from(line, 'base64');
  assert.equal(key.length, 42);
  assert.equal(packet.length, 74);
  assert.ok(key.subarray(2, 10).equals(packet.subarray(2, 10)), 'Wrong updater key');
  const publicKey = createPublicKey({
    format: 'der',
    type: 'spki',
    key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), key.subarray(10)]),
  });
  const algorithm = packet.toString('ascii', 0, 2);
  assert.ok(['ED', 'Ed'].includes(algorithm));
  const payload = algorithm === 'ED' ? createHash('blake2b512').update(bytes).digest() : bytes;
  const sig = packet.subarray(10);
  assert.ok(verify(null, payload, publicKey, sig), 'Invalid update signature');
  assert.match(comment, /^trusted comment: /);
  const message = Buffer.concat([sig, Buffer.from(comment.slice('trusted comment: '.length))]);
  assert.ok(
    verify(null, message, publicKey, Buffer.from(envelope, 'base64')),
    'Invalid signature envelope'
  );
}

export function sign(file) {
  assert.ok(process.env.TAURI_PRIVATE_KEY, 'Missing TAURI_SIGNING_PRIVATE_KEY secret');
  assert.ok(
    process.env.TAURI_PRIVATE_KEY_PASSWORD,
    'Missing TAURI_SIGNING_PRIVATE_KEY_PASSWORD secret'
  );
  execFileSync(
    process.execPath,
    ['node_modules/@tauri-apps/cli/tauri.js', 'signer', 'sign', file],
    {
      stdio: ['ignore', 'ignore', 'inherit'],
    }
  );
  const signature = fs.readFileSync(file + '.sig', 'utf8').trim();
  const { pubkey } = JSON.parse(fs.readFileSync('src-tauri/tauri.conf.json', 'utf8')).plugins
    .updater;
  verifySignature(fs.readFileSync(file), signature, pubkey);
  return signature;
}

export function buildFeed(dir) {
  verifyInventory(dir);
  const version = releaseVersion();
  const notes = JSON.parse(fs.readFileSync('docs/releases/v' + version + '.json', 'utf8'));
  assert.ok(notes.zh?.trim() && notes.en?.trim());
  const platforms = {};
  for (const [target, suffix] of Object.entries(targets)) {
    const name = 'AI-L10n-Studio-' + suffix;
    const file = path.join(dir, name);
    const signature = sign(file);
    fs.unlinkSync(file + '.sig');
    platforms[target] = {
      url: 'https://github.com/XIYBHK/ai-l10n-studio/releases/download/v' + version + '/' + name,
      signature,
    };
  }
  return {
    version,
    notes: notes.en,
    notes_zh: notes.zh,
    notes_en: notes.en,
    pub_date: new Date().toISOString(),
    platforms,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  fs.writeFileSync('release/latest.json', JSON.stringify(buildFeed('release'), null, 2) + '\n');
}
