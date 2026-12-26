import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { CUSTOM_ACTION_ICONS, type CustomActionIcon } from '@/lib/custom-actions';
import { getDb, getEngyDir } from '../db/client';
import { projects, workspaces } from '../db/schema';
import { getWorkspaceDir } from '../engy-dir/init';
import { isPathInside } from '../lib/path-inside';
import { dispatchModDirList, dispatchModFileRead } from '../ws/server';
import { generateSlug } from '../trpc/utils';
import type { AppState } from '../trpc/context';

const MOD_FILE = 'mod.json';
const REPO_MODS_DIR = path.join('.engy', 'mods');
const MODS_DIR = 'mods';
const SCAN_CACHE_MS = 2_000;
const PRIVATE_HOME_DIRS = [
  '.ssh',
  '.gnupg',
  '.aws',
  '.config',
  '.claude',
  '.codex',
  '.local/share/godot-kit',
];

const modFileSchema = z.strictObject({
  name: z.string().trim().min(1, 'name must not be empty'),
  icon: z.enum(CUSTOM_ACTION_ICONS).optional(),
  scope: z.enum(['project', 'global']).default('project'),
  page: z.string().min(1, 'page must not be empty').optional(),
  root: z.string().min(1, 'root must not be empty').optional(),
  internet: z.boolean().default(false),
  directSubmit: z.boolean().default(false),
  server: z
    .strictObject({
      command: z.array(z.string()).min(1, 'command must not be empty'),
      cwd: z.string().min(1, 'cwd must not be empty').optional(),
      keepBasePath: z.boolean().default(false),
      write: z.array(z.string().min(1, 'write paths must not be empty')).default([]),
      read: z.array(z.string().min(1, 'read paths must not be empty')).default([]),
    })
    .optional(),
});

type ModSourceKind = 'global' | 'repo' | 'workspace' | 'project';

export interface ModInfo {
  id: string;
  name: string;
  label: string;
  icon?: CustomActionIcon;
  scope: 'project' | 'global';
  kind: 'static' | 'server';
  page: string;
  dir: string;
  containerDir: string;
  rootDir: string;
  source: ModSourceKind;
  internet: boolean;
  directSubmit: boolean;
  server?: {
    command: string[];
    cwd: string;
    keepBasePath: boolean;
    write: string[];
    read: string[];
  };
}

interface ModError {
  sourcePath: string;
  message: string;
}

interface ModSource {
  source: ModSourceKind;
  containerDir: string;
  workspaceId: number | null;
  projectId: number | null;
}

interface SourceMods {
  origin: ModSource;
  mods: ModInfo[];
  errors: ModError[];
}

const OVERRIDE_RANK: Record<ModSourceKind, number> = {
  global: 0,
  repo: 1,
  workspace: 2,
  project: 3,
};

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isNotFound(err: unknown): boolean {
  const message = errorMessage(err);
  return message.includes('ENOENT') || message.toLowerCase().includes('not found');
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const where = issue.path.join('.');
      return where ? `${where}: ${issue.message}` : issue.message;
    })
    .join('; ');
}

function modId(dir: string): string {
  const hash = createHash('sha256').update(dir).digest('hex').slice(0, 8);
  return `${hash}-${generateSlug(path.basename(dir))}`;
}

function resolveInContainer(
  field: string,
  value: string | undefined,
  dir: string,
  containerDir: string,
): string {
  const resolved = path.resolve(dir, value ?? '.');
  if (!isPathInside(containerDir, resolved)) {
    throw new Error(`${field}: "${value}" must stay inside ${containerDir}`);
  }
  return resolved;
}

/** Lexical only: the server must not touch repos, so the daemon resolves symlinks. */
function resolveWritePath(value: string, dir: string, containerDir: string): string {
  const resolved = resolveInContainer('server.write', value, dir, containerDir);
  const inGit = resolved.split(path.sep).some((segment) => segment.toLowerCase() === '.git');
  if (inGit) {
    throw new Error(`server.write: "${value}" must not be in a .git folder`);
  }
  const protectedDirs = [dir, path.join(containerDir, '.engy'), containerDir];
  if (protectedDirs.some((protectedDir) => isPathInside(resolved, protectedDir))) {
    throw new Error(
      `server.write: "${value}" must not contain the mod folder, .engy or ${containerDir}. Use a subfolder.`,
    );
  }
  return resolved;
}

