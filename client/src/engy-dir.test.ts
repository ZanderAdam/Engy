import { describe, it, expect, afterEach } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import { resolveEngyDir } from './engy-dir.js';

describe('resolveEngyDir', () => {
  const saved = process.env.ENGY_DIR;

  afterEach(() => {
    if (saved === undefined) delete process.env.ENGY_DIR;
    else process.env.ENGY_DIR = saved;
  });

  it('[FR-WS-590] defaults to ~/.engy', () => {
    delete process.env.ENGY_DIR;
    expect(resolveEngyDir()).toBe(path.join(os.homedir(), '.engy'));
  });

  it('[FR-WS-590] expands a leading ~', () => {
    process.env.ENGY_DIR = '~/data/engy';
    expect(resolveEngyDir()).toBe(path.join(os.homedir(), 'data/engy'));
  });

  it('[FR-WS-590] resolves a relative path to an absolute one', () => {
    process.env.ENGY_DIR = 'rel/engy';
    expect(resolveEngyDir()).toBe(path.resolve('rel/engy'));
  });
});
