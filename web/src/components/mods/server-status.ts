import type { ModServerState } from '@engy/common';

export function formatCommand(command: readonly string[]): string {
  return command
    .map((arg) => (/^[\w@%+=:,./${}-]+$/.test(arg) ? arg : JSON.stringify(arg)))
    .join(' ');
}

export function describeStop(
  server: Pick<ModServerState, 'status' | 'exitCode' | 'error'>,
): string {
  if (server.error) return `The server failed: ${server.error}`;
  if (server.exitCode !== null) return `The server exited with code ${server.exitCode}.`;
  if (server.status === 'failed') return 'The server failed.';
  return 'The server is stopped.';
}

/** A trusted server starts by itself when the mod opens, and at no other time,
 * so that Stop and a crash stay visible. A cached state must not decide. */
export function autoStartDecision(
  server: { trusted: boolean; status: ModServerState['status'] } | undefined,
  fetchedAfterMount: boolean,
): 'wait' | 'start' | 'skip' {
  if (!server || !fetchedAfterMount) return 'wait';
  return server.trusted && server.status === 'stopped' ? 'start' : 'skip';
}

export function serverPollMs(
  status: ModServerState['status'] | undefined,
  tabVisible: boolean,
): number | false {
  if (!tabVisible) return false;
  switch (status) {
    case 'starting':
      return 1000;
    case 'running':
      return 3000;
    case 'stopped':
    case 'failed':
      return 10_000;
    default:
      return false;
  }
}