function resolveReadPath(value: string): string {
  const home = os.homedir();
  const expanded = value === '~' || value.startsWith('~/') ? home + value.slice(1) : value;
  if (!path.isAbsolute(expanded)) {
    throw new Error(`server.read: "${value}" must be an absolute path or start with ~/`);
  }
  const resolved = path.resolve(expanded);
  if (isPathInside(resolved, home)) {
    throw new Error(`server.read: "${value}" must not be or contain the home folder`);
  }
  // A folder that only contains ENGY_DIR is allowed: the daemon hides ENGY_DIR inside it.
  const engyDir = getEngyDir();
  const privateDir = isPathInside(engyDir, resolved)
    ? engyDir
    : PRIVATE_HOME_DIRS.map((name) => path.join(home, name)).find(
        (candidate) => isPathInside(candidate, resolved) || isPathInside(resolved, candidate),
      );
  if (privateDir) {
    throw new Error(`server.read: "${value}" must not overlap the private folder ${privateDir}`);
  }
  return resolved;
}

function containerOf(origin: ModSource, dir: string): string {
  return origin.source === 'global' ? dir : origin.containerDir;
}

function parseMod(content: string, dir: string, origin: ModSource): ModInfo {
  let json: unknown;
  try {
    json = JSON.parse(content);
  } catch (err) {
    throw new Error(`invalid JSON: ${errorMessage(err)}`, { cause: err });
  }
  const parsed = modFileSchema.safeParse(json);
  if (!parsed.success) throw new Error(formatIssues(parsed.error));

  const { name, icon, scope, page, root, internet, directSubmit, server } = parsed.data;
  const { source } = origin;
  const containerDir = containerOf(origin, dir);
  if (server && internet) {
    throw new Error(
      'internet: a server mod has no internet access yet. Remove "internet": true, or make the mod static.',
    );
  }
  return {
    id: modId(dir),
    name,
    label: name,
    icon,
    scope: source === 'global' ? 'global' : scope,
    kind: server ? 'server' : 'static',
    page: page ?? (server ? '/' : 'index.html'),
    dir,
    containerDir,
    rootDir: resolveInContainer('root', root, dir, containerDir),
    source,
    internet,
    directSubmit,
    server: server && {
      command: server.command,
      cwd: resolveInContainer('server.cwd', server.cwd, dir, containerDir),
      keepBasePath: server.keepBasePath,
      write: server.write.map((value) => resolveWritePath(value, dir, containerDir)),
      read: server.read.map(resolveReadPath),
    },
  };
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, nested: unknown) => {
    if (!nested || typeof nested !== 'object' || Array.isArray(nested)) return nested;
    return Object.fromEntries(Object.entries(nested).sort(([a], [b]) => a.localeCompare(b)));
  });
}

/** Covers everything that decides what a mod may do, so a change asks for a new Start click. */
export function modTrustHash({ server, internet, directSubmit }: ModInfo): string {
  return createHash('sha256')
    .update(canonicalJson({ server, internet, directSubmit }))
    .digest('hex');
}

function modsDirOf({ source, containerDir }: ModSource): string {
  if (source === 'global') return containerDir;
  return path.join(containerDir, source === 'repo' ? REPO_MODS_DIR : MODS_DIR);
}

async function listModFolders(origin: ModSource, state: AppState): Promise<string[]> {
  const modsDir = modsDirOf(origin);
  if (origin.source === 'repo') {
    return (await dispatchModDirList(origin.containerDir, modsDir, state)).dirs;
  }
  return readdirSync(modsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
    .map((entry) => entry.name)
    .sort();
}

/** Checks the opened file, so a mod.json that is a symlink cannot show a file from elsewhere. */
function readLocalModFile(file: string, containerDir: string): string {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const real = realpathSync(process.platform === 'linux' ? `/proc/self/fd/${fd}` : file);
    if (!isPathInside(realpathSync(containerDir), real)) {
      throw new Error(`${file} points outside ${containerDir}`);
    }
    return readFileSync(fd, 'utf-8');
  } finally {
    closeSync(fd);
  }
}

async function readModFile(dir: string, origin: ModSource, state: AppState): Promise<string> {
  const file = path.join(dir, MOD_FILE);
  if (origin.source !== 'repo') {
    if (lstatSync(dir).isSymbolicLink()) {
      throw new Error(`${dir} is a link, and Engy does not follow it. Copy the folder here.`);
    }
    return readLocalModFile(file, containerOf(origin, dir));
  }
  const relative = path.relative(origin.containerDir, file);
  return (await dispatchModFileRead(origin.containerDir, relative, state)).content;
}

async function loadSource(origin: ModSource, state: AppState): Promise<SourceMods> {
  const modsDir = modsDirOf(origin);
  let folders: string[];
  try {
    folders = await listModFolders(origin, state);
  } catch (err) {
    const errors = isNotFound(err)
      ? []
      : [{ sourcePath: modsDir, message: `cannot read: ${errorMessage(err)}` }];
    return { origin, mods: [], errors };
  }

  const mods: ModInfo[] = [];
  const errors: ModError[] = [];
  await Promise.all(
    folders.map(async (folder) => {
      const dir = path.join(modsDir, folder);
      const sourcePath = path.join(dir, MOD_FILE);
      let content: string;
      try {
        content = await readModFile(dir, origin, state);
      } catch (err) {
        if (!isNotFound(err)) {
          errors.push({ sourcePath, message: `cannot read: ${errorMessage(err)}` });
        }
        return;
      }
      try {
        mods.push(parseMod(content, dir, origin));
      } catch (err) {
        errors.push({ sourcePath, message: errorMessage(err) });
      }
    }),
  );
  mods.sort((a, b) => a.dir.localeCompare(b.dir));
  errors.sort((a, b) => a.sourcePath.localeCompare(b.sourcePath));
  return { origin, mods, errors };
}

