import { createHmac } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { getNetworkConfig, safeEqual } from '../lib/network-config';

const COOKIE_PREFIX = 'engy_media_';
const DOMAIN = 'engy-media-session';

/** Cookies ignore the port, so two Engy instances on one host need different names. */
function cookieName(req: IncomingMessage): string {
  return `${COOKIE_PREFIX}${req.socket.localPort}`;
}

/** Derived from the Engy token, so the server stores nothing and a new token ends it. */
function cookieValue(): string | null {
  const { token } = getNetworkConfig();
  return token ? createHmac('sha256', token).update(DOMAIN).digest('hex') : null;
}

function cookieHeader(req: IncomingMessage, value: string, extra: string[] = []): string {
  const attributes = [
    `${cookieName(req)}=${value}`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/api/media',
    ...extra,
  ];
  const protocol = req.headers['x-forwarded-proto'];
  if (typeof protocol === 'string' && protocol.startsWith('https')) attributes.push('Secure');
  return attributes.join('; ');
}

/** Null in `none` mode, where no cookie is needed. */
export function mediaSessionCookie(req: IncomingMessage): string | null {
  const value = cookieValue();
  return value ? cookieHeader(req, value) : null;
}

export function clearedMediaSessionCookie(req: IncomingMessage): string {
  return cookieHeader(req, '', ['Max-Age=0']);
}

export function hasMediaSession(req: IncomingMessage): boolean {
  const expected = cookieValue();
  if (!expected) return false;
  const name = cookieName(req);
  return (req.headers.cookie?.split(';') ?? []).some((part) => {
    const [key, value] = part.trim().split('=');
    return key === name && value !== undefined && safeEqual(value, expected);
  });
}
