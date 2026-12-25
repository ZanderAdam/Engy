import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDb, resetDb } from './client';

describe('db client', () => {
  describe('getDb', () => {
    let dir: string | undefined;
    let previousEngyDir: string | undefined;

    beforeEach(() => {
      previousEngyDir = process.env.ENGY_DIR;
    });

    afterEach(() => {
      resetDb();
      if (previousEngyDir === undefined) delete process.env.ENGY_DIR;
      else process.env.ENGY_DIR = previousEngyDir;
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    });

    it('should refuse to open the real ~/.engy in a test', () => {
      delete process.env.ENGY_DIR;
      resetDb();

      expect(() => getDb()).toThrow(/would use the real ~\/\.engy/);
    });

    it.skipIf(process.platform === 'win32')(
      '[FR-WS-1610] should make an existing data directory and its database private to the owner',
      () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engy-mode-'));
        fs.chmodSync(dir, 0o755);
        process.env.ENGY_DIR = dir;
        resetDb();

        getDb();

        expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
        expect(fs.statSync(path.join(dir, 'engy.db')).mode & 0o777).toBe(0o600);
      },
    );
  });
});
