import { createHash } from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { getModsUrl, isModsHostAllowed } from '../lib/network-config';
import type { AppState } from '../trpc/context';
import { buildEngyJs } from './engy-js';
import { getModById, type ModInfo } from './loader';
import { modPagePolicy } from './page-policy';
import { proxyRequest, proxyUpgrade, type ProxyTarget } from './server-proxy';
import { getRunningModPort } from './server-state';
import { getModSession, modSessionCookies, redeemModTicket } from './session';
import { ModFileError, serveModFile } from './static-files';

const NO_SESSION =
  'This page needs a session from Engy. Press Reload in Engy, or open the mod from its tab.';

interface ModRoute {
  modId: string;
  prefix: string;
  urlPath: string;
  rest: string;
  query: string;
}

function splitUrl(url: string): { urlPath: string; query: string } {
  const at = url.indexOf('?');
  return at === -1
    ? { urlPath: url, query: '' }
    : { urlPath: url.slice(0, at), query: url.slice(at) };
}

function parseModRoute(urlPath: string, query: string): ModRoute | null {
  const match = urlPath.match(/^\/m\/([a-z0-9_-]+)(\/.*)?$/i);
  if (!match) return null;
  const [, modId, rest = ''] = match;
  return { modId, prefix: `/m/${modId}`, urlPath, rest, query };
}

function publicProtocol(req: IncomingMessage): 'http' | 'https' {
  const modsUrl = getModsUrl();
  const isPublicHttps = modsUrl?.protocol === 'https:' && modsUrl.host === req.headers.host;
  return isPublicHttps || req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
}

/**
 * Cookies ignore the port, so `SameSite` does not stop a page on another port of this
 * machine. Only a page of the mod host itself may send an Origin.
 */
function isOwnOrigin(req: IncomingMessage): boolean {
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  const { origin, host } = req.headers;
  if (origin === undefined) return true;
  if (!URL.canParse(origin)) return false;
  const url = new URL(origin);
  const defaultPort = url.protocol === 'https:' ? /:443$/ : /:80$/;
  return url.host === host?.replace(defaultPort, '');
}

function refusalOf(req: IncomingMessage): string | null {
  if (!isModsHostAllowed(req.headers.host)) {
    return 'Host header not allowed. Set ENGY_MODS_URL to the address you use for mods.';
  }
  if (!isOwnOrigin(req)) return 'Request from another site refused.';
  return null;
}

function sendPage(res: ServerResponse, status: number, message: string): void {
  const escaped = message.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  // A page under /m/ already has the policy of its mod.
  if (!res.hasHeader('Content-Security-Policy')) {
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
  }
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(
    `<!doctype html><meta charset="utf-8"><title>Engy mods</title>` +
      `<body style="font:14px system-ui;padding:16px"><p>${escaped}</p>`,
  );
}

function openSession(req: IncomingMessage, res: ServerResponse, query: string): void {
  const ticket = new URLSearchParams(query).get('ticket') ?? '';
  const redeemed = redeemModTicket(ticket);
  if (!redeemed) {
    sendPage(res, 401, 'This link was used or has expired. Open the mod in Engy again.');
    return;
  }
  res.writeHead(302, {
    Location: redeemed.path,
    'Set-Cookie': modSessionCookies(
      redeemed.sessionId,
      redeemed.modId,
      publicProtocol(req) === 'https',
    ),
    'Cache-Control': 'no-store',
  });
  res.end();
}

function sendEngyJs(req: IncomingMessage, res: ServerResponse, engyOrigin: string): void {
  const source = buildEngyJs(engyOrigin);
  const etag = `"${createHash('sha256').update(source).digest('hex').slice(0, 16)}"`;
  res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('ETag', etag);
  if (req.headers['if-none-match'] === etag) res.writeHead(304).end();
  else res.end(req.method === 'HEAD' ? undefined : source);
}

function proxyTarget(
  req: IncomingMessage,
  mod: ModInfo,
  route: ModRoute,
  pagePolicy: string,
): ProxyTarget | null {
  const port = getRunningModPort(mod.id);
  if (port === null) return null;
  return {
    port,
    prefix: route.prefix,
    keepBasePath: mod.server?.keepBasePath ?? false,
    url: route.urlPath + route.query,
    pagePolicy,
    protocol: publicProtocol(req),
  };
}

