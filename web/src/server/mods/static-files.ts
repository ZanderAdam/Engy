import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { isPathInside } from '../lib/path-inside';
import { etagOf, openDaemonFile, readAll, sendRange, type ServedFile } from '../lib/serve-range';
import type { AppState } from '../trpc/context';
import { bundleModScript } from './bundle';
import type { ModInfo } from './loader';
import { mimeTypeOf } from './mime';

const INDEX_FILE = 'index.html';
const BUNDLED = /\.tsx?$/i;

export class ModFileError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

class FolderError extends Error {}

/** Refuses `..`, dot files such as `.git`, and a segment that hides a separator. */
function assertServable(segment: string): string {
  if (segment.startsWith('.') || /[/\\\0]/.test(segment)) {
    throw new ModFileError(403, 'This path is not served. Dot files and ".." are blocked.');
  }
  return segment;
}

function decodeSegments(urlPath: string): string[] {
  return urlPath
    .split('/')
    .filter(Boolean)
    .map((segment) => {
      let decoded: string;
      try {
        decoded = decodeURIComponent(segment);
      } catch {
        throw new ModFileError(400, 'The path has a bad escape.');
      }
      return assertServable(decoded);
    });
}

async function openRepoFile(mod: ModInfo, filePath: string, state: AppState): Promise<ServedFile> {
  const relative = path.relative(mod.containerDir, filePath);
  try {
    return await openDaemonFile(mod.containerDir, relative, state);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes('Not a file')) throw new FolderError();
    if (message.includes('ENOENT') || message.includes('ENOTDIR')) {
      throw new ModFileError(404, 'File not found.');
    }
    throw new ModFileError(502, `Engy cannot read this file: ${message}`);
  }
}

/** Checks the file that is open, so a symlink swapped in after a check cannot be served. */
async function assertContained(containerDir: string, openPath: string): Promise<void> {
  const container = await realpath(containerDir);
  const real = await realpath(openPath);
  const inGitDir = path.relative(container, real).split(path.sep).includes('.git');
  if (!isPathInside(container, real) || inGitDir) {
    throw new ModFileError(403, 'This file points outside the folder that holds the mod.');
  }
}

async function openLocalFile(mod: ModInfo, filePath: string): Promise<ServedFile> {
  let handle;
  try {
    // O_NONBLOCK: opening a FIFO would otherwise block until a writer appears.
    handle = await open(filePath, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') throw new ModFileError(404, 'File not found.');
    throw err;
  }
  let info;
  try {
    info = await handle.stat();
    if (info.isDirectory()) throw new FolderError();
    if (!info.isFile()) throw new ModFileError(404, 'File not found.');
    const openPath = process.platform === 'linux' ? `/proc/self/fd/${handle.fd}` : filePath;
    await assertContained(mod.containerDir, openPath);
  } catch (err) {
    await handle.close();
    throw err;
  }
  return {
    size: info.size,
    mtimeMs: info.mtimeMs,
    read: async (offset, length) => {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, offset);
      return buffer.subarray(0, bytesRead);
    },
    close: () => handle.close(),
  };
}

function openModFile(mod: ModInfo, filePath: string, state: AppState): Promise<ServedFile> {
  return mod.source === 'repo' ? openRepoFile(mod, filePath, state) : openLocalFile(mod, filePath);
}

async function sendFile(
  req: IncomingMessage,
  res: ServerResponse,
  file: ServedFile,
  filePath: string,
): Promise<void> {
  const type = mimeTypeOf(filePath);
  const isHtml = type.startsWith('text/html');
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', isHtml ? 'no-store' : 'no-cache');
  await sendRange(req, res, file, isHtml ? null : etagOf(file));
}

async function readWholeSource(
  mod: ModInfo,
  relPath: string,
  state: AppState,
): Promise<Buffer | null> {
  const segments = relPath.split('/').map(assertServable);
  let file: ServedFile;
  try {
    file = await openModFile(mod, path.join(mod.rootDir, ...segments), state);
  } catch (err) {
    if (err instanceof FolderError) return null;
    if (err instanceof ModFileError && err.status === 404) return null;
    throw err;
  }
  try {
    return await readAll(file);
  } finally {
    await file.close();
  }
}

async function sendBundle(
  req: IncomingMessage,
  res: ServerResponse,
  mod: ModInfo,
  relPath: string,
  state: AppState,
): Promise<void> {
  const script = await bundleModScript(mod, relPath, (file) => readWholeSource(mod, file, state));
  if (script === null) throw new ModFileError(404, 'File not found.');
  const etag = `"${createHash('sha256').update(script).digest('hex').slice(0, 16)}"`;
  res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('ETag', etag);
  if (req.headers['if-none-match'] === etag) res.writeHead(304).end();
  else res.end(req.method === 'HEAD' ? undefined : script);
}

function redirectToFolder(res: ServerResponse, urlPath: string, query: string): void {
  res.writeHead(301, { Location: `${urlPath}/${query}`, 'Cache-Control': 'no-store' }).end();
}

export async function serveModFile(
  req: IncomingMessage,
  res: ServerResponse,
  { mod, urlPath, rest, query }: { mod: ModInfo; urlPath: string; rest: string; query: string },
  state: AppState,
): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    throw new ModFileError(405, 'A static mod answers only GET and HEAD.');
  }
  const segments = decodeSegments(rest);
  if (urlPath.endsWith('/')) segments.push(INDEX_FILE);
  else if (segments.length === 0) return redirectToFolder(res, urlPath, query);

  const relPath = segments.join('/');
  if (BUNDLED.test(relPath)) return sendBundle(req, res, mod, relPath, state);

  const filePath = path.join(mod.rootDir, ...segments);
  let file: ServedFile;
  try {
    file = await openModFile(mod, filePath, state);
  } catch (err) {
    if (err instanceof FolderError) return redirectToFolder(res, urlPath, query);
    throw err;
  }
  try {
    await sendFile(req, res, file, filePath);
  } finally {
    await file.close();
  }
}
