import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { hasBrowserOrigin, isHostAllowed } from './network-config';

const HOST_REJECTED_MESSAGE =
  'Host header not allowed. Open Engy by its bind address or loopback name, or add the URL to ENGY_ALLOWED_ORIGINS.';

function refuseUpgrade(socket: Duplex): void {
  socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
  socket.destroy();
}

export function rejectDisallowedHttpHost(req: IncomingMessage, res: ServerResponse): boolean {
  if (isHostAllowed(req.headers.host)) return false;
  res.writeHead(403, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: HOST_REJECTED_MESSAGE }));
  return true;
}

export function rejectDisallowedUpgradeHost(req: IncomingMessage, socket: Duplex): boolean {
  if (isHostAllowed(req.headers.host)) return false;
  refuseUpgrade(socket);
  return true;
}

/** The daemon's `ws` client sends no Origin, a browser always does. This keeps web pages out of the daemon handshake. */
export function rejectDaemonUpgradeWithOrigin(req: IncomingMessage, socket: Duplex): boolean {
  if (!hasBrowserOrigin(req)) return false;
  refuseUpgrade(socket);
  return true;
}