function listSources(): ModSource[] {
  const db = getDb();
  const allProjects = db.select().from(projects).all();
  const globalSource: ModSource = {
    source: 'global',
    containerDir: path.join(getEngyDir(), MODS_DIR),
    workspaceId: null,
    projectId: null,
  };
  const workspaceSources = db
    .select()
    .from(workspaces)
    .all()
    .flatMap((workspace) => {
      const workspaceDir = getWorkspaceDir(workspace);
      const source = (
        kind: ModSourceKind,
        containerDir: string,
        projectId: number | null = null,
      ): ModSource => ({ source: kind, containerDir, workspaceId: workspace.id, projectId });

      return [
        ...(workspace.repos ?? []).map((repo) => source('repo', path.resolve(repo))),
        source('workspace', workspaceDir),
        ...allProjects
          .filter((project) => project.workspaceId === workspace.id && project.projectDir)
          .map((project) =>
            source(
              'project',
              path.join(workspaceDir, 'projects', project.projectDir as string),
              project.id,
            ),
          ),
      ];
    });
  return [globalSource, ...workspaceSources];
}

function folderName(mod: ModInfo): string {
  return path.basename(mod.dir);
}

function applyOverrides(mods: ModInfo[]): ModInfo[] {
  return mods.filter((mod) =>
    mods.every(
      (other) =>
        folderName(other) !== folderName(mod) ||
        OVERRIDE_RANK[other.source] <= OVERRIDE_RANK[mod.source],
    ),
  );
}

function withUniqueLabels(mods: ModInfo[]): ModInfo[] {
  return mods.map((mod) => {
    const shared = mods.some((other) => other !== mod && folderName(other) === folderName(mod));
    const place = mod.source === 'global' ? 'global' : path.basename(mod.containerDir);
    return shared ? { ...mod, label: `${mod.name} (${place})` } : mod;
  });
}

const scans = new WeakMap<AppState, { startedAt: number; mods: Promise<ModInfo[]> }>();

function scanSources(state: AppState): Promise<SourceMods[]> {
  const loaded = Promise.all(listSources().map((origin) => loadSource(origin, state)));
  const mods = loaded.then((sources) => sources.flatMap((s) => s.mods));
  scans.set(state, { startedAt: Date.now(), mods });
  mods.catch(() => scans.delete(state));
  return loaded;
}

export async function listMods(
  state: AppState,
  { workspaceId, projectId }: { workspaceId: number; projectId: number },
): Promise<{ mods: ModInfo[]; errors: ModError[] }> {
  const loaded = await scanSources(state);
  const isOpen = ({ origin }: SourceMods) =>
    origin.workspaceId === workspaceId &&
    (origin.projectId === null || origin.projectId === projectId);

  const open = loaded.filter(isOpen);
  const own = applyOverrides(open.flatMap((s) => s.mods));
  const ownFolders = new Set(own.map(folderName));

  const otherWorkspaces = Map.groupBy(
    loaded.filter((s) => !isOpen(s)),
    (s) => s.origin.workspaceId,
  );
  const foreign = [...otherWorkspaces.values()]
    .flatMap((sources) =>
      applyOverrides(sources.flatMap((s) => s.mods).filter((mod) => mod.scope === 'global')),
    )
    .filter((mod) => !ownFolders.has(folderName(mod)));

  // Workspaces can link the same repo, which would list its mods twice.
  const unique = new Map([...own, ...foreign].map((mod) => [mod.dir, mod]));

  return {
    mods: withUniqueLabels([...unique.values()]),
    errors: loaded
      .filter((s) => isOpen(s) || s.origin.source === 'global')
      .flatMap((s) => s.errors),
  };
}

function recentScan(state: AppState): Promise<ModInfo[]> {
  const cached = scans.get(state);
  if (cached && Date.now() - cached.startedAt < SCAN_CACHE_MS) return cached.mods;
  return scanSources(state).then((sources) => sources.flatMap((s) => s.mods));
}

/** One mod page asks for many files, and each scan reads every repo through the daemon. */
export async function getModById(state: AppState, id: string): Promise<ModInfo | null> {
  const mod = (await recentScan(state)).find((candidate) => candidate.id === id);
  if (mod) return mod;
  // The mod may be newer than the scan, so the next call reads again.
  scans.delete(state);
  return null;
}
