// First-party license contract: AGPL-3.0-or-later by default, MIT for the UI and the extension.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const CORE_LICENSE = 'AGPL-3.0-or-later';
export const MIT_PARTS = ['src', 'extension'];
// SHA-256 of the unmodified GNU AGPL v3 text, with LF line endings.
const AGPL_SHA256 = '0d96a4ff68ad6d4b6f1f30f713b18d5184912ba8dd389f86aa7710db079abcb0';

const lf = (text) => text.replace(/\r\n/g, '\n');
export const isAgplText = (text) => createHash('sha256').update(lf(text)).digest('hex') === AGPL_SHA256;
export const isMitText = (text) => lf(text).startsWith('MIT License\n\nCopyright (c) 2026 Kais Abiyyi\n')
  && text.includes('Permission is hereby granted, free of charge')
  && text.includes('THE SOFTWARE IS PROVIDED "AS IS"');

export function assertFirstPartyLicenses(root) {
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
  const declared = {
    'package.json': JSON.parse(read('package.json')).license,
    'package-lock.json': JSON.parse(read('package-lock.json')).packages[''].license,
    'Cargo.toml': read('Cargo.toml').match(/^license\s*=\s*"([^"]+)"/m)?.[1],
  };
  for (const [file, license] of Object.entries(declared)) {
    if (license !== CORE_LICENSE) throw new Error(`License mismatch in ${file}: ${license}, expected ${CORE_LICENSE}`);
  }
  if (!isAgplText(read('LICENSE'))) throw new Error('Root LICENSE is not the unmodified GNU AGPL v3 text');
  for (const part of MIT_PARTS) {
    if (!isMitText(read(`${part}/LICENSE`))) throw new Error(`${part}/LICENSE is not the canonical MIT license`);
  }
  if (!read('LICENSING.md').includes('Copyright (C) 2026 Kais Abiyyi')) throw new Error('LICENSING.md is missing the copyright notice');
  for (const file of ['README.md', 'CONTRIBUTING.md', 'LICENSING.md']) {
    if (!read(file).includes(CORE_LICENSE)) throw new Error(`${file} does not name ${CORE_LICENSE}`);
  }
}
