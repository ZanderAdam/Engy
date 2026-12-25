import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findExecutable } from './sandbox.js';

const SCRIPT = fileURLToPath(
  new URL('../../../plugins/engy/skills/mods/scripts/install-packages.sh', import.meta.url),
);
const hasBwrap = findExecutable('bwrap', '/') !== null;

describe.skipIf(!hasBwrap)('install-packages.sh (skipped when bwrap is not installed)', () => {
  let home: string;

  beforeEach(() => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'em-home-')));
  });

  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
  });

  function modFolder(relative: string): string {
    const dir = path.join(home, relative);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'mod.json'), '{ "name": "x" }');
    fs.writeFileSync(path.join(dir, 'package.json'), '{ "name": "x", "version": "1.0.0" }');
    return dir;
  }

  function install(...args: string[]) {
    return spawnSync(SCRIPT, args, { env: { ...process.env, HOME: home }, encoding: 'utf-8' });
  }

  it.each([
    ['the home folder', () => modFolder('.'), /holds your home folder/],
    ['a parent of the home folder', () => path.dirname(home), /holds your home folder/],
    ['a secret folder', () => modFolder('.ssh/mod'), /is inside .*\.ssh/],
    ['a mod with no lock file', () => modFolder('repo/mod'), /No lock file/],
  ])('[FR-MODS-550] should refuse %s', (_name, folder, message) => {
    const result = install(folder());

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(message);
  });
});
