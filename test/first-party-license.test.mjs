import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { assertFirstPartyLicenses } from '../scripts/lib/first-party-license.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILES = ['LICENSE', 'LICENSING.md', 'README.md', 'CONTRIBUTING.md', 'package.json', 'package-lock.json', 'Cargo.toml', 'src/LICENSE', 'extension/LICENSE'];

function copy(change) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abadika-license-'));
  for (const file of FILES) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.copyFileSync(path.join(repo, file), path.join(dir, file));
  }
  change?.(dir);
  return dir;
}
const rejects = (change, pattern) => {
  const dir = copy(change);
  try { assert.throws(() => assertFirstPartyLicenses(dir), pattern); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
};

test('the repository keeps AGPL for the core and MIT for the UI and extension', () => assertFirstPartyLicenses(repo));

test('license drift is rejected', () => {
  const put = (file, text) => (dir) => fs.writeFileSync(path.join(dir, file), text);
  const mit = fs.readFileSync(path.join(repo, 'src/LICENSE'), 'utf8');
  const agpl = fs.readFileSync(path.join(repo, 'LICENSE'), 'utf8');
  rejects(put('LICENSE', mit), /Root LICENSE/);
  rejects(put('LICENSE', agpl.replace('13. Remote Network Interaction', '13. Removed')), /Root LICENSE/);
  rejects(put('extension/LICENSE', agpl), /extension\/LICENSE/);
  rejects(put('Cargo.toml', 'license = "MIT"\n'), /Cargo\.toml/);
});
