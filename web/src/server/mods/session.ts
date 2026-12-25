import { randomBytes } from 'node:crypto';
import { getModsPort, getNetworkConfig } from '../lib/network-config';

const TICKET_TTL_MS = 60_000;
const COOKIE_PREFIX = 'engy_mods_';

interface ModSession {
  engyOrigin: string;
  modId: string;
}

interface Ticket extends ModSession {
  path: string;
  expiresAt: number;
}

interface Stores {
  /** A new Engy token drops every ticket and session made under the old one. */
  authToken: string | null;
  tickets: Map<string, Ticket>;
  sessions: Map<string, ModSession>;
}

// tRPC (Next's bundle) creates tickets and the mod host (custom server) redeems them.
const STORE_KEY = '__engy_mod_sessions__' as const;

/** Cookies ignore the port, so two Engy instances on one host need different names. */
function cookieName(): string {
  return `${COOKIE_PREFIX}${getModsPort()}`;
}

function stores(): Stores {
  const g = globalThis as { [STORE_KEY]?: Stores };
  const { token } = getNetworkConfig();
  if (g[STORE_KEY]?.authToken !== token) {
    g[STORE_KEY] = { authToken: token, tickets: new Map(), sessions: new Map() };
  }
  return g[STORE_KEY];
}

function randomId(): string {
  return randomBytes(32).toString('base64url');
}

function parseModPath(modPath: string): { modId: string; path: string } {
  const url = new URL(modPath, 'http://mods.invalid');
  const modId = url.pathname.match(/^\/m\/([a-z0-9_-]+)(\/|$)/i)?.[1];
  if (!modPath.startsWith('/m/') || !modId) {
    throw new Error(`Invalid mod page path "${modPath}". Use a path under /m/<mod id>/.`);
  }
  return { modId, path: url.pathname + url.search + url.hash };
}

export function createModTicket({
  engyOrigin,
  path,
}: {
  engyOrigin: string;
  path: string;
}): string {
  const { tickets } = stores();
  for (const [id, ticket] of tickets) {
    if (ticket.expiresAt <= Date.now()) tickets.delete(id);
  }
  const id = randomId();
  tickets.set(id, {
    ...parseModPath(path),
    engyOrigin: new URL(engyOrigin).origin,
    expiresAt: Date.now() + TICKET_TTL_MS,
  });
  return id;
}

export function redeemModTicket(
  ticketId: string,
): { sessionId: string; modId: string; path: string } | null {
  const { tickets, sessions } = stores();
  const ticket = tickets.get(ticketId);
  tickets.delete(ticketId);
  if (!ticket || ticket.expiresAt <= Date.now()) return null;
  const { engyOrigin, modId, path } = ticket;
  const sessionId = randomId();
  sessions.set(sessionId, { engyOrigin, modId });
  return { sessionId, modId, path };
}

/**
 * The session cookie goes only to the paths of its mod. A second copy goes to `/engy.js`,
 * which every mod loads. The mod path has no trailing slash, so `/m/<id>` gets it too.
 */
export function modSessionCookies(sessionId: string, modId: string, secure: boolean): string[] {
  return [`/m/${modId}`, '/engy.js'].map((cookiePath) => {
    const attributes = [
      `${cookieName()}=${sessionId}`,
      'HttpOnly',
      'SameSite=Strict',
      `Path=${cookiePath}`,
    ];
    if (secure) attributes.push('Secure');
    return attributes.join('; ');
  });
}

export function getModSession(cookieHeader: string | undefined, modId?: string): ModSession | null {
  const { sessions } = stores();
  for (const part of cookieHeader?.split(';') ?? []) {
    const [name, value] = part.trim().split('=');
    if (name !== cookieName()) continue;
    const session = sessions.get(value);
    if (session && (modId === undefined || session.modId === modId)) return session;
  }
  return null;
}

export function isEngyCookie(name: string): boolean {
  return name.startsWith(COOKIE_PREFIX) || /^(__Secure-|__Host-)?(authjs|next-auth)\./.test(name);
}

export function stripEngyCookies(cookieHeader: string): string {
  return cookieHeader
    .split(';')
    .map((part) => part.trim())
    .filter((part) => !isEngyCookie(part.split('=')[0]))
    .join('; ');
}
