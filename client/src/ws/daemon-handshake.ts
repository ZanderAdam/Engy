import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DaemonProofMessage } from '@engy/common';
import { resolveEngyDir } from '../engy-dir.js';

export const DAEMON_SUBPROTOCOL = 'engy-daemon';
export const DAEMON_HANDSHAKE_TIMEOUT_MS = 10_000;

/**
 * Secret shared with the server, from ENGY_DAEMON_SECRET or the `daemon-secret`
 * file the server writes into ENGY_DIR. Read on every connect attempt because
 * the server may create the file after the daemon starts. Undefined when
 * neither exists.
 */
export function resolveDaemonSecret(): string | undefined {
  const fromEnv = process.env.ENGY_DAEMON_SECRET?.trim();
  if (fromEnv) return fromEnv;
  try {
    const fromFile = fs.readFileSync(path.join(resolveEngyDir(), 'daemon-secret'), 'utf-8').trim();
    if (fromFile) return fromFile;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('[daemon] Unexpected error reading daemon-secret file:', err);
    }
  }
  return undefined;
}

function hmacHex(secret: string, data: string): string {
  return createHmac('sha256', secret).update(data).digest('hex');
}

function safeEqual(expected: string, actual: unknown): boolean {
  if (typeof actual !== 'string') return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(actual);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Daemon side of the mutual challenge-response. Feed every frame received
 * before `accepted` into `receive`; send the returned reply, if any. It throws
 * when the server fails to prove it holds the secret, or sends an unexpected
 * frame: the caller must then close the socket and send nothing else.
 */
export class DaemonHandshake {
  accepted = false;
  private serverNonce: string | null = null;
  private readonly clientNonce = randomBytes(32).toString('hex');

  constructor(private readonly secret: string) {}

  receive(raw: string): string | undefined {
    let msg: { type?: string; serverNonce?: unknown; proof?: unknown };
    try {
      msg = JSON.parse(raw);
    } catch {
      throw new Error('Server sent a non-JSON frame before the daemon handshake finished');
    }

    if (this.serverNonce === null) {
      if (msg.type !== 'DAEMON_CHALLENGE' || typeof msg.serverNonce !== 'string') {
        throw new Error('Server did not start with DAEMON_CHALLENGE; it may not be Engy');
      }
      this.serverNonce = msg.serverNonce;
      const proof: DaemonProofMessage = {
        type: 'DAEMON_PROOF',
        clientNonce: this.clientNonce,
        proof: hmacHex(this.secret, `daemon:${this.serverNonce}:${this.clientNonce}`),
      };
      return JSON.stringify(proof);
    }

    const expected = hmacHex(this.secret, `server:${this.clientNonce}:${this.serverNonce}`);
    if (msg.type !== 'DAEMON_ACCEPT' || !safeEqual(expected, msg.proof)) {
      throw new Error(
        'Server failed to prove it holds the daemon secret; check ENGY_DAEMON_SECRET and ENGY_SERVER_URL',
      );
    }
    this.accepted = true;
    return undefined;
  }
}
