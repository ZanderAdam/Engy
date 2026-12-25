import WebSocket from 'ws';
import path from 'node:path';
import os from 'node:os';
import { access, mkdir, readdir, rm, rename, stat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import type {
  ClientToServerMessage,
  WorkspaceRootsSyncMessage,
  WatchPathsSyncMessage,
  ValidatePathsRequestMessage,
  CreateDirRequestMessage,
  SearchFilesRequestMessage,
  GitStatusRequestMessage,
  GitDiffRequestMessage,
  GitLogRequestMessage,
  GitShowRequestMessage,
  GitBranchFilesRequestMessage,
  GitBranchRequestMessage,
  GitDefaultBaseRequestMessage,
  GitFetchRequestMessage,
  GitDeleteRefsRequestMessage,
  GitResetHardRequestMessage,
  GitRemoteUrlRequestMessage,
  GitWorktreeListRequestMessage,
  DirListEntry,
  DirListRequestMessage,
  FileReadRequestMessage,
  FileReadImageRequestMessage,
  FileReadRangeRequestMessage,
  ModServerStartRequestMessage,
  ModServerState,
  ModServerStopRequestMessage,
  ModServerStatusRequestMessage,
  FileWriteRequestMessage,
  ContainerUpRequestMessage,
  ContainerDownRequestMessage,
  ContainerStatusRequestMessage,
  DevcontainerConfigGenerateRequestMessage,
  ExecutionStartRequestMessage,
  ExecutionStopRequestMessage,
  RemoteFilePullRequestMessage,
  RemoteFilePushRequestMessage,
  WorktreeMergeRequestMessage,
  WorktreeAddRequestMessage,
  WorktreeAddErrorCode,
  WorktreeRemoveRequestMessage,
  WorktreeRemoveErrorCode,
  GlobFilesRequestMessage,
  FsDeleteRequestMessage,
  FsRenameRequestMessage,
  UsageScanRequestMessage,
  TerminalRelayCommand,
  TerminalSyncEvent,
} from '@engy/common';
import {
  getStatusDetailed,
  getLog,
  getShow,
  getBranchFiles,
  getCurrentBranch,
  getRepoRoot,
  getGitRoot as resolveGitRoot,
  resolveDefaultBase,
  remoteForBase,
  fetchRemote,
  resetHard,
  deleteRefs,
  getOriginUrl,
  getFileContent,
  getFileBytes,
  listWorktrees,
  localGitRunner,
  type GitRunner,
  globTestFiles,
  validateRef,
  validateFetchRefspec,
  resolveAndValidatePath,
} from '../git/index.js';
import {
  assertNoGitSegment,
  checkServerUrlTransport,
  isInsideOrEqual,
  mkdirGuarded,
  readBytesGuarded,
  readFileGuarded,
  withGuardedDir,
  readRangeGuarded,
  realpathNearest,
  writeFileGuarded,
} from './path-guard.js';
import { ModServerManager } from '../mods/manager.js';
import { writeModFile } from '../mods/write-guard.js';
import { confinementRefusal, resolveConfinement } from '../mods/confine.js';
import { resolveEngyDir } from '../engy-dir.js';
import {
  DAEMON_HANDSHAKE_TIMEOUT_MS,
  DAEMON_SUBPROTOCOL,
  DaemonHandshake,
  resolveDaemonSecret,
} from './daemon-handshake.js';
import { getPatch } from '../git/patch.js';
import { expandGithubSshAlias } from '../git/remote-alias.js';
import { scanUsage } from '../usage/scan.js';
import { ContainerManager } from '../container/manager.js';
import { CoderManager, assertCoderWorkspaceName } from '../container/coder-manager.js';
import { generateDevcontainerConfig } from '../container/config-generator.js';
import type { TerminalManager } from '../terminal/manager.js';
import { Runner } from '../runner/index.js';
import { AgentSpawner } from '../runner/agent-spawner.js';

function errorText(err: unknown): string {
  if (err instanceof Error) {
    const stderr = (err as unknown as { stderr?: unknown }).stderr;
    if (typeof stderr === 'string' && stderr.length > 0) {
      return `${err.message}\n${stderr}`;
    }
    return err.message;
  }
  return String(err);
}

function classifyWorktreeAddError(msg: string): WorktreeAddErrorCode {
  const lower = msg.toLowerCase();
  if (
    lower.includes('a branch named') ||
    (lower.includes('already exists') && (lower.includes('branch') || lower.includes('refs/heads')))
  ) {
    return 'BRANCH_EXISTS';
  }
  if (
    lower.includes('already checked out') ||
    lower.includes('already used by worktree') ||
    (lower.includes('already exists') && !lower.includes('branch'))
  ) {
    return 'PATH_EXISTS';
  }
  return 'OTHER';
}

function classifyWorktreeRemoveError(msg: string): WorktreeRemoveErrorCode {
  const lower = msg.toLowerCase();
  if (
    lower.includes('is dirty') ||
    lower.includes('contains modified') ||
    lower.includes('contains untracked') ||
    lower.includes('is not empty') ||
    lower.includes('uncommitted')
  ) {
    return 'DIRTY';
  }
  return 'OTHER';
}

const INITIAL_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;
const JITTER_FACTOR = 0.2;
const PING_INTERVAL_MS = 30_000;
// Terminate a half-open socket if two consecutive pings receive no pong.
const PONG_DEADLINE_INTERVALS = 2;

// Message types that must survive a reconnect (execution lifecycle events).
const OUTBOX_TYPES = new Set([
  'EXECUTION_STATUS_EVENT',
  'EXECUTION_COMPLETE_EVENT',
  'CREATE_MEMORIES_EVENT',
]);
const OUTBOX_MAX = 100;

interface WsClientOptions {
  serverUrl: string;
  /** Called per connection attempt. The secret file can be absent at daemon start. */
  resolveDaemonSecret?: () => string | undefined;
  onWatchPathsSync?: (message: WatchPathsSyncMessage) => void;
  terminalManager?: TerminalManager;
  runner?: Runner;
  rootsSyncWaitMs?: number;
}

export function computeBackoff(attempt: number): number {
  const base = Math.min(INITIAL_BACKOFF_MS * 2 ** attempt, MAX_BACKOFF_MS);
  const jitter = base * JITTER_FACTOR * (2 * Math.random() - 1);
  return Math.max(0, base + jitter);
}

export function deriveWsUrl(httpUrl: string): string {
  const base = httpUrl.replace(/^http/, 'ws').replace(/\/+$/, '');
  return `${base}/ws`;
}

export function deriveTerminalRelayUrl(httpUrl: string): string {
  const base = httpUrl.replace(/^http/, 'ws').replace(/\/+$/, '');
  return `${base}/ws/terminal-relay`;
}

async function validatePaths(paths: string[]): Promise<Array<{ path: string; exists: boolean }>> {
  return Promise.all(
    paths.map(async (p) => {
      try {
        await access(p);
        return { path: p, exists: true };
      } catch {
        return { path: p, exists: false };
      }
    }),
  );
}

const MAX_READDIR_DEPTH = 10;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_RANGE_BYTES = 4 * 1024 * 1024;

async function getGitRoot(dir: string): Promise<string | null> {
  try {
    const { stdout } = await localGitRunner(['-C', dir, 'rev-parse', '--show-toplevel']);
    return stdout.trim();
  } catch {
    return null;
  }
}

async function listGitFiles(dir: string, gitRoot: string): Promise<string[]> {
  const prefix = path.relative(gitRoot, dir);
  const args = ['-C', gitRoot, 'ls-files'];
  if (prefix) args.push('--', `${prefix}/`);

  const { stdout } = await localGitRunner(args);
  const lines = stdout.split('\n').filter(Boolean);

  if (!prefix) return lines;
  return lines.map((line) => path.relative(prefix, line));
}

async function listDirFilesRecursive(
  rootDir: string,
  currentDir: string,
  depth: number,
): Promise<string[]> {
  if (depth <= 0) return [];
  let entries;
  try {
    entries = await readdir(currentDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isFile()) {
      files.push(path.relative(rootDir, fullPath));
    } else if (entry.isDirectory()) {
      files.push(...(await listDirFilesRecursive(rootDir, fullPath, depth - 1)));
    }
  }
  return files;
}

function deduplicateLabels(dirs: string[]): Map<string, string> {
  const basenames = dirs.map((d) => path.basename(d));
  const counts = new Map<string, number>();
  for (const b of basenames) counts.set(b, (counts.get(b) ?? 0) + 1);

  const labels = new Map<string, string>();
  for (const dir of dirs) {
    const base = path.basename(dir);
    if (counts.get(base)! > 1) {
      const parent = path.basename(path.dirname(dir));
      labels.set(dir, `${parent}/${base}`);
    } else {
      labels.set(dir, base);
    }
  }
  return labels;
}

function fuzzyMatch(filePath: string, query: string): boolean {
  if (!query) return true;
  return filePath.toLowerCase().includes(query.toLowerCase());
}

async function listFilesForDir(dir: string): Promise<string[]> {
  const gitRoot = await getGitRoot(dir);
  if (gitRoot) {
    return listGitFiles(dir, gitRoot);
  }
  return listDirFilesRecursive(dir, dir, MAX_READDIR_DEPTH);
}

async function searchFilesInDirs(
  dirs: string[],
  query: string,
  limit: number,
): Promise<Array<{ label: string; path: string }>> {
  const labels = deduplicateLabels(dirs);

  const allFiles = await Promise.all(
    dirs.map(async (dir) => {
      try {
        const files = await listFilesForDir(dir);
        return { label: labels.get(dir)!, files };
      } catch {
        return { label: '', files: [] as string[] };
      }
    }),
  );

  const results: Array<{ label: string; path: string }> = [];
  for (const { label, files } of allFiles) {
    for (const file of files) {
      if (fuzzyMatch(file, query)) {
        results.push({ label, path: file });
        if (results.length >= limit) return results;
      }
    }
  }

  return results;
}

function resolveContainedPath(rootDir: string, relPath: string, label: string): string {
  if (path.isAbsolute(relPath)) {
    throw new Error(`${label} must be relative, got: ${relPath}`);
  }
  const resolved = path.resolve(rootDir, relPath);
  const rel = path.relative(path.resolve(rootDir), resolved);
  if (rel === '..' || rel.startsWith(`..${path.sep}`)) {
    throw new Error(`Path traversal rejected for ${label}: ${relPath}`);
  }
  return resolved;
}

const MAX_CREATE_DIR_PATHS = 100;

const ROOTS_SYNC_WAIT_MS = 10_000;

async function listDir(dirPath: string): Promise<{ dirs: string[]; files: DirListEntry[] }> {
  const entries = await readdir(dirPath, { withFileTypes: true });
  const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);
  const statted = await Promise.all(
    entries
      .filter((e) => e.isFile())
      .map(async (e): Promise<DirListEntry | null> => {
        try {
          const s = await stat(path.join(dirPath, e.name));
          return { name: e.name, mtime: s.mtimeMs };
        } catch {
          return null; // Entry deleted between readdir and stat — skip it
        }
      }),
  );
  const files = statted.filter((e): e is DirListEntry => e !== null);
  dirs.sort();
  files.sort((a, b) => a.name.localeCompare(b.name));
  return { dirs, files };
}

