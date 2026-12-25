import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { SessionManager } from './session-manager.js';
import { TerminalManager } from './manager.js';

describe('agent exit in a real PTY', () => {
  let dir: string;
  let manager: TerminalManager;
  let sent: string[];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'engy-agent-exit-'));
    vi.stubEnv('SHELL', '/bin/bash');
    vi.stubEnv('HOME', dir);
    sent = [];
    manager = new TerminalManager(new SessionManager());
    manager.setSendCallback((msg) => sent.push(msg));
  });

  afterEach(async () => {
    manager.killAll();
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  function exits() {
    return sent.filter((msg) => msg === '{"t":"agentExit","sessionId":"s"}');
  }

  it('[FR-TERMINAL-2420][FR-TERMINAL-2440] should not run text pasted for the agent after the agent ended', async () => {
    manager.spawn({ sessionId: 's', workingDir: dir, cols: 80, rows: 24, command: 'true' });
    await vi.waitFor(() => expect(exits()).toHaveLength(1), { timeout: 15_000 });

    manager.write('s', `\x1b[200~touch ${join(dir, 'pwned')}\x1b[201~`, true);
    manager.write('s', '\r', true);
    manager.write('s', `touch ${join(dir, 'typed')}\r`);

    await vi.waitFor(() => expect(existsSync(join(dir, 'typed'))).toBe(true), { timeout: 15_000 });
    expect(existsSync(join(dir, 'pwned'))).toBe(false);
    expect(manager.getExitedAgentSessions()).toEqual(['s']);
  }, 40_000);
});
