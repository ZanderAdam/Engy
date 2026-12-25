import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const engyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'engy-vitest-'));
process.env.ENGY_DIR = engyDir;

// Test cleanups delete ENGY_DIR, and without it the code falls back to the real ~/.engy.
const restoreEngyDir = () => {
  process.env.ENGY_DIR ??= engyDir;
};
globalThis.beforeEach(restoreEngyDir);
globalThis.afterEach(restoreEngyDir);

globalThis.afterAll(() => {
  fs.rmSync(engyDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});
