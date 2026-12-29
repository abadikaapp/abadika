import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertMplSourceNotices, assertNoTunnelHelper, assertPinnedCrateNotices, assertWindowsTransitiveNotices } from './notice-coverage.mjs';
import { isAgplText } from './lib/first-party-license.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const portable = path.join(root, 'release', `${process.platform}-${process.arch}`);
const expected = fs.readFileSync(path.join(root, 'LICENSE'));
const actual = fs.readFileSync(path.join(portable, 'LICENSE'));
if (!expected.equals(actual) || !isAgplText(actual.toString('utf8'))) {
  throw new Error('Portable first-party LICENSE does not match the AGPL source LICENSE');
}
// The extension is shipped as its own MIT part inside the AGPL package.
if (!fs.readFileSync(path.join(root, 'extension/LICENSE')).equals(fs.readFileSync(path.join(portable, 'extension/LICENSE')))) {
  throw new Error('Portable extension LICENSE does not match the MIT source LICENSE');
}
const notices = fs.readFileSync(path.join(portable, 'THIRD-PARTY-NOTICES.txt'), 'utf8');
if (!notices.includes('third-party source and license notices') || !notices.includes('Declared license:')) {
  throw new Error('Portable third-party notice inventory is missing or incomplete');
}
// Dependency-specific coverage: every exact-pinned shipped crate (for example html5gum) needs
// its own notice section, declared license and license text, not just any notice file.
const covered = assertPinnedCrateNotices(notices, root);
assertMplSourceNotices(notices);
if (process.platform === 'win32') {
  covered.push(...assertWindowsTransitiveNotices(notices, fs.readFileSync(path.join(root, 'Cargo.lock'), 'utf8')));
}
assertNoTunnelHelper(portable, notices);
console.log(`Portable AGPL license and third-party notice resources OK (${covered.length} crate notice sections checked)`);
