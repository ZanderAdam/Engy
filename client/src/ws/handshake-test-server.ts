import { createHmac, randomBytes } from 'node:crypto';
import { WebSocketServer, type ServerOptions, type WebSocket } from 'ws';
import { DAEMON_SUBPROTOCOL } from './daemon-handshake.js';

export const TEST_DAEMON_SECRET = 'test-daemon-secret';

function hmacHex(secret: string, data: string): string {
  return createHmac('sha256', secret).update(data).digest('hex');
}

/**
 * Server half of the daemon handshake, for fake servers in tests. Resolves true
 * once the daemon proved the secret and DAEMON_ACCEPT was sent.
 */
function serverHandshake(ws: WebSocket, secret: string): Promise<boolean> {
  return new Promise((resolve) => {
    const serverNonce = randomBytes(32).toString('hex');
    const onClose = (): void => resolve(false);
    ws.once('close', onClose);
    ws.once('message', (raw) => {
      ws.off('close', onClose);
      const msg = JSON.parse(raw.toString()) as { clientNonce: string; proof: string };
      if (msg.proof !== hmacHex(secret, `daemon:${serverNonce}:${msg.clientNonce}`)) {
        ws.close(1008, 'bad proof');
        resolve(false);
        return;
      }
      ws.send(
        JSON.stringify({
          type: 'DAEMON_ACCEPT',
          proof: hmacHex(secret, `server:${msg.clientNonce}:${serverNonce}`),
        }),
      );
      resolve(true);
    });
    ws.send(JSON.stringify({ type: 'DAEMON_CHALLENGE', serverNonce }));
  });
}

/** Emits 'connection' only after the daemon passed the handshake, as the real server does. */
export class HandshakingWebSocketServer extends WebSocketServer {
  constructor(options: ServerOptions, secret: string = TEST_DAEMON_SECRET) {
    super({
      ...options,
      handleProtocols: (protocols) =>
        protocols.has(DAEMON_SUBPROTOCOL) ? DAEMON_SUBPROTOCOL : false,
    });
    this.secret = secret;
  }

  private readonly secret: string;

  override emit(event: string | symbol, ...args: unknown[]): boolean {
    if (event !== 'connection') return super.emit(event, ...args);
    const [ws, ...rest] = args as [WebSocket, ...unknown[]];
    void serverHandshake(ws, this.secret).then((ok) => {
      if (ok) super.emit('connection', ws, ...rest);
    });
    return true;
  }
}
