import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { isPathInside } from '../lib/path-inside';
import type { AppState } from '../trpc/context';
import { dispatchFileReadRange } from '../ws/server';
import { bundleModScript } from './bundle';
import type { ModInfo } from './loader';
import { mimeTypeOf } from './mime';

const CHUNK_BYTES = 1024 * 1024;
const INDEX_FILE = 'index.html';
const BUNDLED = /\.tsx?$/i;

interface ServedFile {
  size: number;
  mtimeMs: number;
  read(offset: number, length: number): Promise<Buffer>;
  close(): Promise<void>;
}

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
  const readRange = (offset: number, length: number) =>
    dispatchFileReadRange(mod.containerDir, relative, offset, length, state);

  let head: { size: number; mtimeMs: number };
  try {
    head = await readRange(0, 0);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes('Not a file')) throw new FolderError();
    if (message.includes('ENOENT') || message.includes('ENOTDIR')) {
      throw new ModFileError(404, 'File not found.');
    }
    throw new ModFileError(502, `Engy cannot read this file: ${message}`);
  }

  return {
    size: head.size,
    mtimeMs: head.mtimeMs,
    read: async (offset, length) => {
      const chunk = await readRange(offset, length);
      if (chunk.size !== head.size || chunk.mtimeMs !== head.mtimeMs) {
        throw new Error(`${relative} changed while it was served`);
      }
      return Buffer.from(chunk.base64, 'base64');
    },
    close: async () => {},
  };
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

type ByteRange = { start: number; end: number };

/** Null means "send the whole file": no header, or a form this server does not serve. */
function parseRange(header: string | undefined, size: number): ByteRange | null | 'unsatisfiable' {
  const match = header?.match(/^bytes=(\d*)-(\d*)$/);
  if (!match) return null;
  const [, first, last] = match;
  if (!first && !last) return null;
  if (!first) {
    const length = Math.min(Number(last), size);
    return length > 0 ? { start: size - length, end: size - 1 } : 'unsatisfiable';
  }
  const start = Number(first);
  if (last && Number(last) < start) return null;
  if (start >= size) return 'unsatisfiable';
  return { start, end: last ? Math.min(Number(last), size - 1) : size - 1 };
}

async function* readChunks(file: ServedFile, { start, end }: ByteRange) {
  let offset = start;
  while (offset <= end) {
    const chunk = await file.read(offset, Math.min(CHUNK_BYTES, end - offset + 1));
    if (chunk.length === 0) throw new Error('The file became shorter while it was served');
    offset += chunk.length;
    yield chunk;
  }
}

async function sendFile(
  req: IncomingMessage,
  res: ServerResponse,
  file: ServedFile,
  filePath: string,
): Promise<void> {
  const type = mimeTypeOf(filePath);
  const isHtml = type.startsWith('text/html');
  const etag = `"${file.size}-${file.mtimeMs}"`;
  res.setHeader('Content-Type', type);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', isHtml ? 'no-store' : 'no-cache');
  if (!isHtml) {
    res.setHeader('ETag', etag);
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304).end();
      return;
    }
  }

  const ifRange = req.headers['if-range'];
  const range = ifRange && ifRange !== etag ? null : parseRange(req.headers.range, file.size);
  if (range === 'unsatisfiable') {
    res.writeHead(416, { 'Content-Range': `bytes */${file.size}` }).end();
    return;
  }
  const { start, end } = range ?? { start: 0, end: file.size - 1 };
  if (range) res.setHeader('Content-Range', `bytes ${start}-${end}/${file.size}`);
  res.writeHead(range ? 206 : 200, { 'Content-Length': end - start + 1 });
  if (req.method === 'HEAD' || end < start) {
    res.end();
    return;
  }
  // A failed read or a closed client ends the response; the headers are already out.
  await pipeline(Readable.from(readChunks(file, { start, end })), res).catch(() => {});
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
    const chunks: Buffer[] = [];
    for await (const chunk of readChunks(file, { start: 0, end: file.size - 1 })) {
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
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
