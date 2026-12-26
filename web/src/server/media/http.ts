import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { TRPCError } from '@trpc/server';
import { mediaKind, mediaMimeType } from '@/lib/file-types';
import { MEDIA_API_PATH } from '@/lib/media';
import {
  extractRequestToken,
  isHostAllowed,
  isOriginAllowed,
  isRequestAuthorized,
  isTokenValid,
} from '../lib/network-config';
import { etagOf, openDaemonFile, sendRange, type ServedFile } from '../lib/serve-range';
import type { AppState } from '../trpc/context';
import { hasGitSegment, resolveMediaDir } from './paths';
import { makePreview } from './preview';
import { clearedMediaSessionCookie, hasMediaSession, mediaSessionCookie } from './session';

const FILE_POLICY = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

class MediaError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function isMediaPath(pathname: string): boolean {
  return pathname.startsWith(`${MEDIA_API_PATH}/`);
}

function sendError(res: ServerResponse, status: number, message: string): void {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ error: message }));
}

function toMediaError(err: unknown): MediaError {
  if (err instanceof MediaError) return err;
  const message = err instanceof Error ? err.message : String(err);
  if (err instanceof TRPCError) {
    return new MediaError(err.code === 'BAD_REQUEST' ? 400 : 403, message);
  }
  if (/ENOENT|ENOTDIR|Not a file/.test(message)) return new MediaError(404, 'File not found.');
  if (
    /outside allowed workspace roots|A mod cannot use|Path traversal|EACCES|EPERM|ELOOP/.test(
      message,
    )
  ) {
    return new MediaError(403, 'Engy does not serve this file.');
  }
  if (message.includes('No daemon connected')) {
    return new MediaError(503, 'The Engy client is not connected.');
  }
  console.error('[media] Could not serve a file:', err);
  return new MediaError(502, 'Engy cannot read this file.');
}

function assertMethod(req: IncomingMessage, res: ServerResponse, allowed: string[]): void {
  if (allowed.includes(req.method ?? '')) return;
  res.setHeader('Allow', allowed.join(', '));
  throw new MediaError(405, `Use ${allowed.join(' or ')}.`);
}

function handleSession(req: IncomingMessage, res: ServerResponse): void {
  assertMethod(req, res, ['POST', 'DELETE']);
  if (req.method === 'DELETE') {
    res.setHeader('Set-Cookie', clearedMediaSessionCookie(req));
    // Files with a version are cached for a year, and a signed-out browser must not show them.
    res.setHeader('Clear-Site-Data', '"cache"');
  } else {
    if (!isRequestAuthorized(req)) throw new MediaError(401, 'Unauthorized');
    const cookie = mediaSessionCookie(req);
    if (cookie) res.setHeader('Set-Cookie', cookie);
  }
  res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
}

function parseFileRequest(params: URLSearchParams): {
  dir: string;
  relative: string;
  type: string;
} {
  const dir = params.get('dir');
  const relative = params.get('path');
  if (!dir || !relative) throw new MediaError(400, 'Give both "dir" and "path".');
  if (path.isAbsolute(relative) || relative.includes('\0') || relative.split('/').includes('..')) {
    throw new MediaError(400, 'Give "path" relative to "dir", without "..".');
  }
  if (hasGitSegment(relative)) throw new MediaError(403, 'A .git folder is not served.');
  const type = mediaMimeType(relative);
  if (!type) throw new MediaError(415, 'Only images and videos are served.');
  return { dir: resolveMediaDir(dir), relative, type };
}

async function previewOf(
  req: IncomingMessage,
  res: ServerResponse,
  file: ServedFile,
): Promise<{ file: ServedFile; etag: string } | null> {
  const etag = `"${file.size}-${file.mtimeMs}-preview"`;
  // A match needs no new resize: sendRange answers 304 without a read.
  if (req.headers['if-none-match'] === etag) return { file, etag };
  const preview = await makePreview(file, () => res.destroyed);
  if (!preview) return null;
  return {
    etag,
    file: {
      size: preview.length,
      mtimeMs: file.mtimeMs,
      read: async (offset, length) => preview.subarray(offset, offset + length),
      close: async () => {},
    },
  };
}

async function sendMediaFile(
  state: AppState,
  req: IncomingMessage,
  res: ServerResponse,
  params: URLSearchParams,
): Promise<void> {
  const { dir, relative, type } = parseFileRequest(params);
  const file = await openDaemonFile(dir, relative, state);
  const wantsPreview =
    params.get('preview') === '1' && mediaKind(relative) === 'image' && type !== 'image/svg+xml';
  const preview = wantsPreview ? await previewOf(req, res, file) : null;
  if (res.destroyed) return;

  res.setHeader('Content-Type', preview ? 'image/webp' : type);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', FILE_POLICY);
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader(
    'Cache-Control',
    params.has('v') ? 'private, max-age=31536000, immutable' : 'private, no-cache',
  );
  if (preview) await sendRange(req, res, preview.file, preview.etag);
  else await sendRange(req, res, file, etagOf(file));
}

async function route(state: AppState, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const fetchSite = req.headers['sec-fetch-site'] as string | undefined;
  if (
    !isOriginAllowed(req.headers.origin, req.headers.host, fetchSite) ||
    !isHostAllowed(req.headers.host)
  ) {
    throw new MediaError(403, 'Requests from other web pages are not accepted.');
  }
  if (url.pathname === `${MEDIA_API_PATH}/session`) return handleSession(req, res);
  if (url.pathname !== `${MEDIA_API_PATH}/file`) throw new MediaError(404, 'Not found.');

  assertMethod(req, res, ['GET', 'HEAD']);
  if (!isTokenValid(extractRequestToken(req)) && !hasMediaSession(req)) {
    throw new MediaError(401, 'Unauthorized');
  }
  await sendMediaFile(state, req, res, url.searchParams);
}

/** Does its own auth: `<img>` and `<video>` cannot send the token header. */
export async function handleMediaRequest(
  state: AppState,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  try {
    await route(state, req, res);
  } catch (err) {
    const { status, message } = toMediaError(err);
    if (res.headersSent) res.destroy();
    else sendError(res, status, message);
  }
}