export class WsClient {
  private ws: WebSocket | null = null;
  private terminalWs: WebSocket | null = null;
  private mainAccepted = false;
  private terminalAccepted = false;
  private containerManager = new ContainerManager();
  private coderManager = new CoderManager();
  private attempt = 0;
  private terminalAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private terminalReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private terminalPingTimer: ReturnType<typeof setInterval> | null = null;
  private intentionallyClosed = false;
  private terminalQueue: Promise<void> = Promise.resolve();
  private markRootsSynced!: () => void;
  private readonly rootsSynced = new Promise<void>((resolve) => {
    this.markRootsSynced = resolve;
  });
  private rootsWaitTimedOut = false;
  private readonly rootsSyncWaitMs: number;
  // Outbox for execution-critical messages queued while the socket is not OPEN.
  private outbox: ClientToServerMessage[] = [];
  // Last-pong timestamps for half-open detection.
  private lastPong: Record<'main' | 'terminal', number> = { main: 0, terminal: 0 };
  // Workspace roots synced from the server; used for path containment checks.
  private syncedWorkspaces: Array<{ slug: string; repos: string[]; docsDir?: string | null }> = [];
  private readonly engyDir: string;
  private readonly wsUrl: string;
  private readonly terminalRelayUrl: string;
  private readonly serverPort: number;
  private readonly resolveDaemonSecret: () => string | undefined;
  private readonly onWatchPathsSync?: (message: WatchPathsSyncMessage) => void;
  private readonly terminalManager?: TerminalManager;
  private readonly runner: Runner;

  private readonly modServers = new ModServerManager({
    onState: (state) => this.send({ type: 'MOD_SERVER_STATE', payload: { state } }),
  });

  constructor(options: WsClientOptions) {
    const transport = checkServerUrlTransport(options.serverUrl);
    if (!transport.ok) throw new Error(transport.reason);
    this.wsUrl = deriveWsUrl(options.serverUrl);
    this.terminalRelayUrl = deriveTerminalRelayUrl(options.serverUrl);
    this.serverPort = new URL(options.serverUrl).port
      ? parseInt(new URL(options.serverUrl).port, 10)
      : 3000;
    this.resolveDaemonSecret = options.resolveDaemonSecret ?? resolveDaemonSecret;
    this.onWatchPathsSync = options.onWatchPathsSync;
    this.terminalManager = options.terminalManager;
    const spawner = new AgentSpawner(this.containerManager, this.coderManager);
    this.runner = options.runner ?? new Runner(spawner, (msg) => this.send(msg));

    this.engyDir = resolveEngyDir();
    this.rootsSyncWaitMs = options.rootsSyncWaitMs ?? ROOTS_SYNC_WAIT_MS;
  }

  /**
   * Returns the union of allowed filesystem roots: daemon's ENGY_DIR plus every
   * synced workspace's repos[] and docsDir.
   */
  private getAllowedDaemonRoots(): string[] {
    const roots: string[] = [this.engyDir];
    for (const ws of this.syncedWorkspaces) {
      for (const repo of ws.repos) {
        if (repo) roots.push(path.resolve(repo));
      }
      if (ws.docsDir) roots.push(path.resolve(ws.docsDir));
    }
    return roots;
  }

  /**
   * True when candidate, with symlinks resolved, sits inside an allowed root
   * (also with symlinks resolved). With `asEntry` the last path segment is not
   * followed, so deleting or renaming a symlink acts on the link itself.
   */
  private async isDaemonPathAllowed(
    candidate: string,
    options: { asEntry?: boolean } = {},
  ): Promise<boolean> {
    const resolved = path.resolve(candidate);
    const roots = this.getAllowedDaemonRoots();
    if (!roots.some((root) => isInsideOrEqual(resolved, root))) return false;
    try {
      const target = options.asEntry
        ? path.join(await realpathNearest(path.dirname(resolved)), path.basename(resolved))
        : await realpathNearest(resolved);
      const realRoots = await Promise.all(roots.map((root) => realpathNearest(root)));
      return realRoots.some((root) => isInsideOrEqual(target, root));
    } catch {
      return false;
    }
  }

  /**
   * Throwing form, for handlers that report failure through their response
   * envelope (their catch turns this into an `error` payload).
   *
   * A `coderWorkspace` request is exempt: the path names a location on the
   * remote Coder workspace, so local roots do not describe it.
   */
  private async assertDaemonRootAllowed(
    rootDir: string,
    coderWorkspace?: string,
    options: { asEntry?: boolean } = {},
  ): Promise<void> {
    if (coderWorkspace) {
      assertCoderWorkspaceName(coderWorkspace);
      return;
    }
    if (!(await this.isDaemonPathAllowed(rootDir, options))) {
      throw new Error(
        `Path is outside allowed workspace roots (symlinks are resolved): ${rootDir}`,
      );
    }
  }

  private async assertDaemonWriteAllowed(
    target: string,
    label: string,
    options: { asEntry?: boolean } = {},
  ): Promise<void> {
    assertNoGitSegment(target, label);
    await this.assertDaemonRootAllowed(target, undefined, options);
    assertNoGitSegment(await realpathNearest(target), label);
  }

  /** The check for everything that is read for a mod: a daemon root, and inside its folder. */
  private async modPathCheck(containerDir: string): Promise<(real: string) => Promise<void>> {
    await this.assertDaemonRootAllowed(containerDir);
    const confinement = await resolveConfinement(containerDir, this.engyDir);
    return async (real) => {
      await this.assertDaemonRootAllowed(real);
      const refusal = confinementRefusal(real, confinement);
      if (refusal) throw new Error(`A mod cannot use ${real}: ${refusal}.`);
    };
  }

  connect(): void {
    this.intentionallyClosed = false;
    this.createConnection();
    this.createTerminalConnection();
  }

  private startHandshake(label: string, scheduleRetry: () => void): DaemonHandshake | null {
    const secret = this.resolveDaemonSecret();
    if (secret) return new DaemonHandshake(secret);
    console.warn(
      `[${label}] No daemon secret yet (ENGY_DAEMON_SECRET or {ENGY_DIR}/daemon-secret); the server creates the file on first start. Retrying.`,
    );
    scheduleRetry();
    return null;
  }

  private handshakeFrame(
    ws: WebSocket,
    handshake: DaemonHandshake,
    label: string,
    data: WebSocket.RawData,
    onAccepted: () => void,
  ): void {
    try {
      const reply = handshake.receive(data.toString());
      if (reply) ws.send(reply);
    } catch (err) {
      console.error(`[${label}] Daemon handshake failed: ${(err as Error).message}`);
      ws.close(1008, 'Daemon handshake failed');
      return;
    }
    if (handshake.accepted) onAccepted();
  }

  private armHandshakeTimeout(ws: WebSocket, handshake: DaemonHandshake, label: string): void {
    const timer = setTimeout(() => {
      if (handshake.accepted) return;
      console.error(`[${label}] Daemon handshake timed out; is ENGY_SERVER_URL an Engy server?`);
      ws.terminate();
    }, DAEMON_HANDSHAKE_TIMEOUT_MS);
    ws.once('close', () => clearTimeout(timer));
  }

  send(message: ClientToServerMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN && this.mainAccepted) {
      this.ws.send(JSON.stringify(message));
      return;
    }

