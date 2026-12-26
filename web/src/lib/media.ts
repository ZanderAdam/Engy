import { z } from 'zod';

const pointSchema = z.object({ x: z.number(), y: z.number() });

/** Points are fractions (0 to 1) of the width and height of the media. */
export type MediaPoint = z.infer<typeof pointSchema>;

const MAX_POINTS = 5000;

export const mediaMarkSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(['pen', 'arrow', 'box', 'text']),
  color: z.string().regex(/^#[0-9a-f]{6}$/i),
  /** Line width, or text height, as a fraction of the longer side of the media. */
  size: z.number().positive().max(1),
  /** Pen: the whole line. Arrow: start and tip. Box: two corners. Text: top left. */
  points: z.array(pointSchema).min(1).max(MAX_POINTS),
  text: z.string().max(500).optional(),
  /** Seconds, for a video. */
  time: z.number().nonnegative().optional(),
});

export type MediaMark = z.infer<typeof mediaMarkSchema>;

/** `metadata` of a comment thread on media. A thread without a point is about the whole file. */
export interface MediaThreadMetadata {
  type: 'media';
  point?: MediaPoint;
  time?: number;
}

const DOCUMENT_SCHEME = 'media://';

export interface MediaRef {
  /** Absolute folder that the request may not leave. */
  dir: string;
  /** Path of the file relative to `dir`, with `/`. */
  path: string;
}

export function mediaAbsolutePath({ dir, path }: MediaRef): string {
  return `${dir.replace(/\/+$/, '')}/${path}`;
}

export function mediaDocumentPath(ref: MediaRef): string {
  return DOCUMENT_SCHEME + mediaAbsolutePath(ref);
}

export function mediaDocumentPrefix(dir: string): string {
  return `${DOCUMENT_SCHEME}${dir.replace(/\/+$/, '')}/`;
}

interface MediaUrlOptions {
  /** Change time from the list. A changed file gets a new URL, so the browser can keep the old one. */
  version?: number;
  preview?: boolean;
}

export const MEDIA_API_PATH = '/api/media';

export function mediaFileUrl({ dir, path }: MediaRef, options: MediaUrlOptions = {}): string {
  const params = new URLSearchParams({ dir, path });
  if (options.version !== undefined) params.set('v', String(options.version));
  if (options.preview) params.set('preview', '1');
  return `${MEDIA_API_PATH}/file?${params}`;
}

export function mediaPageHref(
  { workspaceSlug, projectSlug }: { workspaceSlug: string; projectSlug?: string },
  { dir, path }: { dir: string; path?: string },
): string {
  const params = new URLSearchParams({ dir });
  if (path) params.set('file', path);
  const base = projectSlug ? `/w/${workspaceSlug}/projects/${projectSlug}` : `/w/${workspaceSlug}`;
  return `${base}/media?${params}`;
}

export interface MarkEdit {
  add: MediaMark[];
  /** Mark ids. */
  remove: string[];
}

/** The same edit twice gives the same marks, so a save can be repeated. */
export function applyMarkEdit(marks: MediaMark[], { add, remove }: MarkEdit): MediaMark[] {
  const replaced = new Set([...remove, ...add.map((mark) => mark.id)]);
  return [...marks.filter((mark) => !replaced.has(mark.id)), ...add];
}
