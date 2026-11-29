import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { router, publicProcedure } from '../trpc';
import { dispatchFileSearch } from '../../ws/server';
import { updateAndEmbed } from '../../search/indexer';
import { isImagePath, isTextPath } from '@/lib/file-types';
import { readImageAsDataUri } from '../../files/image';
import { getAllowedRoots, assertWithinAllowedRoots } from '../../lib/path-security';

const MAX_SEARCH_DIRS = 100;

const MAX_DEPTH = 5;
const MAX_TEXT_BYTES = 2_000_000;

const INDEXED_COLLECTIONS = ['system', 'docs', 'projects', 'memory'] as const;
type IndexedCollection = (typeof INDEXED_COLLECTIONS)[number];

/**
 * Detect which knowledge collection a dirPath belongs to.
 * Returns the collection name if the dirPath ends with one of the four
 * collection directories (or is a subdirectory thereof), otherwise null.
 */
function detectCollection(dirPath: string): IndexedCollection | null {
  const normalized = dirPath.replace(/\\/g, '/').replace(/\/$/, '');
  for (const col of INDEXED_COLLECTIONS) {
    if (normalized.endsWith(`/${col}`) || normalized.includes(`/${col}/`)) {
      return col;
    }
  }
  return null;
}

/**
 * Best-effort reindex of the collection a workspace path belongs to.
 * Reindex failures are logged but never surfaced — they must not fail the
 * triggering file write/delete.
 */
async function reindexCollection(workspaceSlug: string, dirPath: string): Promise<void> {
  const collection = detectCollection(dirPath);
  if (!collection) return;
  try {
    await updateAndEmbed(workspaceSlug, collection);
  } catch (err) {
    console.error('[dir] reindex failed', err);
  }
}

function validatePath(base: string, target: string): string {
  if (path.isAbsolute(target)) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: `Absolute paths not allowed: ${target}` });
  }
  const resolved = path.resolve(base, target);
  const rel = path.relative(base, resolved);
  if (rel.startsWith('..')) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: `Path traversal detected: ${target}` });
  }
  return resolved;
}

function hasMdFiles(dirPath: string, depth: number): boolean {
  if (depth <= 0) return false;
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith('.md')) return true;
      if (entry.isDirectory() && hasMdFiles(path.join(dirPath, entry.name), depth - 1)) return true;
    }
  } catch {
    // ignore unreadable subdirs
  }
  return false;
}

function collectMarkdownFilesAndDirs(
  rootDir: string,
  currentDir: string,
  depth: number,
): { files: { path: string; mtime: number }[]; dirs: string[] } {
  if (depth <= 0) return { files: [], dirs: [] };
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return { files: [], dirs: [] };
  }

  const files: { path: string; mtime: number }[] = [];
  const dirs: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isFile()) {
      try {
        const stat = fs.statSync(fullPath);
        files.push({ path: path.relative(rootDir, fullPath), mtime: stat.mtimeMs });
      } catch {
        // file may have been deleted between readdir and stat
      }
    } else if (entry.isDirectory()) {
      const sub = collectMarkdownFilesAndDirs(rootDir, fullPath, depth - 1);
      files.push(...sub.files);
      dirs.push(...sub.dirs);
      if (sub.files.length === 0) {
        dirs.push(path.relative(rootDir, fullPath));
      }
    }
  }
  return { files, dirs };
}

function listDir(dirPath: string): { dirs: string[]; files: string[] } {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    throw new TRPCError({ code: 'NOT_FOUND', message: `Cannot read directory: ${dirPath}` });
  }

  const dirs: string[] = [];
  const files: string[] = [];

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (entry.isFile() && entry.name.endsWith('.md')) {
      files.push(entry.name);
    } else if (entry.isDirectory() && hasMdFiles(path.join(dirPath, entry.name), MAX_DEPTH - 1)) {
      dirs.push(entry.name);
    }
  }

  return { dirs: dirs.sort(), files: files.sort() };
}