    if (OUTBOX_TYPES.has(message.type)) {
      // Cap to bound memory; on overflow prefer dropping the oldest status event
      // so complete/memories events are never silently discarded.
      if (this.outbox.length >= OUTBOX_MAX) {
        const statusIdx = this.outbox.findIndex((m) => m.type === 'EXECUTION_STATUS_EVENT');
        if (statusIdx !== -1) {
          this.outbox.splice(statusIdx, 1);
        } else {
          this.outbox.shift();
        }
      }
      this.outbox.push(message);
    }
  }

  private flushOutbox(): void {
    if (this.outbox.length === 0 || !this.mainAccepted || this.ws?.readyState !== WebSocket.OPEN) {
      return;
    }
    const pending = this.outbox.splice(0);
    for (const msg of pending) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  close(): void {
    this.intentionallyClosed = true;
    void this.modServers.stopAll();
    this.stopPing('main');
    this.stopPing('terminal');
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.terminalReconnectTimer) {
      clearTimeout(this.terminalReconnectTimer);
      this.terminalReconnectTimer = null;
    }
    this.ws?.close();
    this.ws = null;
    this.terminalWs?.close();
    this.terminalWs = null;
  }

  get connected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  private startPing(which: 'main' | 'terminal'): void {
    this.stopPing(which);
    // Seed so the first interval doesn't false-positive immediately.
    this.lastPong[which] = Date.now();

    const timer = setInterval(() => {
      const ws = which === 'main' ? this.ws : this.terminalWs;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;

      const elapsed = Date.now() - this.lastPong[which];
      const deadline = PING_INTERVAL_MS * PONG_DEADLINE_INTERVALS;
      if (elapsed > deadline) {
        console.warn(`[ws-${which}] No pong in ${elapsed}ms — terminating half-open connection`);
        ws.terminate();
        return;
      }

      ws.ping();
    }, PING_INTERVAL_MS);

    if (which === 'main') {
      this.pingTimer = timer;
    } else {
      this.terminalPingTimer = timer;
    }
  }

  private stopPing(which: 'main' | 'terminal'): void {
    const timerKey = which === 'main' ? 'pingTimer' : 'terminalPingTimer';
    if (this[timerKey]) {
      clearInterval(this[timerKey]);
      this[timerKey] = null;
    }
  }

  private createConnection(): void {
    // Terminate old connection immediately to prevent ghost handlers
    if (this.ws) {
      this.ws.terminate();
      this.ws = null;
    }

    this.mainAccepted = false;
    const handshake = this.startHandshake('ws-main', () => this.scheduleReconnect());
    if (!handshake) return;

    console.log(`[ws-main] Connecting to ${this.wsUrl}`);
    const ws = new WebSocket(this.wsUrl, DAEMON_SUBPROTOCOL);
    this.ws = ws;
    this.armHandshakeTimeout(ws, handshake, 'ws-main');

    const onAccepted = (): void => {
      console.log('[ws-main] Connected');
      this.attempt = 0;
      this.mainAccepted = true;
      this.send({ type: 'REGISTER', payload: { homeDir: os.homedir() } });
      this.startPing('main');
      this.flushOutbox();
    };

    ws.on('pong', () => {
      if (this.ws !== ws) return;
      this.lastPong.main = Date.now();
    });

    ws.on('message', (data) => {
      if (this.ws !== ws) return;
      if (!handshake.accepted) {
        this.handshakeFrame(ws, handshake, 'ws-main', data, onAccepted);
        return;
      }
      this.handleMessage(data);
    });

    ws.on('close', (code, reason) => {
      if (this.ws !== ws) return;
      console.log(`[ws-main] Disconnected: code=${code} reason=${reason?.toString() ?? ''}`);
      this.mainAccepted = false;
      this.stopPing('main');
      this.scheduleReconnect();
    });

    ws.on('error', (err) => {
      console.error(`[ws-main] Error: ${err.message}`);
    });
  }

  private createTerminalConnection(): void {
    if (!this.terminalManager) return;

    // Terminate old connection immediately to prevent ghost handlers
    if (this.terminalWs) {
      this.terminalWs.terminate();
      this.terminalWs = null;
    }

    this.terminalAccepted = false;
    const handshake = this.startHandshake('ws-terminal', () => this.scheduleTerminalReconnect());
    if (!handshake) return;

    console.log(`[ws-terminal] Connecting to ${this.terminalRelayUrl}`);
    const ws = new WebSocket(this.terminalRelayUrl, DAEMON_SUBPROTOCOL);
    this.terminalWs = ws;
    this.armHandshakeTimeout(ws, handshake, 'ws-terminal');

    ws.on('pong', () => {
      if (this.terminalWs !== ws) return;
      this.lastPong.terminal = Date.now();
    });

    const onAccepted = (): void => {
      console.log('[ws-terminal] Connected to terminal relay');
      this.terminalAttempt = 0;
      this.terminalAccepted = true;
      this.startPing('terminal');
      // Wire terminal manager to send via terminal WS
      this.terminalManager!.setSendCallback((msg) => {
        if (this.terminalAccepted && this.terminalWs?.readyState === WebSocket.OPEN) {
          this.terminalWs.send(msg);
        }
      });

      // Announce known sessions so server can clean up stale ones. Activity
      // states ride along to heal any transitions dropped while the relay was
      // down — the server only learns of them via act messages otherwise.
      const allSessions = this.terminalManager!.getAllSessions();
      const sessionIds = allSessions.map((s) => s.sessionId);
      const activity = this.terminalManager!.getActivityStates();
      console.log(
        `[ws-terminal] Sending sync with ${sessionIds.length} sessions: [${sessionIds.join(', ')}]`,
      );
      const agentExited = this.terminalManager!.getExitedAgentSessions();
      ws.send(
        JSON.stringify({
          t: 'sync',
          sessionIds,
          activity,
          agentExited,
        } satisfies TerminalSyncEvent),
      );

      // Resync: resume any sessions suspended during disconnect
      const suspended = allSessions.filter((s) => s.state === 'suspended');
      if (suspended.length > 0) {
        console.log(
          `[ws-terminal] Resync: resuming ${suspended.length} suspended sessions: [${suspended.map((s) => s.sessionId).join(', ')}]`,
        );
      }
      for (const session of suspended) {
        this.terminalManager!.handleReconnect(session.sessionId);
      }
    };

    ws.on('message', (data) => {
      if (this.terminalWs !== ws) return;
      if (!handshake.accepted) {
        this.handshakeFrame(ws, handshake, 'ws-terminal', data, onAccepted);
        return;
      }
      this.handleTerminalMessage(data);
    });

    ws.on('close', (code, reason) => {
      // Ignore close events from superseded connections
      if (this.terminalWs !== ws) return;
      this.terminalAccepted = false;
      this.stopPing('terminal');
      console.log(
        `[ws-terminal] Terminal relay disconnected: code=${code} reason=${reason?.toString() ?? ''}`,
      );
      // Suspend active sessions so output is buffered, not lost
      const allSessions = this.terminalManager!.getAllSessions();
      const active = allSessions.filter((s) => s.state === 'active');
      if (active.length > 0) {
        console.log(
          `[ws-terminal] Suspending ${active.length} active sessions: [${active.map((s) => s.sessionId).join(', ')}]`,
        );
      }
      for (const session of active) {
        this.terminalManager!.suspend(session.sessionId);
      }
      this.scheduleTerminalReconnect();
    });

    ws.on('error', (err) => {
      console.error('[ws-terminal] Terminal relay error:', err.message);
      // close event follows, which triggers reconnect
    });
  }

  private handleMessage(data: WebSocket.RawData): void {
    let message: { type: string; payload: unknown };
    try {
      message = JSON.parse(data.toString());
    } catch {
      return;
    }

    switch (message.type) {
      case 'WORKSPACE_ROOTS_SYNC':
        // Feeds the containment guard only — deliberately not the watcher.
        this.syncedWorkspaces = (message as WorkspaceRootsSyncMessage).payload.workspaces;
        this.markRootsSynced();
        break;
      case 'WATCH_PATHS_SYNC':
        this.onWatchPathsSync?.(message as WatchPathsSyncMessage);
        break;
      case 'VALIDATE_PATHS_REQUEST':
        this.handleValidatePathsRequest(message as ValidatePathsRequestMessage);
        break;
      case 'SEARCH_FILES_REQUEST':
        this.handleSearchFilesRequest(message as SearchFilesRequestMessage);
        break;
      case 'GIT_STATUS_REQUEST':
        this.handleGitStatusRequest(message as GitStatusRequestMessage);
        break;
      case 'GIT_DIFF_REQUEST':
        this.handleGitDiffRequest(message as GitDiffRequestMessage);
        break;
      case 'GIT_LOG_REQUEST':
        this.handleGitLogRequest(message as GitLogRequestMessage);
        break;
      case 'GIT_SHOW_REQUEST':
        this.handleGitShowRequest(message as GitShowRequestMessage);
        break;
      case 'GIT_BRANCH_FILES_REQUEST':
        this.handleGitBranchFilesRequest(message as GitBranchFilesRequestMessage);
        break;
      case 'GIT_FETCH_REQUEST':
        this.handleGitFetchRequest(message as GitFetchRequestMessage);
        break;
      case 'GIT_DELETE_REFS_REQUEST':
        this.handleGitDeleteRefsRequest(message as GitDeleteRefsRequestMessage);
        break;
      case 'GIT_RESET_HARD_REQUEST':
        this.handleGitResetHardRequest(message as GitResetHardRequestMessage);
        break;
      case 'GIT_REMOTE_URL_REQUEST':
        this.handleGitRemoteUrlRequest(message as GitRemoteUrlRequestMessage);
        break;
      case 'GIT_BRANCH_REQUEST':
        this.handleGitBranchRequest(message as GitBranchRequestMessage);
        break;
      case 'GIT_DEFAULT_BASE_REQUEST':
        this.handleGitDefaultBaseRequest(message as GitDefaultBaseRequestMessage);
        break;
      case 'GIT_WORKTREE_LIST_REQUEST':
        this.handleGitWorktreeListRequest(message as GitWorktreeListRequestMessage);
        break;
      case 'DIR_LIST_REQUEST':
        this.handleDirListRequest(message as DirListRequestMessage);
        break;
      case 'FILE_READ_REQUEST':
        this.handleFileReadRequest(message as FileReadRequestMessage);
        break;
      case 'FILE_READ_IMAGE_REQUEST':
        this.handleFileReadImageRequest(message as FileReadImageRequestMessage);
        break;
      case 'FILE_READ_RANGE_REQUEST':
        this.handleFileReadRangeRequest(message as FileReadRangeRequestMessage);
        break;
      case 'MOD_SERVER_START_REQUEST':
        this.handleModServerStartRequest(message as ModServerStartRequestMessage);
        break;
      case 'MOD_SERVER_STOP_REQUEST': {
        const { requestId, modId } = (message as ModServerStopRequestMessage).payload;
        this.replyModServer(requestId, () => this.modServers.stop(modId));
        break;
      }
      case 'MOD_SERVER_STATUS_REQUEST': {
        const { requestId, modId } = (message as ModServerStatusRequestMessage).payload;
        this.replyModServer(requestId, () => this.modServers.status(modId));
        break;
      }
      case 'GLOB_FILES_REQUEST':
        this.handleGlobFilesRequest(message as GlobFilesRequestMessage);
        break;
      case 'FILE_WRITE_REQUEST':
        this.handleFileWriteRequest(message as FileWriteRequestMessage);
        break;
      case 'CONTAINER_UP_REQUEST':
        this.handleContainerUpRequest(message as ContainerUpRequestMessage);
        break;
      case 'CONTAINER_DOWN_REQUEST':
        this.handleContainerDownRequest(message as ContainerDownRequestMessage);
        break;
      case 'CONTAINER_STATUS_REQUEST':
        this.handleContainerStatusRequest(message as ContainerStatusRequestMessage);
        break;
      case 'DEVCONTAINER_CONFIG_GENERATE_REQUEST':
        this.handleDevcontainerConfigGenerate(message as DevcontainerConfigGenerateRequestMessage);
        break;
      case 'REMOTE_FILE_PULL_REQUEST':
        this.handleRemoteFilePullRequest(message as RemoteFilePullRequestMessage);
        break;
      case 'REMOTE_FILE_PUSH_REQUEST':
        this.handleRemoteFilePushRequest(message as RemoteFilePushRequestMessage);
        break;
      case 'WORKTREE_MERGE_REQUEST':
        this.handleWorktreeMergeRequest(message as WorktreeMergeRequestMessage);
        break;
      case 'WORKTREE_ADD_REQUEST':
        this.handleWorktreeAddRequest(message as WorktreeAddRequestMessage);
        break;
      case 'WORKTREE_REMOVE_REQUEST':
        this.handleWorktreeRemoveRequest(message as WorktreeRemoveRequestMessage);
        break;
      case 'EXECUTION_START_REQUEST':
        this.handleExecutionStartRequest(message as ExecutionStartRequestMessage);
        break;
      case 'EXECUTION_STOP_REQUEST':
        this.handleExecutionStopRequest(message as ExecutionStopRequestMessage);
        break;
      case 'CREATE_DIR_REQUEST':
        this.handleCreateDirRequest(message as CreateDirRequestMessage);
        break;
      case 'FS_DELETE_REQUEST':
        this.handleFsDeleteRequest(message as FsDeleteRequestMessage);
        break;
      case 'FS_RENAME_REQUEST':
        this.handleFsRenameRequest(message as FsRenameRequestMessage);
        break;
      case 'USAGE_SCAN_REQUEST':
        this.handleUsageScanRequest(message as UsageScanRequestMessage);
        break;
    }
  }

  private handleTerminalMessage(data: WebSocket.RawData): void {
    let msg: TerminalRelayCommand;
    try {
      msg = JSON.parse(data.toString()) as TerminalRelayCommand;
    } catch {
      console.warn('[ws-terminal] Failed to parse terminal message');
      return;
    }
    this.terminalQueue = this.terminalQueue
      .then(() => this.dispatchTerminalCommand(msg))
      .catch((err) => console.error('[ws-terminal] Command failed:', err));
  }

  private async isTerminalDirAllowed(msg: {
    workingDir: string;
    containerWorkspaceFolder?: string;
    coderWorkspace?: string;
  }): Promise<boolean> {
    if (msg.coderWorkspace) return true;
    await this.waitForRootsSync();
    if (msg.containerWorkspaceFolder) {
      return (
        path.isAbsolute(msg.containerWorkspaceFolder) &&
        (await this.isDaemonPathAllowed(msg.containerWorkspaceFolder))
      );
    }
    return this.isDaemonPathAllowed(msg.workingDir);
  }

  private async waitForRootsSync(): Promise<void> {
    if (this.rootsWaitTimedOut) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = await Promise.race([
      this.rootsSynced.then(() => false),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), this.rootsSyncWaitMs);
      }),
    ]);
    clearTimeout(timer);
    if (timedOut) this.rootsWaitTimedOut = true;
  }

  private async dispatchTerminalCommand(msg: TerminalRelayCommand): Promise<void> {
    // Log non-input messages (input is too noisy)
    if (msg.t !== 'i') {
      console.log(`[ws-terminal] Received: t=${msg.t} sessionId=${msg.sessionId}`);
    }

    switch (msg.t) {
      case 'spawn':
        if (!(await this.isTerminalDirAllowed(msg))) {
          console.warn(
            `[ws-terminal] Rejected spawn for session ${msg.sessionId}: workingDir outside allowed roots: ${msg.workingDir}`,
          );
          this.terminalWs?.send(
            JSON.stringify({ t: 'exit', sessionId: msg.sessionId, exitCode: 1 }),
          );
          break;
        }
        this.terminalManager?.spawn({
          sessionId: msg.sessionId,
          workingDir: msg.workingDir,
          cols: msg.cols,
          rows: msg.rows,
          command: msg.command,
          containerWorkspaceFolder: msg.containerWorkspaceFolder,
          coderWorkspace: msg.coderWorkspace,
          serverPort: msg.serverPort,
          agentToken: msg.agentToken,
          mcpUrl: msg.mcpUrl,
          hookUrl: msg.hookUrl,
        });
        break;
      case 'i':
        this.terminalManager?.write(msg.sessionId, msg.d, msg.agentOnly);
        break;
      case 'resize':
        this.terminalManager?.resize(msg.sessionId, msg.cols, msg.rows);
        break;
      case 'kill':
        this.terminalManager?.kill(msg.sessionId);
        break;
      case 'reconnect':
        this.terminalManager?.handleReconnect(msg.sessionId, msg.cols, msg.rows);
        break;
      case 'ack':
        this.terminalManager?.acknowledge(msg.sessionId);
        break;
      case 'cwd':
        if (await this.isTerminalDirAllowed(msg)) {
          this.terminalManager?.rewatchBranch(msg.sessionId, msg.workingDir);
        }
        break;
    }
  }

  private async handleValidatePathsRequest(message: ValidatePathsRequestMessage): Promise<void> {
    const results = await validatePaths(message.payload.paths);
    this.send({
      type: 'VALIDATE_PATHS_RESPONSE',
      payload: {
        requestId: message.payload.requestId,
        results,
      },
    });
  }

  private async handleSearchFilesRequest(message: SearchFilesRequestMessage): Promise<void> {
    const { requestId, dirs, query, limit } = message.payload;
    const verdicts = await Promise.all(dirs.map((dir) => this.isDaemonPathAllowed(dir)));
    const allowedDirs = dirs.filter((_, i) => verdicts[i]);
    const rejectedCount = dirs.length - allowedDirs.length;
    if (rejectedCount > 0) {
      console.warn(
        `[ws-main] SEARCH_FILES_REQUEST: filtered ${rejectedCount} dir(s) outside allowed roots`,
      );
    }
    const results = await searchFilesInDirs(allowedDirs, query, limit);
    this.send({
      type: 'SEARCH_FILES_RESPONSE',
      payload: { requestId, results },
    });
  }

  private gitRunnerFor(coderWorkspace?: string): GitRunner {
    if (!coderWorkspace) return localGitRunner;
    return (args) => this.coderManager.execCapture(coderWorkspace, 'git', args);
  }

  private async handleGitStatusRequest(message: GitStatusRequestMessage): Promise<void> {
    const { requestId, repoDir, coderWorkspace } = message.payload;
    try {
      await this.assertDaemonRootAllowed(repoDir, coderWorkspace);
      const result = await getStatusDetailed(
        repoDir,
        this.gitRunnerFor(coderWorkspace),
        !coderWorkspace,
      );
      this.send({
        type: 'GIT_STATUS_RESPONSE',
        payload: {
          requestId,
          files: result.files,
          branch: result.branch,
          head: result.head,
        },
      });
    } catch (err) {
      this.send({
        type: 'GIT_STATUS_RESPONSE',
        payload: { requestId, error: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  private async handleGitDiffRequest(message: GitDiffRequestMessage): Promise<void> {
    const { requestId, repoDir, filePath, spec, oldPath, coderWorkspace } = message.payload;
    try {
      await this.assertDaemonRootAllowed(repoDir, coderWorkspace);
      const { patch, truncated } = await getPatch(
        repoDir,
        filePath,
        spec,
        oldPath,
        this.gitRunnerFor(coderWorkspace),
      );
      this.send({
        type: 'GIT_DIFF_RESPONSE',
        payload: { requestId, patch, truncated },
      });
    } catch (err) {
      this.send({
        type: 'GIT_DIFF_RESPONSE',
        payload: { requestId, error: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  private async handleGitLogRequest(message: GitLogRequestMessage): Promise<void> {
    const { requestId, repoDir, maxCount, coderWorkspace } = message.payload;
    try {
      await this.assertDaemonRootAllowed(repoDir, coderWorkspace);
      const commits = await getLog(repoDir, maxCount, this.gitRunnerFor(coderWorkspace));
      this.send({
        type: 'GIT_LOG_RESPONSE',
        payload: { requestId, commits },
      });
    } catch (err) {
      this.send({
        type: 'GIT_LOG_RESPONSE',
        payload: { requestId, error: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  private async handleGitShowRequest(message: GitShowRequestMessage): Promise<void> {
    const { requestId, repoDir, commitHash, coderWorkspace } = message.payload;
    try {
      await this.assertDaemonRootAllowed(repoDir, coderWorkspace);
      const result = await getShow(repoDir, commitHash, this.gitRunnerFor(coderWorkspace));
      this.send({
        type: 'GIT_SHOW_RESPONSE',
        payload: { requestId, files: result.files },
      });
    } catch (err) {
      this.send({
        type: 'GIT_SHOW_RESPONSE',
        payload: { requestId, error: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  private async handleGitBranchFilesRequest(message: GitBranchFilesRequestMessage): Promise<void> {
    const { requestId, repoDir, base, compareTo, coderWorkspace } = message.payload;
    try {
      await this.assertDaemonRootAllowed(repoDir, coderWorkspace);
      const { files, mergeBase, head } = await getBranchFiles(
        repoDir,
        base,
        this.gitRunnerFor(coderWorkspace),
        compareTo,
      );
      this.send({
        type: 'GIT_BRANCH_FILES_RESPONSE',
        payload: { requestId, files, mergeBase, head },
      });
    } catch (err) {
      this.send({
        type: 'GIT_BRANCH_FILES_RESPONSE',
        payload: { requestId, error: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  private async handleGitFetchRequest(message: GitFetchRequestMessage): Promise<void> {
    const { requestId, repoDir, base, refspec, coderWorkspace } = message.payload;
    try {
      await this.assertDaemonRootAllowed(repoDir, coderWorkspace);
      if (refspec) validateFetchRefspec(refspec);
      const runner = this.gitRunnerFor(coderWorkspace);
      const target = await remoteForBase(repoDir, base, runner);
      if (target && !refspec) validateRef(target.branch, 'branch');
      if (target) await fetchRemote(repoDir, target.remote, refspec ?? target.branch, runner);
      this.send({ type: 'GIT_FETCH_RESPONSE', payload: { requestId, remote: target?.remote } });
    } catch (err) {
      this.send({
        type: 'GIT_FETCH_RESPONSE',
        payload: { requestId, error: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  private async handleGitDeleteRefsRequest(message: GitDeleteRefsRequestMessage): Promise<void> {
    const { requestId, repoDir, refs, coderWorkspace } = message.payload;
    try {
      await this.assertDaemonRootAllowed(repoDir, coderWorkspace);
      await deleteRefs(repoDir, refs, this.gitRunnerFor(coderWorkspace));
      this.send({ type: 'GIT_DELETE_REFS_RESPONSE', payload: { requestId } });
    } catch (err) {
      this.send({
        type: 'GIT_DELETE_REFS_RESPONSE',
        payload: { requestId, error: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  private async handleGitResetHardRequest(message: GitResetHardRequestMessage): Promise<void> {
    const { requestId, repoDir, ref, coderWorkspace } = message.payload;
    try {
      await this.assertDaemonRootAllowed(repoDir, coderWorkspace);
      await resetHard(repoDir, ref, this.gitRunnerFor(coderWorkspace));
      this.send({ type: 'GIT_RESET_HARD_RESPONSE', payload: { requestId } });
    } catch (err) {
      this.send({
        type: 'GIT_RESET_HARD_RESPONSE',
        payload: {
          requestId,
          error: err instanceof Error ? err.message : String(err),
        },
      });
    }
  }

  private async handleGitRemoteUrlRequest(message: GitRemoteUrlRequestMessage): Promise<void> {
    const { requestId, repoDir, coderWorkspace } = message.payload;
    try {
      await this.assertDaemonRootAllowed(repoDir, coderWorkspace);
      const originUrl = await getOriginUrl(repoDir, this.gitRunnerFor(coderWorkspace));
      const url =
        originUrl !== null && !coderWorkspace ? await expandGithubSshAlias(originUrl) : originUrl;
      this.send({ type: 'GIT_REMOTE_URL_RESPONSE', payload: { requestId, url } });
    } catch (err) {
      this.send({
        type: 'GIT_REMOTE_URL_RESPONSE',
        payload: { requestId, error: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  private async handleGitBranchRequest(message: GitBranchRequestMessage): Promise<void> {
    const { requestId, repoDir, coderWorkspace } = message.payload;
    try {
      await this.assertDaemonRootAllowed(repoDir, coderWorkspace);
      const runGit = this.gitRunnerFor(coderWorkspace);
      const branch = await getCurrentBranch(repoDir, runGit);
      const repoRoot = await getRepoRoot(repoDir, runGit);
      this.send({ type: 'GIT_BRANCH_RESPONSE', payload: { requestId, branch, repoRoot } });
    } catch (err) {
      this.send({
        type: 'GIT_BRANCH_RESPONSE',
        payload: { requestId, error: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  private async handleGitDefaultBaseRequest(message: GitDefaultBaseRequestMessage): Promise<void> {
    const { requestId, repoDir, coderWorkspace } = message.payload;
    try {
      await this.assertDaemonRootAllowed(repoDir, coderWorkspace);
      const base = await resolveDefaultBase(repoDir, this.gitRunnerFor(coderWorkspace));
      this.send({
        type: 'GIT_DEFAULT_BASE_RESPONSE',
        payload: { requestId, base },
      });
    } catch (err) {
      this.send({
        type: 'GIT_DEFAULT_BASE_RESPONSE',
        payload: { requestId, error: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  private async handleGitWorktreeListRequest(
    message: GitWorktreeListRequestMessage,
  ): Promise<void> {
    const { requestId, repoDir, resolvePath, coderWorkspace } = message.payload;
    try {
      await this.assertDaemonRootAllowed(repoDir, coderWorkspace);
      if (resolvePath) await this.assertDaemonRootAllowed(resolvePath, coderWorkspace);
      const runGit = this.gitRunnerFor(coderWorkspace);
      const worktrees = await listWorktrees(repoDir, runGit);
      const resolvedPath = resolvePath ? await resolveGitRoot(resolvePath, runGit) : undefined;
      this.send({
        type: 'GIT_WORKTREE_LIST_RESPONSE',
        payload: { requestId, worktrees, resolvedPath },
      });
    } catch (err) {
      this.send({
        type: 'GIT_WORKTREE_LIST_RESPONSE',
        payload: { requestId, error: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  private async handleDirListRequest(message: DirListRequestMessage): Promise<void> {
    const { requestId, dirPath, containerDir } = message.payload;
    if (!(await this.isDaemonPathAllowed(dirPath))) {
      console.warn(`[ws-main] DIR_LIST_REQUEST: rejected path outside allowed roots: ${dirPath}`);
      this.send({
        type: 'DIR_LIST_RESPONSE',
        payload: { requestId, error: `Path is outside allowed workspace roots: ${dirPath}` },
      });
      return;
    }
    try {
      const listing = containerDir
        ? await withGuardedDir(dirPath, await this.modPathCheck(containerDir), listDir)
        : await listDir(dirPath);
      this.send({
        type: 'DIR_LIST_RESPONSE',
        payload: { requestId, ...listing },
      });
    } catch (err) {
      this.send({
        type: 'DIR_LIST_RESPONSE',
        payload: { requestId, error: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  private async handleCreateDirRequest(message: CreateDirRequestMessage): Promise<void> {
    const { requestId, paths } = message.payload;
    if (paths.length > MAX_CREATE_DIR_PATHS) {
      this.send({
        type: 'CREATE_DIR_RESPONSE',
        payload: {
          requestId,
          error: `Too many paths: ${paths.length} exceeds the limit of ${MAX_CREATE_DIR_PATHS}`,
        },
      });
      return;
    }
    const verdicts = await Promise.all(paths.map((p) => this.isDaemonPathAllowed(p)));
    const disallowed = paths.filter((_, i) => !verdicts[i]);
    if (disallowed.length > 0) {
      console.warn(
        `[ws-main] CREATE_DIR_REQUEST: rejected paths outside allowed roots: ${disallowed.join(', ')}`,
      );
      this.send({
        type: 'CREATE_DIR_RESPONSE',
        payload: {
          requestId,
          error: `Path(s) outside allowed workspace roots: ${disallowed.join(', ')}`,
        },
      });
      return;
    }
    try {
      await Promise.all(paths.map((p) => this.assertDaemonWriteAllowed(p, 'path')));
      const results = await Promise.all(
        paths.map(async (p) => {
          try {
            await mkdirGuarded(p, (real) => this.assertDaemonWriteAllowed(real, 'path'));
            return { path: p, success: true };
          } catch (err) {
            return {
              path: p,
              success: false,
              error: err instanceof Error ? err.message : String(err),
            };
          }
        }),
      );
      this.send({
        type: 'CREATE_DIR_RESPONSE',
        payload: { requestId, results },
      });
    } catch (err) {
      this.send({
        type: 'CREATE_DIR_RESPONSE',
        payload: { requestId, error: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  private async handleFsDeleteRequest(message: FsDeleteRequestMessage): Promise<void> {
    const { requestId, rootDir, relPath } = message.payload;
    try {
      const resolved = resolveContainedPath(rootDir, relPath, 'relPath');
      await this.assertDaemonWriteAllowed(resolved, 'relPath', { asEntry: true });
      if (resolved === path.resolve(rootDir)) {
        throw new Error('Cannot delete root directory');
      }
      await rm(resolved, { recursive: true });
      this.send({
        type: 'FS_DELETE_RESPONSE',
        payload: { requestId, success: true },
      });
    } catch (err) {
      this.send({
        type: 'FS_DELETE_RESPONSE',
        payload: { requestId, error: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  private async handleFsRenameRequest(message: FsRenameRequestMessage): Promise<void> {
    const { requestId, rootDir, oldRelPath, newRelPath } = message.payload;
    try {
      const resolvedOld = resolveContainedPath(rootDir, oldRelPath, 'oldRelPath');
      const resolvedNew = resolveContainedPath(rootDir, newRelPath, 'newRelPath');
      await this.assertDaemonWriteAllowed(resolvedOld, 'oldRelPath', { asEntry: true });
      await this.assertDaemonWriteAllowed(resolvedNew, 'newRelPath', { asEntry: true });
      try {
        await stat(resolvedNew);
        throw new Error(`Target already exists: ${newRelPath}`);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw err;
        }
      }
      await mkdir(path.dirname(resolvedNew), { recursive: true });
      await rename(resolvedOld, resolvedNew);
      this.send({
        type: 'FS_RENAME_RESPONSE',
        payload: { requestId, success: true },
      });
    } catch (err) {
      this.send({
        type: 'FS_RENAME_RESPONSE',
        payload: { requestId, error: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  private async handleFileReadRequest(message: FileReadRequestMessage): Promise<void> {
    const { requestId, repoDir, filePath, ref, coderWorkspace, tailBytes, containerDir } =
      message.payload;
    try {
      if (containerDir && (ref || coderWorkspace)) {
        throw new Error('A mod can only read local working files.');
      }
      await this.assertDaemonRootAllowed(repoDir, coderWorkspace);
      const check = containerDir
        ? await this.modPathCheck(containerDir)
        : (real: string) => this.assertDaemonRootAllowed(real);
      if (!coderWorkspace && (!ref || tailBytes)) {
        await this.assertDaemonRootAllowed(resolveAndValidatePath(repoDir, filePath));
      }
      let content: string;
      if (coderWorkspace) {
        if (ref) {
          content = await getFileContent(repoDir, filePath, ref, this.gitRunnerFor(coderWorkspace));
        } else {
          const posixPath = filePath.startsWith('/') ? filePath : `${repoDir}/${filePath}`;
          const { stdout } = tailBytes
            ? await this.coderManager.execCapture(coderWorkspace, 'tail', [
                '-c',
                String(tailBytes),
                posixPath,
              ])
            : await this.coderManager.execCapture(coderWorkspace, 'cat', [posixPath]);
          content = stdout;
        }
      } else if (!ref) {
        const fullPath = resolveAndValidatePath(repoDir, filePath);
        if (containerDir) await check(await realpathNearest(fullPath));
        content = await readFileGuarded(fullPath, check, tailBytes);
      } else {
        content = await getFileContent(repoDir, filePath, ref);
      }
      this.send({
        type: 'FILE_READ_RESPONSE',
        payload: { requestId, content },
      });
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      console.error(
        `[ws-main] FILE_READ_REQUEST failed repoDir=${repoDir} filePath=${filePath}: ${error}`,
      );
      this.send({
        type: 'FILE_READ_RESPONSE',
        payload: { requestId, error },
      });
    }
  }

  private async handleFileReadImageRequest(message: FileReadImageRequestMessage): Promise<void> {
    const { requestId, repoDir, filePath, ref, coderWorkspace } = message.payload;
    try {
      await this.assertDaemonRootAllowed(repoDir, coderWorkspace);
      if (!coderWorkspace && !ref) {
        await this.assertDaemonRootAllowed(resolveAndValidatePath(repoDir, filePath));
      }
      let base64: string;
      if (coderWorkspace) {
        base64 = await this.readCoderImageBase64(coderWorkspace, repoDir, filePath, ref);
        if (base64.length * 0.75 > MAX_IMAGE_BYTES) {
          throw new Error('Image too large to preview (max 10MB)');
        }
      } else {
        const bytes = ref
          ? await getFileBytes(repoDir, filePath, ref, MAX_IMAGE_BYTES)
          : await readBytesGuarded(
              resolveAndValidatePath(repoDir, filePath),
              (real) => this.assertDaemonRootAllowed(real),
              MAX_IMAGE_BYTES,
            );
        base64 = bytes.toString('base64');
      }
      this.send({
        type: 'FILE_READ_IMAGE_RESPONSE',
        payload: { requestId, base64 },
      });
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      console.error(
        `[ws-main] FILE_READ_IMAGE_REQUEST failed repoDir=${repoDir} filePath=${filePath}: ${error}`,
      );
      this.send({
        type: 'FILE_READ_IMAGE_RESPONSE',
        payload: { requestId, error },
      });
    }
  }

  private async handleFileReadRangeRequest(message: FileReadRangeRequestMessage): Promise<void> {
    const { requestId, repoDir, filePath, offset, length } = message.payload;
    try {
      if (!Number.isSafeInteger(offset) || offset < 0) {
        throw new Error(`Invalid offset: ${offset}`);
      }
      if (!Number.isSafeInteger(length) || length < 0 || length > MAX_RANGE_BYTES) {
        throw new Error(`Invalid length: ${length} (max ${MAX_RANGE_BYTES} bytes a call)`);
      }
      const check = await this.modPathCheck(repoDir);
      const fullPath = resolveAndValidatePath(repoDir, filePath);
      await this.assertDaemonRootAllowed(fullPath);
      await check(await realpathNearest(fullPath));
      const { size, mtimeMs, bytes } = await readRangeGuarded(fullPath, check, offset, length);
      this.send({
        type: 'FILE_READ_RANGE_RESPONSE',
        payload: { requestId, size, mtimeMs, base64: bytes.toString('base64') },
      });
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      console.error(
        `[ws-main] FILE_READ_RANGE_REQUEST failed repoDir=${repoDir} filePath=${filePath}: ${error}`,
      );
      this.send({ type: 'FILE_READ_RANGE_RESPONSE', payload: { requestId, error } });
    }
  }

  private handleModServerStartRequest(message: ModServerStartRequestMessage): void {
    const { requestId, ...request } = message.payload;
    this.replyModServer(requestId, async () => {
      const { containerDir, modDir, cwd, write } = request;
      for (const hostPath of [containerDir, modDir, cwd, ...write]) {
        await this.assertDaemonRootAllowed(hostPath);
      }
      return this.modServers.start(request);
    });
  }

  private async replyModServer(
    requestId: string,
    run: () => ModServerState | Promise<ModServerState>,
  ): Promise<void> {
    try {
      const state = await run();
      this.send({ type: 'MOD_SERVER_RESPONSE', payload: { requestId, state } });
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      console.error(`[ws-main] mod server request failed: ${error}`);
      this.send({ type: 'MOD_SERVER_RESPONSE', payload: { requestId, error } });
    }
  }

  /**
   * Read image bytes from a Coder workspace as base64. Binary content can't ride
   * stdout as a UTF-8 string, so we pipe through the remote `base64` encoder and
   * receive ASCII (whitespace is stripped before decoding on the server).
   */
  private async readCoderImageBase64(
    workspace: string,
    repoDir: string,
    filePath: string,
    ref?: string,
  ): Promise<string> {
    const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
    let script: string;
    if (ref) {
      // Reject refs that could be read as git flags (arg injection), matching
      // the validation applied to local git show in git/index.ts.
      validateRef(ref);
      let root = repoDir;
      try {
        const { stdout: rootOut } = await this.gitRunnerFor(workspace)([
          '-C',
          repoDir,
          'rev-parse',
          '--show-toplevel',
        ]);
        root = rootOut.trim() || repoDir;
      } catch {
        // Not a git repo / rev-parse failed — fall back to repoDir, mirroring
        // the local getGitRoot behaviour.
      }
      script = `git -C ${quote(root)} show ${quote(`${ref}:${filePath}`)} | base64`;
    } else {
      const posixPath = filePath.startsWith('/') ? filePath : `${repoDir}/${filePath}`;
      script = `base64 ${quote(posixPath)}`;
    }
    const { stdout } = await this.coderManager.execCapture(workspace, 'sh', ['-c', script]);
    return stdout.replace(/\s+/g, '');
  }

  private async handleGlobFilesRequest(message: GlobFilesRequestMessage): Promise<void> {
    const { requestId, repoDir, patterns } = message.payload;
    if (!(await this.isDaemonPathAllowed(repoDir))) {
      console.warn(`[ws-main] GLOB_FILES_REQUEST: rejected path outside allowed roots: ${repoDir}`);
      this.send({
        type: 'GLOB_FILES_RESPONSE',
        payload: { requestId, error: `Path is outside allowed workspace roots: ${repoDir}` },
      });
      return;
    }
    try {
      const files = await globTestFiles(repoDir, patterns);
      console.log(
        `[ws-main] GLOB_FILES_REQUEST repoDir=${repoDir} patterns=${patterns.join(',')} -> ${files.length} file(s)`,
      );
      this.send({
        type: 'GLOB_FILES_RESPONSE',
        payload: { requestId, files },
      });
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      console.error(`[ws-main] GLOB_FILES_REQUEST failed repoDir=${repoDir}: ${error}`);
      this.send({
        type: 'GLOB_FILES_RESPONSE',
        payload: { requestId, error },
      });
    }
  }

  private async handleFileWriteRequest(message: FileWriteRequestMessage): Promise<void> {
    const { requestId, repoDir, filePath, content, encoding, coderWorkspace, modGuard } =
      message.payload;
    const data = encoding === 'base64' ? Buffer.from(content, 'base64') : content;
    try {
      await this.assertDaemonRootAllowed(repoDir, coderWorkspace);
      if (modGuard) {
        if (coderWorkspace) throw new Error('A mod cannot write into a Coder workspace.');
        const fullPath = resolveAndValidatePath(repoDir, filePath);
        await writeModFile(fullPath, data, repoDir, modGuard, (real) =>
          this.assertDaemonWriteAllowed(real, 'filePath'),
        );
      } else if (coderWorkspace) {
        const posixPath = filePath.startsWith('/') ? filePath : `${repoDir}/${filePath}`;
        const safeFilePath = posixPath.replace(/'/g, "'\\''");
        const remoteCmd = `mkdir -p "$(dirname '${safeFilePath}')" && cat > '${safeFilePath}'`;
        const child = execFile('coder', [
          'ssh',
          '--no-wait',
          coderWorkspace,
          '--',
          'bash',
          '-c',
          remoteCmd,
        ]);
        let stderrBuf = '';
        child.stderr?.on('data', (chunk: Buffer) => {
          stderrBuf += chunk.toString('utf8');
        });
        child.stdin?.on('error', () => {});
        child.stdin?.write(data);
        child.stdin?.end();
        await new Promise<void>((resolve, reject) => {
          child.on('close', (code) => {
            if (code !== 0) {
              const stderr = stderrBuf.trim();
              const suffix = stderr ? `: ${stderr}` : '';
              reject(new Error(`coder ssh write failed (exit ${code})${suffix}`));
            } else {
              resolve();
            }
          });
          child.on('error', reject);
        });
      } else {
        const fullPath = resolveAndValidatePath(repoDir, filePath);
        await this.assertDaemonWriteAllowed(fullPath, 'filePath');
        await writeFileGuarded(fullPath, data, (real) =>
          this.assertDaemonWriteAllowed(real, 'filePath'),
        );
      }
      this.send({
        type: 'FILE_WRITE_RESPONSE',
        payload: { requestId, success: true },
      });
    } catch (err) {
      this.send({
        type: 'FILE_WRITE_RESPONSE',
        payload: { requestId, error: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  /**
   * Expand a glob inside the Coder workspace and return the newest match. The
   * pattern reaches the remote shell unquoted, so each space-separated
   * alternative is checked against a workspace-relative shape rather than
   * escaped — no metacharacters, no absolute paths, no traversal, and no
   * leading `-`, which `ls` would read as a flag instead of a path.
   */
  private async resolveRemoteGlob(coderWorkspace: string, pattern: string): Promise<string> {
    const alternatives = pattern.split(' ').filter(Boolean);
    const safe =
      alternatives.length > 0 &&
      alternatives.every(
        (alt) =>
          /^[A-Za-z0-9._*][A-Za-z0-9._*-]*(\/[A-Za-z0-9._*-]+)*$/.test(alt) && !alt.includes('..'),
      );
    if (!safe) {
      throw new Error(`Unsafe remote glob pattern: ${pattern}`);
    }
    const { stdout } = await this.coderManager.execCapture(coderWorkspace, 'sh', [
      '-c',
      `ls -1t ${pattern} 2>/dev/null | head -n 1`,
    ]);
    const resolved = stdout.trim();
    if (!resolved) throw new Error(`No remote file matches ${pattern}`);
    return resolved;
  }

  private async handleRemoteFilePullRequest(message: RemoteFilePullRequestMessage): Promise<void> {
    const { requestId, coderWorkspace, filePath, resolveGlob } = message.payload;
    try {
      const target = resolveGlob
        ? await this.resolveRemoteGlob(coderWorkspace, filePath)
        : filePath;
      const { stdout } = await this.coderManager.execCapture(coderWorkspace, 'cat', [target]);
      this.send({
        type: 'REMOTE_FILE_PULL_RESPONSE',
        payload: { requestId, content: stdout, filePath: target },
      });
    } catch (err) {
      this.send({
        type: 'REMOTE_FILE_PULL_RESPONSE',
        payload: { requestId, error: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  private async handleRemoteFilePushRequest(message: RemoteFilePushRequestMessage): Promise<void> {
    const { requestId, coderWorkspace, filePath, content } = message.payload;
    try {
      assertCoderWorkspaceName(coderWorkspace);
      const safeFilePath = filePath.replace(/'/g, "'\\''");
      const remoteCmd = `mkdir -p "$(dirname '${safeFilePath}')" && cat > '${safeFilePath}'`;
      const child = execFile('coder', [
        'ssh',
        '--no-wait',
        coderWorkspace,
        '--',
        'bash',
        '-c',
        remoteCmd,
      ]);
      let stderrBuf = '';
      child.stderr?.on('data', (chunk: Buffer) => {
        stderrBuf += chunk.toString('utf8');
      });
      // If the remote shell exits before stdin drains (e.g. mkdir fails), writes
      // to stdin emit EPIPE. Swallow here — the real failure surfaces via `close`.
      child.stdin?.on('error', () => {});
      child.stdin?.write(content);
      child.stdin?.end();
      await new Promise<void>((resolve, reject) => {
        child.on('close', (code) => {
          if (code !== 0) {
            const stderr = stderrBuf.trim();
            const suffix = stderr ? `: ${stderr}` : '';
            reject(new Error(`coder ssh push failed (exit ${code})${suffix}`));
          } else {
            resolve();
          }
        });
        child.on('error', reject);
      });
      this.send({
        type: 'REMOTE_FILE_PUSH_RESPONSE',
        payload: { requestId, success: true },
      });
    } catch (err) {
      this.send({
        type: 'REMOTE_FILE_PUSH_RESPONSE',
        payload: { requestId, error: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  private async handleWorktreeMergeRequest(message: WorktreeMergeRequestMessage): Promise<void> {
    const { requestId, worktreePath, repoDir, coderWorkspace } = message.payload;
    const runGit = this.gitRunnerFor(coderWorkspace);

    try {
      await this.assertDaemonRootAllowed(repoDir, coderWorkspace);
      // Match by basename: worktree paths are `<repo>/.claude/worktrees/engy-session-<id>`
      // with a unique session id, so the basename uniquely identifies the entry.
      // This sidesteps tilde-vs-absolute differences when the stored path uses `~`
      // but `git worktree list` reports absolute paths.
      const wantBasename = path.basename(worktreePath);
      const worktrees = await listWorktrees(repoDir, runGit);
      const branch = worktrees.find((w) => path.basename(w.path) === wantBasename)?.branch ?? null;

      if (!branch) {
        this.send({
          type: 'WORKTREE_MERGE_RESULT',
          payload: { requestId, error: `No branch found for worktree: ${worktreePath}` },
        });
        return;
      }

      await runGit(['-C', repoDir, 'merge', '--no-ff', branch]);

      this.send({
        type: 'WORKTREE_MERGE_RESULT',
        payload: { requestId, success: true, branch },
      });
    } catch (err) {
      this.send({
        type: 'WORKTREE_MERGE_RESULT',
        payload: { requestId, error: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  private async handleWorktreeAddRequest(message: WorktreeAddRequestMessage): Promise<void> {
    const { requestId, repoDir, worktreePath, branch, createBranch, baseRef, coderWorkspace } =
      message.payload;
    const runGit = this.gitRunnerFor(coderWorkspace);

    try {
      await this.assertDaemonRootAllowed(repoDir, coderWorkspace);
      // `branch` and `baseRef` land as bare positionals, where a leading '-' is
      // parsed by git as a flag rather than a ref. The server's BRANCH_RE also
      // rejects that, but every other ref interpolation in the daemon validates
      // locally too (see git/index.ts) — the guard should not live only on the
      // far side of the socket.
      validateRef(branch, 'branch');
      if (baseRef) validateRef(baseRef, 'baseRef');
      if (!coderWorkspace) {
        await this.assertDaemonRootAllowed(path.resolve(repoDir, worktreePath));
      }

      const args = ['-C', repoDir, 'worktree', 'add'];
      if (createBranch) args.push('-b', branch);
      args.push('--', worktreePath);
      if (createBranch && baseRef) args.push(baseRef);
      if (!createBranch) args.push(branch);

      await runGit(args);
      this.send({
        type: 'WORKTREE_ADD_RESULT',
        payload: { requestId, success: true, worktreePath, branch },
      });
    } catch (err) {
      const errorMsg = errorText(err);
      this.send({
        type: 'WORKTREE_ADD_RESULT',
        payload: { requestId, error: errorMsg, code: classifyWorktreeAddError(errorMsg) },
      });
    }
  }

  private async handleWorktreeRemoveRequest(message: WorktreeRemoveRequestMessage): Promise<void> {
    const { requestId, repoDir, worktreePath, force, coderWorkspace } = message.payload;
    const runGit = this.gitRunnerFor(coderWorkspace);

    const args = ['-C', repoDir, 'worktree', 'remove'];
    if (force) args.push('--force');
    args.push(worktreePath);

    try {
      // repoDir only: git refuses to remove a path that is not one of its own
      // worktrees, and worktreePath can sit outside the daemon's roots when the
      // server owns a different ENGY_DIR.
      await this.assertDaemonRootAllowed(repoDir, coderWorkspace);
      await runGit(args);
      this.send({
        type: 'WORKTREE_REMOVE_RESULT',
        payload: { requestId, success: true },
      });
    } catch (err) {
      const errorMsg = errorText(err);
      this.send({
        type: 'WORKTREE_REMOVE_RESULT',
        payload: { requestId, error: errorMsg, code: classifyWorktreeRemoveError(errorMsg) },
      });
    }
  }

  private async handleContainerUpRequest(message: ContainerUpRequestMessage): Promise<void> {
    const { requestId, workspaceFolder, repos, config, executionBackend, coderWorkspace } =
      message.payload;
    try {
      if (executionBackend === 'coder' && coderWorkspace) {
        await this.coderManager.up(coderWorkspace, (line) => {
          this.send({
            type: 'CONTAINER_PROGRESS_EVENT',
            payload: { requestId, line },
          });
        });
        this.send({
          type: 'CONTAINER_UP_RESPONSE',
          payload: { requestId, containerId: coderWorkspace },
        });
      } else {
        await this.assertDaemonRootAllowed(workspaceFolder);
        await this.assertReposAllowed(repos);
        await generateDevcontainerConfig({
          docsDir: workspaceFolder,
          repos: repos ?? [],
          containerConfig: config,
        });
        const result = await this.containerManager.up(workspaceFolder, (line) => {
          this.send({
            type: 'CONTAINER_PROGRESS_EVENT',
            payload: { requestId, line },
          });
        });
        this.send({
          type: 'CONTAINER_UP_RESPONSE',
          payload: { requestId, containerId: result.containerId },
        });
      }
    } catch (err) {
      this.send({
        type: 'CONTAINER_UP_RESPONSE',
        payload: { requestId, error: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  private async assertReposAllowed(repos: string[] | undefined): Promise<void> {
    for (const repo of repos ?? []) await this.assertDaemonRootAllowed(repo);
  }

  private async handleDevcontainerConfigGenerate(
    message: DevcontainerConfigGenerateRequestMessage,
  ): Promise<void> {
    const { requestId, workspaceFolder, repos, config } = message.payload;
    try {
      await this.assertDaemonRootAllowed(workspaceFolder);
      await this.assertReposAllowed(repos);
      await generateDevcontainerConfig({
        docsDir: workspaceFolder,
        repos: repos ?? [],
        containerConfig: config,
      });
      this.send({
        type: 'DEVCONTAINER_CONFIG_GENERATE_RESPONSE',
        payload: { requestId, success: true },
      });
    } catch (err) {
      this.send({
        type: 'DEVCONTAINER_CONFIG_GENERATE_RESPONSE',
        payload: { requestId, error: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  private async handleContainerDownRequest(message: ContainerDownRequestMessage): Promise<void> {
    const { requestId, workspaceFolder } = message.payload;
    try {
      await this.assertDaemonRootAllowed(workspaceFolder);
      await this.containerManager.down(workspaceFolder);
      this.send({
        type: 'CONTAINER_DOWN_RESPONSE',
        payload: { requestId, success: true },
      });
    } catch (err) {
      this.send({
        type: 'CONTAINER_DOWN_RESPONSE',
        payload: { requestId, error: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  private async handleContainerStatusRequest(
    message: ContainerStatusRequestMessage,
  ): Promise<void> {
    const { requestId, workspaceFolder } = message.payload;
    try {
      await this.assertDaemonRootAllowed(workspaceFolder);
      const result = await this.containerManager.status(workspaceFolder);
      this.send({
        type: 'CONTAINER_STATUS_RESPONSE',
        payload: { requestId, ...result },
      });
    } catch (err) {
      this.send({
        type: 'CONTAINER_STATUS_RESPONSE',
        payload: { requestId, error: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  private async handleExecutionStartRequest(message: ExecutionStartRequestMessage): Promise<void> {
    const { requestId, sessionId, prompt, flags, config } = message.payload;
    console.log(
      `[ws-main] EXECUTION_START_REQUEST: session=${sessionId} repo=${config?.repoPath} container=${config?.containerMode} flags=${flags?.length ?? 0}`,
    );
    try {
      if (config && !config.coderWorkspace) {
        if (config.repoPath) await this.assertDaemonRootAllowed(config.repoPath);
        if (config.existingWorktreePath) {
          await this.assertDaemonRootAllowed(config.existingWorktreePath);
        }
        if (config.containerWorkspaceFolder) {
          await this.assertDaemonRootAllowed(config.containerWorkspaceFolder);
        }
      }
      const runnerConfig = {
        repoPath: config?.repoPath ?? '',
        containerMode: config?.containerMode ?? false,
        containerWorkspaceFolder: config?.containerWorkspaceFolder,
        coderWorkspace: config?.coderWorkspace,
        coderRepoBasePath: config?.coderRepoBasePath,
        remote: config?.remote,
        serverPort: this.serverPort,
        env: config?.env,
        existingWorktreePath: config?.existingWorktreePath,
      };

      await this.runner.start(sessionId, prompt, flags ?? [], runnerConfig);

      console.log(`[ws-main] EXECUTION_START_RESPONSE: session=${sessionId} ok`);
      this.send({
        type: 'EXECUTION_START_RESPONSE',
        payload: { requestId, sessionId },
      });
    } catch (err) {
      console.error(
        `[ws-main] EXECUTION_START_RESPONSE: error=${err instanceof Error ? err.message : String(err)}`,
      );
      this.send({
        type: 'EXECUTION_START_RESPONSE',
        payload: { requestId, error: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  private handleExecutionStopRequest(message: ExecutionStopRequestMessage): void {
    const { requestId, sessionId } = message.payload;
    try {
      this.runner.stop(sessionId);
      this.send({
        type: 'EXECUTION_STOP_RESPONSE',
        payload: { requestId, success: true },
      });
    } catch (err) {
      this.send({
        type: 'EXECUTION_STOP_RESPONSE',
        payload: { requestId, error: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  private async handleUsageScanRequest(message: UsageScanRequestMessage): Promise<void> {
    const { requestId, knownFiles, sealedDates, since } = message.payload;
    try {
      const result = await scanUsage({
        homeDir: os.homedir(),
        knownFiles,
        sealedDates: new Set(sealedDates),
        since,
      });
      this.send({
        type: 'USAGE_SCAN_RESPONSE',
        payload: { requestId, ...result },
      });
    } catch (err) {
      this.send({
        type: 'USAGE_SCAN_RESPONSE',
        payload: { requestId, error: errorText(err) },
      });
    }
  }

  private scheduleReconnect(): void {
    if (this.intentionallyClosed) return;

    const delay = computeBackoff(this.attempt);
    console.log(
      `[ws-main] Scheduling reconnect attempt=${this.attempt} delay=${Math.round(delay)}ms`,
    );
    this.attempt++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.createConnection();
    }, delay);
  }

  private scheduleTerminalReconnect(): void {
    if (this.intentionallyClosed) return;

    const delay = computeBackoff(this.terminalAttempt);
    console.log(
      `[ws-terminal] Scheduling reconnect attempt=${this.terminalAttempt} delay=${Math.round(delay)}ms`,
    );
    this.terminalAttempt++;
    this.terminalReconnectTimer = setTimeout(() => {
      this.terminalReconnectTimer = null;
      this.createTerminalConnection();
    }, delay);
  }
}
