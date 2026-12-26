import path from 'node:path';
import { mediaKind } from '@/lib/file-types';
import type { AppState, DirListResult } from '../trpc/context';
import { dispatchModDirList } from '../ws/server';

const MAX_FILES = 2000;
const MAX_FOLDERS = 1000;
const MAX_DEPTH = 10;
const BATCH_SIZE = 8;

interface MediaListFile {
  /** Relative to the listed folder, with `/`. */
  path: string;
  mtime: number;
}

interface MediaListing {
  files: MediaListFile[];
  truncated: boolean;
}

const collator = new Intl.Collator(undefined, { numeric: true });

function byFolderThenName(a: MediaListFile, b: MediaListFile): number {
  return (
    collator.compare(path.posix.dirname(a.path), path.posix.dirname(b.path)) ||
    collator.compare(path.posix.basename(a.path), path.posix.basename(b.path))
  );
}

function isSkippedDir(name: string): boolean {
  return name.startsWith('.') || name === 'node_modules';
}

/** Null for a subfolder that cannot be read. A root that cannot be read is an error. */
async function listFolder(
  state: AppState,
  root: string,
  folder: string,
): Promise<DirListResult | null> {
  try {
    return await dispatchModDirList(root, path.join(root, folder), state);
  } catch (err) {
    if (folder === '') throw err;
    return null;
  }
}

/** Breadth first, so a list that hits a limit keeps the folders nearest to the root. */
export async function listMedia(
  state: AppState,
  dir: string,
  recursive = true,
): Promise<MediaListing> {
  const files: MediaListFile[] = [];
  let truncated = false;
  let folderCount = 0;
  let level = [''];

  const finish = () => ({ files: files.sort(byFolderThenName), truncated });

  for (let depth = 0; level.length > 0; depth++) {
    if (depth > MAX_DEPTH) {
      truncated = true;
      break;
    }
    const folders = level.slice(0, MAX_FOLDERS - folderCount);
    if (folders.length < level.length) truncated = true;
    folderCount += folders.length;
    level = [];

    for (let start = 0; start < folders.length; start += BATCH_SIZE) {
      const batch = folders.slice(start, start + BATCH_SIZE);
      const listings = await Promise.all(batch.map((folder) => listFolder(state, dir, folder)));
      for (const [index, listing] of listings.entries()) {
        if (!listing) continue;
        const folder = batch[index];
        const media = listing.files
          .filter((file) => mediaKind(file.name))
          .sort((a, b) => collator.compare(a.name, b.name));
        for (const { name, mtime } of media) {
          if (files.length === MAX_FILES) {
            truncated = true;
            return finish();
          }
          files.push({ path: path.posix.join(folder, name), mtime });
        }
        if (!recursive) continue;
        const subfolders = listing.dirs
          .filter((name) => !isSkippedDir(name))
          .sort(collator.compare);
        level.push(...subfolders.map((name) => path.posix.join(folder, name)));
      }
    }
  }
  return finish();
}
