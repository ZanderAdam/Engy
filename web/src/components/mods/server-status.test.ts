import { describe, it, expect } from 'vitest';
import { describeStop, formatCommand, autoStartDecision, serverPollMs } from './server-status';

describe('mod server status', () => {
  it('should show each argument of the command', () => {
    expect(formatCommand(['python3', 'my serve.py', '--port', '${PORT}'])).toBe(
      'python3 "my serve.py" --port ${PORT}',
    );
  });

  it('should show the exit code of a server that exited', () => {
    expect(describeStop({ status: 'failed', exitCode: 2, error: null })).toContain('code 2');
  });

  it('[FR-MODS-390] should auto start a trusted stopped server only', () => {
    expect(autoStartDecision({ trusted: true, status: 'stopped' }, true)).toBe('start');
    expect(autoStartDecision({ trusted: false, status: 'stopped' }, true)).toBe('skip');
    expect(autoStartDecision({ trusted: true, status: 'failed' }, true)).toBe('skip');
  });

  it('[FR-MODS-390] should not decide on a cached state', () => {
    expect(autoStartDecision({ trusted: true, status: 'running' }, false)).toBe('wait');
    expect(autoStartDecision(undefined, true)).toBe('wait');
  });

  it('should poll a stopped server slowly, and no server of a hidden tab', () => {
    expect(serverPollMs('stopped', true)).toBe(10_000);
    expect(serverPollMs('failed', true)).toBe(10_000);
    expect(serverPollMs('running', false)).toBe(false);
  });
});
