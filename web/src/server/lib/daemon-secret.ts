import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { WebSocket } from 'ws';
import type { DaemonAcceptMessage, DaemonChallengeMessage, DaemonProofMessage } from '@engy/common';
import { loadOrCreateSecretFile } from './secret-file';

export const DAEMON_SUBPROTOCOL = 'engy-daemon';
const DAEMON_HANDSHAKE_TIMEOUT_MS = 10_000;
const MAX_NONCE_LENGTH = 128;
const MAX_HANDSHAKE_FRAME_BYTES = 4096;
export const MAX_PENDING_DAEMON_SOCKETS = 4;

interface PendingDaemonSockets {
  count: number;
}

export function createPendingDaemonSockets(): PendingDaemonSockets {
  return { count: 0 };
}

export function getDaemonSecret(): string {
  const fromEnv = process.env.ENGY_DAEMON_SECRET?.trim();
  if (fromEnv) return fromEnv;
  return loadOrCreateSecretFile('daemon-secret', 'daemon secret');
}

export function daemonHmac(secret: string, data: string): string {
  return createHmac('sha256', secret).update(data).digest('hex');
}

function matches(expected: string, actual: unknown): boolean {
  if (typeof actual !== 'string') return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(actual);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function isDaemonUpgrade(protocolHeader: string | string[] | undefined): boolean {
  const raw = Array.isArray(protocolHeader) ? protocolHeader.join(',') : (protocolHeader ?? '');
  return raw.split(',').some((p) => p.trim() === DAEMON_SUBPROTOCOL);
}

export function selectDaemonSubprotocol(protocols: Set<string>): string | false {
  return protocols.has(DAEMON_SUBPROTOCOL) ? DAEMON_SUBPROTOCOL : false;
}

/**
 * Proves the peer on a daemon socket holds the daemon secret, and proves the
 * server holds it too, without the secret crossing the wire. Resolves true only
 * after the peer's proof checked out and DAEMON_ACCEPT was sent. On any failure
 * the socket is terminated and the result is false; the caller must then leave
 * the socket alone: it is never the daemon.
 *
 * `pending` counts unauthenticated sockets for one endpoint; sockets over the
 * cap are terminated at once so a peer cannot hold many large buffers open.
 */
export function authenticateDaemonSocket(
  ws: WebSocket,
  options: { secret: string; timeoutMs?: number; pending?: PendingDaemonSockets },
): Promise<boolean> {
  const { secret, pending } = options;
  // Permanent: a socket that failed the handshake can still receive a malformed
  // frame, and an 'error' event without a listener would crash the process.
  ws.on('error', (err) => console.warn('[daemon-auth] Socket error:', err.message));
  if (pending && pending.count >= MAX_PENDING_DAEMON_SOCKETS) {
    console.warn('[daemon-auth] Too many unauthenticated daemon sockets; dropping one');
    ws.terminate();
    return Promise.resolve(false);
  }
  if (pending) pending.count++;
  return new Promise((resolve) => {
    const serverNonce = randomBytes(32).toString('hex');
    let settled = false;

    const finish = (ok: boolean, closeReason?: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (pending) pending.count--;
      ws.off('message', onMessage);
      ws.off('close', onClose);
      if (!ok) {
        if (closeReason) console.warn(`[daemon-auth] ${closeReason}`);
        ws.terminate();
      }
      resolve(ok);
    };
    const onClose = (): void => finish(false);
    const timer = setTimeout(
      () => finish(false, 'Daemon handshake timed out'),
      options.timeoutMs ?? DAEMON_HANDSHAKE_TIMEOUT_MS,
    );

    const onMessage = (raw: Buffer | string): void => {
      if (raw.length > MAX_HANDSHAKE_FRAME_BYTES) {
        finish(false, 'Daemon handshake frame too large');
        return;
      }
      let msg: Partial<DaemonProofMessage>;
      try {
        msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf-8'));
      } catch {
        finish(false, 'Daemon handshake expected DAEMON_PROOF');
        return;
      }
      const { clientNonce, proof } = msg;
      if (
        msg.type !== 'DAEMON_PROOF' ||
        typeof clientNonce !== 'string' ||
        clientNonce.length === 0 ||
        clientNonce.length > MAX_NONCE_LENGTH ||
        !matches(daemonHmac(secret, `daemon:${serverNonce}:${clientNonce}`), proof)
      ) {
        console.warn('[daemon-auth] Rejected a daemon socket: bad or missing proof');
        finish(false, 'Daemon proof rejected; check ENGY_DAEMON_SECRET');
        return;
      }
      const accept: DaemonAcceptMessage = {
        type: 'DAEMON_ACCEPT',
        proof: daemonHmac(secret, `server:${clientNonce}:${serverNonce}`),
      };
      ws.send(JSON.stringify(accept));
      finish(true);
    };

    ws.on('message', onMessage);
    ws.on('close', onClose);
    const challenge: DaemonChallengeMessage = { type: 'DAEMON_CHALLENGE', serverNonce };
    ws.send(JSON.stringify(challenge));
  });
}
