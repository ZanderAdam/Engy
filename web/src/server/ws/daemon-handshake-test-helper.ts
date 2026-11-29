import { randomBytes } from 'node:crypto';
import { WebSocket } from 'ws';
import { DAEMON_SUBPROTOCOL, daemonHmac } from '../lib/daemon-secret';

export const TEST_DAEMON_SECRET = 'test-daemon-secret';

/** Answers the server's DAEMON_CHALLENGE as the real daemon does. Resolves after DAEMON_ACCEPT. */
function answerDaemonChallenge(ws: WebSocket, secret: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const clientNonce = randomBytes(32).toString('hex');
    let serverNonce = '';
    const onMessage = (raw: WebSocket.RawData): void => {
      const msg = JSON.parse(raw.toString()) as {
        type: string;
        serverNonce?: string;
        proof?: string;
      };
      if (msg.type === 'DAEMON_CHALLENGE') {
        serverNonce = msg.serverNonce ?? '';
        ws.send(
          JSON.stringify({
            type: 'DAEMON_PROOF',
            clientNonce,
            proof: daemonHmac(secret, `daemon:${serverNonce}:${clientNonce}`),
          }),
        );
        return;
      }
      ws.off('message', onMessage);
      if (
        msg.type === 'DAEMON_ACCEPT' &&
        msg.proof === daemonHmac(secret, `server:${clientNonce}:${serverNonce}`)
      ) {
        resolve();
      } else {
        reject(new Error(`Unexpected frame during handshake: ${msg.type}`));
      }
    };
    ws.on('message', onMessage);
    ws.once('close', () => reject(new Error('Closed during handshake')));
  });
}

export function connectDaemonSocket(
  url: string,
  secret: string = TEST_DAEMON_SECRET,
  track: (ws: WebSocket) => void = () => {},
): Promise<WebSocket> {
  const ws = new WebSocket(url, DAEMON_SUBPROTOCOL);
  track(ws);
  const failed = new Promise<never>((_, reject) => ws.once('error', reject));
  return Promise.race([answerDaemonChallenge(ws, secret), failed]).then(() => ws);
}
