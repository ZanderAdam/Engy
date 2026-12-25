import http, {
  STATUS_CODES,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { pipeline, type Duplex } from 'node:stream';
import { isEngyCookie, stripEngyCookies } from './session';

const UPSTREAM_HOST = '127.0.0.1';
const HOP_BY_HOP = [
  'connection',
  'keep-alive',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
];
// The mod server is not trusted. These set the page policy or act on the whole host: on the
// Engy page, or on the pages of other mods.
const DROPPED_ANSWER_HEADERS = [
  'clear-site-data',
  'content-security-policy',
  'content-security-policy-report-only',
  'service-worker-allowed',
  'strict-transport-security',
  'x-frame-options',
];

export interface ProxyTarget {
  port: number;
  prefix: string;
  keepBasePath: boolean;
  /** Path and query as the browser sent them. */
  url: string;
  pagePolicy: string;
  protocol: 'http' | 'https';
}

function upstreamPath({ url, prefix, keepBasePath }: ProxyTarget): string {
  if (keepBasePath) return url;
  const rest = url.slice(prefix.length);
  return rest.startsWith('/') ? rest : `/${rest}`;
}

function upstreamHeaders(req: IncomingMessage, target: ProxyTarget): IncomingHttpHeaders {
  const headers: IncomingHttpHeaders = {};
  for (const [name, value] of Object.entries(req.headers)) {
    if (HOP_BY_HOP.includes(name) || name.startsWith('x-engy-')) continue;
    headers[name] = value;
  }
  const cookie = stripEngyCookies(req.headers.cookie ?? '');
  if (cookie) headers.cookie = cookie;
  else delete headers.cookie;
  headers.host = `${UPSTREAM_HOST}:${target.port}`;
  headers['x-forwarded-host'] = req.headers.host;
  headers['x-forwarded-proto'] = target.protocol;
  headers['x-forwarded-prefix'] = target.prefix;
  // Without its framing a GET or DELETE body reads as a second request.
  if (req.headers['transfer-encoding']) headers['transfer-encoding'] = 'chunked';
  return headers;
}

function rewriteLocation(location: string, target: ProxyTarget): string {
  const local = location.replace(new RegExp(`^https?://${UPSTREAM_HOST}:${target.port}(?=/)`), '');
  const isRootPath = local.startsWith('/') && !local.startsWith('//');
  return isRootPath && !target.keepBasePath ? `${target.prefix}${local}` : local;
}

/**
 * A browser ignores the path part of the page policy after a redirect, so a redirect to
 * another path of the mod host would open another mod to this one.
 */
function leavesModPaths(location: string, req: IncomingMessage, target: ProxyTarget): boolean {
  const base = new URL(target.url, `http://${req.headers.host}`);
  if (!URL.canParse(location, base)) return true;
  const url = new URL(location, base);
  const isModHost = url.host === base.host;
  return (
    isModHost && url.pathname !== target.prefix && !url.pathname.startsWith(`${target.prefix}/`)
  );
}

function answerHeaders(req: IncomingMessage, answer: IncomingMessage, target: ProxyTarget) {
  const headers: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(answer.headers)) {
    if (value === undefined || HOP_BY_HOP.includes(name)) continue;
    if (DROPPED_ANSWER_HEADERS.includes(name)) continue;
    headers[name] = value;
  }
  if (answer.headers.location) {
    const location = rewriteLocation(answer.headers.location, target);
    if (leavesModPaths(location, req, target)) delete headers.location;
    else headers.location = location;
  }
  if (answer.headers['set-cookie']) {
    headers['set-cookie'] = answer.headers['set-cookie'].filter(
      (cookie) => !isEngyCookie(cookie.split('=')[0].trim()),
    );
  }
  headers['content-security-policy'] = target.pagePolicy;
  return headers;
}

function isFinalStatus(status: number | undefined): status is number {
  return status !== undefined && status >= 200 && status <= 999;
}

/** `writeHead` can throw halfway, so the headers it already set must not reach the error page. */
function writeAnswerHead(
  req: IncomingMessage,
  res: ServerResponse,
  answer: IncomingMessage,
  target: ProxyTarget,
): void {
  if (!isFinalStatus(answer.statusCode)) throw new Error(`bad status ${answer.statusCode}`);
  try {
    res.writeHead(answer.statusCode, answerHeaders(req, answer, target));
    res.flushHeaders();
  } catch (err) {
    for (const name of res.getHeaderNames()) {
      if (name !== 'content-security-policy') res.removeHeader(name);
    }
    res.statusMessage = '';
    throw err;
  }
}

export function proxyRequest(
  req: IncomingMessage,
  res: ServerResponse,
  target: ProxyTarget,
  onUnreachable: (message: string) => void,
): void {
  const upstream = http.request({
    host: UPSTREAM_HOST,
    port: target.port,
    method: req.method,
    path: upstreamPath(target),
    headers: upstreamHeaders(req, target),
  });
  const fail = (message: string) => {
    if (res.headersSent) res.destroy();
    else if (!res.destroyed) onUnreachable(message);
  };
  upstream.on('response', (answer) => {
    try {
      writeAnswerHead(req, res, answer, target);
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err));
      upstream.destroy();
      return;
    }
    pipeline(answer, res, () => {});
  });
  upstream.on('upgrade', (_answer, socket) => {
    socket.destroy();
    fail('it switched protocols without being asked');
  });
  upstream.on('error', (err) => fail(err.message));
  upstream.on('close', () => {
    if (!res.headersSent) fail('it closed the connection without an answer');
  });
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
}

function rawHead(status: number, headers: Record<string, string | string[] | undefined>): string {
  const lines = [`HTTP/1.1 ${status} ${STATUS_CODES[status] ?? ''}`];
  for (const [name, value] of Object.entries(headers)) {
    for (const item of [value ?? []].flat()) lines.push(`${name}: ${item}`);
  }
  return `${lines.join('\r\n')}\r\n\r\n`;
}

export function proxyUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  target: ProxyTarget,
): void {
  const headers: IncomingHttpHeaders = {
    ...upstreamHeaders(req, target),
    connection: 'Upgrade',
    upgrade: req.headers.upgrade,
  };
  delete headers['content-length'];
  delete headers['transfer-encoding'];
  const upstream = http.request({
    host: UPSTREAM_HOST,
    port: target.port,
    method: req.method,
    path: upstreamPath(target),
    headers,
  });
  let answered = false;
  const refuse = (status: number) => {
    answered = true;
    socket.end(rawHead(status, { connection: 'close' }));
  };
  socket.on('close', () => upstream.destroy());
  upstream.on('upgrade', (answer, upstreamSocket, upstreamHead) => {
    upstreamSocket.on('error', () => socket.destroy());
    try {
      socket.write(
        rawHead(101, {
          ...answerHeaders(req, answer, target),
          connection: 'Upgrade',
          upgrade: answer.headers.upgrade,
        }),
      );
    } catch {
      upstreamSocket.destroy();
      refuse(502);
      return;
    }
    answered = true;
    if (upstreamHead.length) socket.write(upstreamHead);
    if (head.length) upstreamSocket.write(head);
    pipeline(upstreamSocket, socket, () => socket.destroy());
    pipeline(socket, upstreamSocket, () => upstreamSocket.destroy());
  });
  upstream.on('response', (answer) => {
    refuse(isFinalStatus(answer.statusCode) ? answer.statusCode : 502);
    answer.resume();
  });
  const unanswered = () => {
    if (!answered) refuse(502);
  };
  upstream.on('error', unanswered);
  upstream.on('close', unanswered);
  upstream.end();
}