function policyFor(
  req: IncomingMessage,
  modId: string,
  internet: boolean,
  engyOrigin: string | null,
): string {
  const modsOrigin = `${publicProtocol(req)}://${req.headers.host}`;
  return modPagePolicy({ modsOrigin, modId, internet, engyOrigin });
}

async function handleModRequest(
  state: AppState,
  req: IncomingMessage,
  res: ServerResponse,
  route: ModRoute,
): Promise<void> {
  const session = getModSession(req.headers.cookie, route.modId);
  const engyOrigin = session?.engyOrigin ?? null;
  res.setHeader('Content-Security-Policy', policyFor(req, route.modId, false, engyOrigin));
  res.setHeader('X-Content-Type-Options', 'nosniff');

  const refusal = refusalOf(req);
  if (refusal) return sendPage(res, 403, refusal);
  if (!session) return sendPage(res, 401, NO_SESSION);

  const mod = await getModById(state, route.modId);
  if (!mod) return sendPage(res, 404, 'This mod does not exist. Reload Engy.');
  const policy = policyFor(req, mod.id, mod.internet, engyOrigin);
  res.setHeader('Content-Security-Policy', policy);
  if (mod.kind === 'static') return serveModFile(req, res, { mod, ...route }, state);

  const target = proxyTarget(req, mod, route, policy);
  if (!target) return sendPage(res, 502, 'The mod server is not running. Press Start in Engy.');
  proxyRequest(req, res, target, (message) =>
    sendPage(res, 502, `The mod server does not answer: ${message}`),
  );
}

async function handleRequest(
  state: AppState,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const { urlPath, query } = splitUrl(req.url ?? '/');
  const route = parseModRoute(urlPath, query);
  if (route) return handleModRequest(state, req, res, route);

  const refusal = refusalOf(req);
  if (refusal) return sendPage(res, 403, refusal);
  if (urlPath === '/_open') return openSession(req, res, query);
  if (urlPath !== '/engy.js') return sendPage(res, 404, 'Not found.');

  const session = getModSession(req.headers.cookie);
  if (!session) return sendPage(res, 401, NO_SESSION);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', `frame-ancestors ${session.engyOrigin}`);
  sendEngyJs(req, res, session.engyOrigin);
}

function endUpgrade(socket: Duplex, status: string): void {
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
}

async function handleUpgrade(
  state: AppState,
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
): Promise<void> {
  if (refusalOf(req)) return endUpgrade(socket, '403 Forbidden');
  const { urlPath, query } = splitUrl(req.url ?? '/');
  const route = parseModRoute(urlPath, query);
  if (!route) return endUpgrade(socket, '404 Not Found');
  const session = getModSession(req.headers.cookie, route.modId);
  if (!session) return endUpgrade(socket, '401 Unauthorized');
  const mod = await getModById(state, route.modId);
  if (mod?.kind !== 'server') return endUpgrade(socket, '404 Not Found');

  const policy = policyFor(req, mod.id, mod.internet, session.engyOrigin);
  const target = proxyTarget(req, mod, route, policy);
  if (!target) return endUpgrade(socket, '502 Bad Gateway');
  proxyUpgrade(req, socket, head, target);
}

export function startModHost(
  state: AppState,
  { port, bindHost }: { port: number; bindHost: string },
): http.Server {
  getModsUrl();
  const server = http.createServer((req, res) => {
    handleRequest(state, req, res).catch((err: unknown) => {
      const status = err instanceof ModFileError ? err.status : 500;
      if (status === 500) console.error(`[mods] ${req.method} ${req.url} failed:`, err);
      if (res.headersSent) res.destroy();
      else sendPage(res, status, err instanceof Error ? err.message : String(err));
    });
  });
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    handleUpgrade(state, req, socket, head).catch((err: unknown) => {
      console.error(`[mods] upgrade ${req.url} failed:`, err);
      socket.destroy();
    });
  });
  // Mods are optional: a busy port must not stop Engy.
  server.on('error', (err) => {
    console.error(
      `[mods] Cannot serve mods on ${bindHost}:${port}: ${err.message}. ` +
        `Set ENGY_MODS_PORT to a free port.`,
    );
  });
  server.listen(port, bindHost, () => console.log(`> Mods on port ${port}`));
  return server;
}
