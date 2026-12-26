import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { AppState } from '../trpc/context';
import { dispatchFileReadRange } from '../ws/server';

const CHUNK_BYTES = 1024 * 1024;

export interface ServedFile {
  size: number;
  mtimeMs: number;
  read(offset: number, length: number): Promise<Buffer>;
  close(): Promise<void>;
}

/** A file the daemon reads. The daemon checks the real path against `containerDir`. */
export async function openDaemonFile(
  containerDir: string,
  relative: string,
  state: AppState,
): Promise<ServedFile> {
  const readRange = (offset: number, length: number) =>
    dispatchFileReadRange(containerDir, relative, offset, length, state);
  const head = await readRange(0, 0);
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

export function etagOf(file: ServedFile): string {
  return `"${file.size}-${file.mtimeMs}"`;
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

export async function readAll(file: ServedFile): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of readChunks(file, { start: 0, end: file.size - 1 })) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Answers byte ranges and, with an `etag`, revalidation. The caller sets the other headers. */
export async function sendRange(
  req: IncomingMessage,
  res: ServerResponse,
  file: ServedFile,
  etag: string | null,
): Promise<void> {
  res.setHeader('Accept-Ranges', 'bytes');
  if (etag) {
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