export const dirRouter = router({
  home: publicProcedure.query(() => ({ path: os.homedir() })),

  listFiles: publicProcedure.input(z.object({ dirPath: z.string().min(1) })).query(({ input }) => {
    assertWithinAllowedRoots(input.dirPath);
    if (!fs.existsSync(input.dirPath)) {
      throw new TRPCError({ code: 'NOT_FOUND', message: `Directory not found: ${input.dirPath}` });
    }
    const stat = fs.statSync(input.dirPath);
    if (!stat.isDirectory()) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: `Not a directory: ${input.dirPath}` });
    }
    const result = collectMarkdownFilesAndDirs(input.dirPath, input.dirPath, MAX_DEPTH);
    return {
      files: result.files.sort((a, b) => a.path.localeCompare(b.path)),
      dirs: result.dirs.sort(),
    };
  }),

  list: publicProcedure.input(z.object({ dirPath: z.string().min(1) })).query(({ input }) => {
    assertWithinAllowedRoots(input.dirPath);
    if (!fs.existsSync(input.dirPath)) {
      throw new TRPCError({ code: 'NOT_FOUND', message: `Directory not found: ${input.dirPath}` });
    }
    const stat = fs.statSync(input.dirPath);
    if (!stat.isDirectory()) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: `Not a directory: ${input.dirPath}` });
    }
    return listDir(input.dirPath);
  }),

  read: publicProcedure
    .input(z.object({ dirPath: z.string().min(1), filePath: z.string().min(1) }))
    .query(({ input }) => {
      assertWithinAllowedRoots(input.dirPath);
      if (!isTextPath(input.filePath)) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: `File is not a readable text file` });
      }
      const resolved = validatePath(input.dirPath, input.filePath);
      if (!fs.existsSync(resolved)) {
        throw new TRPCError({ code: 'NOT_FOUND', message: `File not found: ${input.filePath}` });
      }
      const stat = fs.statSync(resolved);
      if (!stat.isFile()) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: `Not a file: ${input.filePath}` });
      }
      if (stat.size > MAX_TEXT_BYTES) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: `File is too large to preview` });
      }
      return { content: fs.readFileSync(resolved, 'utf-8') };
    }),

  // Mirrors `read` (existence check → NOT_FOUND, other failures → BAD_REQUEST),
  // but returns image bytes as a base64 data URI for previewing rather than text.
  readImage: publicProcedure
    .input(z.object({ dirPath: z.string().min(1), filePath: z.string().min(1) }))
    .query(({ input }) => {
      assertWithinAllowedRoots(input.dirPath);
      if (!isImagePath(input.filePath)) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `Not a supported image: ${input.filePath}`,
        });
      }
      const resolved = validatePath(input.dirPath, input.filePath);
      if (!fs.existsSync(resolved)) {
        throw new TRPCError({ code: 'NOT_FOUND', message: `File not found: ${input.filePath}` });
      }
      try {
        return { dataUri: readImageAsDataUri(resolved, input.filePath) };
      } catch (e) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: e instanceof Error ? e.message : String(e),
        });
      }
    }),

  write: publicProcedure
    .input(
      z.object({
        dirPath: z.string().min(1),
        filePath: z.string().min(1),
        content: z.string().max(10_000_000), // 10 MB cap, matches file.write
        workspaceSlug: z.string().optional(),
        createOnly: z.boolean().optional(),
      }),
    )
    .mutation(async ({ input }) => {
      assertWithinAllowedRoots(input.dirPath);
      if (!isTextPath(input.filePath)) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: `File is not a writable text file` });
      }
      const resolved = validatePath(input.dirPath, input.filePath);
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      try {
        fs.writeFileSync(resolved, input.content, {
          encoding: 'utf-8',
          flag: input.createOnly ? 'wx' : 'w',
        });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') {
          throw new TRPCError({
            code: 'CONFLICT',
            message: `"${input.filePath}" already exists. Pick another name or open the existing file.`,
          });
        }
        throw e;
      }

      if (input.workspaceSlug) {
        await reindexCollection(input.workspaceSlug, input.dirPath);
      }

      return { success: true };
    }),

  mkdir: publicProcedure
    .input(z.object({ dirPath: z.string().min(1), subDir: z.string().min(1) }))
    .mutation(({ input }) => {
      assertWithinAllowedRoots(input.dirPath);
      const resolved = validatePath(input.dirPath, input.subDir);
      fs.mkdirSync(resolved, { recursive: true });
      return { success: true };
    }),

  deleteFile: publicProcedure
    .input(
      z.object({
        dirPath: z.string().min(1),
        filePath: z.string().min(1),
        workspaceSlug: z.string().optional(),
      }),
    )
    .mutation(async ({ input }) => {
      assertWithinAllowedRoots(input.dirPath);
      const resolved = validatePath(input.dirPath, input.filePath);
      if (!fs.existsSync(resolved)) {
        throw new TRPCError({ code: 'NOT_FOUND', message: `File not found: ${input.filePath}` });
      }
      const stat = fs.statSync(resolved);
      if (!stat.isFile()) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: `Not a file: ${input.filePath}` });
      }
      fs.unlinkSync(resolved);

      if (input.workspaceSlug) {
        await reindexCollection(input.workspaceSlug, input.dirPath);
      }

      return { success: true };
    }),

  deleteDir: publicProcedure
    .input(z.object({ dirPath: z.string().min(1), subDir: z.string().min(1) }))
    .mutation(({ input }) => {
      assertWithinAllowedRoots(input.dirPath);
      const resolved = validatePath(input.dirPath, input.subDir);
      if (resolved === path.resolve(input.dirPath)) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Cannot delete root directory' });
      }
      if (!fs.existsSync(resolved)) {
        throw new TRPCError({ code: 'NOT_FOUND', message: `Directory not found: ${input.subDir}` });
      }
      const stat = fs.statSync(resolved);
      if (!stat.isDirectory()) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: `Not a directory: ${input.subDir}` });
      }
      fs.rmSync(resolved, { recursive: true, force: true });
      return { success: true };
    }),

  renameFile: publicProcedure
    .input(
      z.object({
        dirPath: z.string().min(1),
        oldPath: z.string().min(1),
        newPath: z.string().min(1),
      }),
    )
    .mutation(({ input }) => {
      assertWithinAllowedRoots(input.dirPath);
      const resolvedOld = validatePath(input.dirPath, input.oldPath);
      const resolvedNew = validatePath(input.dirPath, input.newPath);
      if (!fs.existsSync(resolvedOld)) {
        throw new TRPCError({ code: 'NOT_FOUND', message: `File not found: ${input.oldPath}` });
      }
      if (!fs.statSync(resolvedOld).isFile()) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: `Not a file: ${input.oldPath}` });
      }
      if (fs.existsSync(resolvedNew)) {
        throw new TRPCError({ code: 'CONFLICT', message: `File already exists: ${input.newPath}` });
      }
      fs.mkdirSync(path.dirname(resolvedNew), { recursive: true });
      fs.renameSync(resolvedOld, resolvedNew);
      return { success: true };
    }),

  renameDir: publicProcedure
    .input(
      z.object({
        dirPath: z.string().min(1),
        oldSubDir: z.string().min(1),
        newSubDir: z.string().min(1),
      }),
    )
    .mutation(({ input }) => {
      assertWithinAllowedRoots(input.dirPath);
      const resolvedOld = validatePath(input.dirPath, input.oldSubDir);
      const resolvedNew = validatePath(input.dirPath, input.newSubDir);
      if (!fs.existsSync(resolvedOld)) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: `Directory not found: ${input.oldSubDir}`,
        });
      }
      const stat = fs.statSync(resolvedOld);
      if (!stat.isDirectory()) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `Not a directory: ${input.oldSubDir}`,
        });
      }
      if (fs.existsSync(resolvedNew)) {
        throw new TRPCError({
          code: 'CONFLICT',
          message: `Directory already exists: ${input.newSubDir}`,
        });
      }
      fs.mkdirSync(path.dirname(resolvedNew), { recursive: true });
      fs.renameSync(resolvedOld, resolvedNew);
      return { success: true };
    }),

  searchRepoFiles: publicProcedure
    .input(
      z.object({
        dirs: z.array(z.string().min(1)).min(1).max(MAX_SEARCH_DIRS),
        query: z.string(),
        limit: z.number().min(1).max(50).default(20),
      }),
    )
    .query(async ({ input, ctx }) => {
      const roots = getAllowedRoots();
      for (const dir of input.dirs) {
        assertWithinAllowedRoots(dir, roots);
      }
      const results = await dispatchFileSearch(input.dirs, input.query, input.limit, ctx.state);
      return { results };
    }),
});
