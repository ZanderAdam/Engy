import { randomUUID } from 'node:crypto';
import path, { posix } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { eq } from 'drizzle-orm';
import type {
  ClientToServerMessage,
  RegisterMessage,
  ValidatePathsRequestMessage,
  SearchFilesRequestMessage,
  ContainerUpRequestMessage,
  ExecutionStartConfig,
  WorktreeAddErrorCode,
  WorktreeRemoveErrorCode,
  FleetingMemoryType,
  BranchDiffTarget,
  GitPatchSpec,
  UsageScanFileState,
  ModServerStartRequestMessage,
  ModServerState,
  ModWriteGuard,
} from '@engy/common';
import type {
  AppState,
  GitStatusResult,
  GitLogResult,
  GitShowResult,
  GitPatchResult,
  GitBranchFilesResult,
  GitBranchResult,
  GitDefaultBaseResult,
  GitFetchResult,
  GitRemoteUrlResult,
  GitWorktreeListResult,
  ContainerUpResult,
  ExecutionStartResult,
  ExecutionStopResult,
  DirListResult,
  FileReadResult,
  FileReadImageResult,
  FileReadRangeResult,
  GlobFilesResult,
  FileWriteResult,
  RemoteFilePullResult,
  RemoteFilePushResult,
  WorktreeMergeResult,
  WorktreeAddResult,
  CreateDirResult,
  FsDeleteResult,
  FsRenameResult,
  UsageScanDispatchResult,
} from '../trpc/context';
import { getDb } from '../db/client';
import {
  workspaces,
  agentSessions,
  tasks,
  taskGroups,
  projects,
  fleetingMemories,
  modTrust,
} from '../db/schema';
import { clearModServerStates, setModServerState } from '../mods/server-state';
import { writePlanFile } from '../plan/service';
import { planFilePathFromStem, taskPlanSlug } from '../../lib/plan-naming';
import { getWorkspaceDir } from '../engy-dir/init';
import {
  broadcastFileChange,
  broadcastTaskChange,
  broadcastTerminalBranchChange,
} from './broadcast';
import { resolveTrackedDir } from '../hooks/cwd';
import { sendWatchPathsSync } from './watch-subscriptions';
import { persistTerminalSession } from './terminal-session-store';
import {
  authenticateDaemonSocket,
  createPendingDaemonSockets,
  getDaemonSecret,
  selectDaemonSubprotocol,
} from '../lib/daemon-secret';

const VALIDATION_TIMEOUT_MS = 5_000;
const FILE_SEARCH_TIMEOUT_MS = 10_000;
const GIT_TIMEOUT_MS = 15_000;
// Shared by worktree mutations and base fetching — both reach past a local read.
const WORKTREE_MERGE_TIMEOUT_MS = 60_000;
const CONTAINER_TIMEOUT_MS = 300_000;
// A cold full scan of a large transcript tree is ~3.5s per the measured
// baseline; this leaves headroom well past that for a first-ever scan.
const USAGE_SCAN_TIMEOUT_MS = 60_000;

const DAEMON_MAX_PAYLOAD_BYTES = 64 * 1024 * 1024;

export function createWebSocketServer(
  state: AppState,
  opts?: { daemonSecret?: string; handshakeTimeoutMs?: number },
): WebSocketServer {
  const daemonSecret = opts?.daemonSecret ?? getDaemonSecret();
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: DAEMON_MAX_PAYLOAD_BYTES,
    handleProtocols: selectDaemonSubprotocol,
  });

  const pending = createPendingDaemonSockets();
  wss.on('connection', (ws: WebSocket) => {
    void authenticateDaemonSocket(ws, {
      secret: daemonSecret,
      pending,
      timeoutMs: opts?.handshakeTimeoutMs,
    }).then((accepted) => {
      if (accepted) attachDaemonControlSocket(ws, state);
    });
  });

  return wss;
}

function attachDaemonControlSocket(ws: WebSocket, state: AppState): void {
  console.log('[ws-main-server] New connection');

  ws.on('message', (raw: Buffer | string) => {
    let msg: ClientToServerMessage;
    try {
      msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf-8'));
    } catch {
      return;
    }

    handleMessage(ws, msg, state);
  });

  ws.on('close', (code, reason) => {
    const wasDaemon = state.daemon === ws;
    console.log(
      `[ws-main-server] Connection closed: code=${code} reason=${reason?.toString() ?? ''} wasDaemon=${wasDaemon}`,
    );
    if (wasDaemon) {
      state.daemon = null;
      state.daemonHomeDir = null;
      rejectAllPending(state);
      clearModServerStates();
    }
  });

  ws.on('error', (err) => {
    console.error(`[ws-main-server] Error: ${err.message}`);
  });
}

function rejectAllPending(state: AppState): void {
  const pendingMaps = [
    state.pendingValidations,
    state.pendingFileSearches,
    state.pendingGitStatus,
    state.pendingGitLog,
    state.pendingGitShow,
    state.pendingGitPatch,
    state.pendingGitBranchFiles,
    state.pendingGitBranch,
    state.pendingGitDefaultBase,
    state.pendingGitFetch,
    state.pendingGitResetHard,
    state.pendingGitDeleteRefs,
    state.pendingGitRemoteUrl,
    state.pendingContainerUp,
    state.pendingContainerDown,
    state.pendingContainerStatus,
    state.pendingDevcontainerGenerate,
    state.pendingExecutionStart,
    state.pendingExecutionStop,
    state.pendingDirList,
    state.pendingFileRead,
    state.pendingFileReadImage,
    state.pendingModServer,
    state.pendingFileReadRange,
    state.pendingGlobFiles,
    state.pendingFileWrite,
    state.pendingRemoteFilePull,
    state.pendingRemoteFilePush,
    state.pendingWorktreeMerge,
    state.pendingWorktreeAdd,
    state.pendingWorktreeRemove,
    state.pendingGitWorktreeList,
    state.pendingCreateDirs,
    state.pendingFsDelete,
    state.pendingFsRename,
    state.pendingUsageScan,
  ] as const;

  const error = new Error('Daemon disconnected');
  for (const map of pendingMaps) {
    for (const [id, pending] of map) {
      map.delete(id);
      pending.reject(error);
    }
  }
}

function handleMessage(ws: WebSocket, msg: ClientToServerMessage, state: AppState): void {
  // Only the registered daemon may drive server state. REGISTER is the bootstrap
  // exception (it establishes which connection IS the daemon); every other
  // message from a connection that is not the current daemon is ignored, so a
  // stray or hostile /ws peer can't inject responses or fabricate events.
  if (msg.type !== 'REGISTER' && ws !== state.daemon) {
    return;
  }

  switch (msg.type) {
    case 'REGISTER':
      handleRegister(ws, msg, state);
      break;
    case 'VALIDATE_PATHS_RESPONSE':
      handleValidatePathsResponse(msg, state);
      break;
    case 'SEARCH_FILES_RESPONSE':
      handleSearchFilesResponse(msg, state);
      break;
    case 'FILE_CHANGE':
      handleFileChange(msg);
      break;
    case 'GIT_STATUS_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingGitStatus, (p) => ({
        files: p.files,
        branch: p.branch,
        head: p.head,
      }));
      break;
    case 'GIT_LOG_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingGitLog, (p) => ({
        commits: p.commits,
      }));
      break;
    case 'GIT_SHOW_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingGitShow, (p) => ({
        files: p.files,
      }));
      break;
    case 'GIT_DIFF_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingGitPatch, (p) => ({
        patch: p.patch,
        truncated: p.truncated,
      }));
      break;
    case 'GIT_BRANCH_FILES_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingGitBranchFiles, (p) => ({
        files: p.files,
        mergeBase: p.mergeBase,
        head: p.head,
      }));
      break;
    case 'GIT_FETCH_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingGitFetch, (p) => ({
        remote: p.remote,
      }));
      break;
    case 'GIT_DELETE_REFS_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingGitDeleteRefs, () => undefined);
      break;
    case 'GIT_RESET_HARD_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingGitResetHard, () => undefined);
      break;
    case 'GIT_REMOTE_URL_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingGitRemoteUrl, (p) => ({ url: p.url }));
      break;
    case 'GIT_BRANCH_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingGitBranch, (p) => ({
        branch: p.branch,
        repoRoot: p.repoRoot,
      }));
      break;
    case 'GIT_DEFAULT_BASE_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingGitDefaultBase, (p) => ({
        base: p.base,
      }));
      break;
    case 'GIT_WORKTREE_LIST_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingGitWorktreeList, (p) => ({
        worktrees: p.worktrees,
        resolvedPath: p.resolvedPath,
      }));
      break;
    case 'WORKTREE_BRANCH_CHANGED_EVENT':
      handleWorktreeBranchChanged(msg.payload, state);
      break;
    case 'CONTAINER_UP_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingContainerUp, (p) => ({
        containerId: p.containerId,
      }));
      break;
    case 'CONTAINER_DOWN_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingContainerDown, (p) => ({
        success: p.success,
      }));
      break;
    case 'CONTAINER_STATUS_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingContainerStatus, (p) => ({
        running: p.running,
        containerId: p.containerId,
      }));
      break;
    case 'CONTAINER_PROGRESS_EVENT': {
      const listener = state.containerProgressListeners.get(msg.payload.requestId);
      if (listener) listener(msg.payload.line);
      break;
    }
    case 'DEVCONTAINER_CONFIG_GENERATE_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingDevcontainerGenerate, () => undefined);
      break;
    case 'EXECUTION_START_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingExecutionStart, (p) => ({
        sessionId: p.sessionId,
      }));
      break;
    case 'EXECUTION_STOP_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingExecutionStop, (p) => ({
        success: p.success,
      }));
      break;
    case 'DIR_LIST_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingDirList, (p) => ({
        dirs: p.dirs,
        files: p.files,
      }));
      break;
    case 'FILE_READ_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingFileRead, (p) => ({
        content: p.content,
      }));
      break;
    case 'FILE_READ_IMAGE_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingFileReadImage, (p) => ({
        base64: p.base64,
      }));
      break;
    case 'FILE_READ_RANGE_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingFileReadRange, (p) => ({
        size: p.size,
        mtimeMs: p.mtimeMs,
        base64: p.base64,
      }));
      break;
    case 'MOD_SERVER_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingModServer, (p) => p.state);
      break;
    case 'MOD_SERVER_STATE':
      setModServerState(msg.payload.state);
      break;
    case 'GLOB_FILES_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingGlobFiles, (p) => ({
        files: p.files,
      }));
      break;
    case 'FILE_WRITE_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingFileWrite, (p) => ({
        success: p.success,
      }));
      break;
    case 'REMOTE_FILE_PULL_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingRemoteFilePull, (p) => ({
        content: p.content,
        filePath: p.filePath,
      }));
      break;
    case 'REMOTE_FILE_PUSH_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingRemoteFilePush, (p) => ({
        success: p.success,
      }));
      break;
    case 'WORKTREE_MERGE_RESULT':
      resolvePendingResponse(msg.payload, state.pendingWorktreeMerge, (p) => ({
        success: p.success,
        branch: p.branch,
      }));
      break;
    case 'WORKTREE_ADD_RESULT':
      handleWorktreeAddResult(msg.payload, state);
      break;
    case 'WORKTREE_REMOVE_RESULT':
      handleWorktreeRemoveResult(msg.payload, state);
      break;
    case 'CREATE_DIR_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingCreateDirs, (p) => ({
        results: p.results,
      }));
      break;
    case 'FS_DELETE_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingFsDelete, (p) => ({
        success: p.success,
      }));
      break;
    case 'FS_RENAME_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingFsRename, (p) => ({
        success: p.success,
      }));
      break;
    case 'EXECUTION_STATUS_EVENT':
      handleExecutionStatusEvent(msg.payload);
      break;
    case 'EXECUTION_COMPLETE_EVENT':
      handleExecutionCompleteEvent(msg.payload, state);
      break;
    case 'CREATE_MEMORIES_EVENT':
      handleCreateMemoriesEvent(msg);
      break;
    case 'USAGE_SCAN_RESPONSE':
      resolvePendingResponse(msg.payload, state.pendingUsageScan, (p) => ({
        sessions: p.sessions,
        files: p.files,
        newlySealedDates: p.newlySealedDates,
        reducerVersion: p.reducerVersion,
      }));
      break;
  }
}

/**
 * Tell the daemon which directories it is allowed to touch.
 *
 * This is deliberately separate from WATCH_PATHS_SYNC: that carries whichever
 * paths the UI currently has open, which is a shifting subset and would make
 * the daemon's containment guard reject legitimate work the moment a surface
 * closed. Containment needs the workspace's full repo and docs roots, which
 * only ever change when a workspace does.
 */
function sendWorkspaceRootsSync(ws: WebSocket): void {
  try {
    const rows = getDb().select().from(workspaces).all();
    ws.send(
      JSON.stringify({
        type: 'WORKSPACE_ROOTS_SYNC',
        payload: {
          workspaces: rows.map((w) => ({
            slug: w.slug,
            repos: (w.repos as string[]) ?? [],
            docsDir: w.docsDir,
          })),
        },
      }),
    );
  } catch (err) {
    console.error('[ws-main-server] Failed to send WORKSPACE_ROOTS_SYNC:', err);
  }
}

/**
 * Re-send the containment roots after workspaces change. A no-op when no daemon
 * is connected — REGISTER sends a fresh copy anyway.
 */
export function syncWorkspaceRootsToDaemon(state: AppState): void {
  const daemon = state.daemon;
  if (daemon && daemon.readyState === daemon.OPEN) sendWorkspaceRootsSync(daemon);
}

function handleRegister(ws: WebSocket, msg: RegisterMessage, state: AppState): void {
  const oldDaemon = state.daemon !== ws ? state.daemon : null;
  console.log(`[ws-main-server] REGISTER: hadOldDaemon=${oldDaemon !== null}`);

  // Replace first, then terminate the old one. terminate() (not close()) sends no
  // close frame, so the client's closure guard (this.ws !== ws) handles it silently.
  state.daemon = ws;
  state.daemonHomeDir = msg.payload.homeDir ?? null;
  if (oldDaemon) {
    oldDaemon.terminate();
  }

  sendWorkspaceRootsSync(ws);
  sendWatchPathsSync(state, { force: true });
  refreshModServerStates(state);
}

/** The daemon keeps mod servers while the web process restarts. Only a trusted mod can have one. */
function refreshModServerStates(state: AppState): void {
  clearModServerStates();
  try {
    for (const { modId } of getDb().select({ modId: modTrust.modId }).from(modTrust).all()) {
      dispatchModServerStatus(modId, state)
        .then(setModServerState)
        .catch((err) => console.error(`[mods] cannot read the state of ${modId}:`, err));
    }
  } catch (err) {
    console.error('[ws-main-server] Failed to read the trusted mods:', err);
  }
}

function handleValidatePathsResponse(
  msg: { payload: { requestId: string; results: Array<{ path: string; exists: boolean }> } },
  state: AppState,
): void {
  const pending = state.pendingValidations.get(msg.payload.requestId);
  if (!pending) return;

  state.pendingValidations.delete(msg.payload.requestId);
  pending.resolve(msg.payload.results);
}

function handleFileChange(msg: {
  payload: { workspaceSlug: string; path: string; eventType: 'add' | 'change' | 'unlink' };
}): void {
  const { workspaceSlug, path, eventType } = msg.payload;
  broadcastFileChange(workspaceSlug, path, eventType);
}

// A repo root's HEAD watch is shared across sessions, so one event can carry
// a branch update for several sessions tracking the same directory. Matched on
// the tracked directory, not the spawn one, so a session whose agent moved into
// a worktree receives that worktree's branch rather than its origin's.
function handleWorktreeBranchChanged(
  payload: { workingDir: string; branch: string },
  state: AppState,
): void {
  const { workingDir, branch } = payload;
  for (const [sessionId, meta] of state.terminalSessionMeta) {
    if (resolveTrackedDir(meta) !== workingDir || meta.worktreeBranch === branch) continue;
    meta.worktreeBranch = branch;
    persistTerminalSession(sessionId, meta);
    broadcastTerminalBranchChange(sessionId, branch, workingDir);
  }
}

function handleSearchFilesResponse(
  msg: { payload: { requestId: string; results: Array<{ label: string; path: string }> } },
  state: AppState,
): void {
  const pending = state.pendingFileSearches.get(msg.payload.requestId);
  if (!pending) return;

  state.pendingFileSearches.delete(msg.payload.requestId);
  pending.resolve(msg.payload.results);
}

// ── Execution event handlers ────────────────────────────────────────────────

const VALID_SUB_STATUSES = new Set<string>([
  'planning',
  'implementing',
  'blocked',
  'failed',
  'plan_review',
]);

function handleExecutionStatusEvent(payload: {
  sessionId: string;
  status: string;
  taskId?: number;
  worktreePath?: string;
}): void {
  console.log(
    `[ws-main-server] Execution status: session=${payload.sessionId} status=${payload.status}`,
  );

  const db = getDb();
  const session = db
    .select()
    .from(agentSessions)
    .where(eq(agentSessions.sessionId, payload.sessionId))
    .get();

  if (!session) {
    console.warn(
      `[ws-main-server] EXECUTION_STATUS_EVENT for unknown session: ${payload.sessionId}`,
    );
    return;
  }

  const now = new Date().toISOString();
  const updateFields: { updatedAt: string; worktreePath?: string } = { updatedAt: now };
  if (payload.worktreePath) updateFields.worktreePath = payload.worktreePath;
  db.update(agentSessions)
    .set(updateFields)
    .where(eq(agentSessions.sessionId, payload.sessionId))
    .run();

  const taskId = payload.taskId ?? session.taskId;
  if (taskId && VALID_SUB_STATUSES.has(payload.status)) {
    const subStatus = payload.status as typeof tasks.$inferInsert.subStatus;
    db.update(tasks).set({ subStatus, updatedAt: now }).where(eq(tasks.id, taskId)).run();
    broadcastTaskChange('updated', taskId);
  } else if (taskId && !VALID_SUB_STATUSES.has(payload.status)) {
    console.log(
      `[ws-main-server] Ignoring out-of-enum subStatus '${payload.status}' for task=${taskId}`,
    );
  }
}

const TERMINAL_SESSION_STATUSES = new Set(['completed', 'stopped', 'paused', 'submitted']);

function handleExecutionCompleteEvent(
  payload: {
    sessionId: string;
    exitCode: number;
    success: boolean;
    completionSummary?: string;
  },
  state: AppState,
): void {
  console.log(
    `[ws-main-server] Execution complete: session=${payload.sessionId} exitCode=${payload.exitCode} success=${payload.success}`,
  );

  const db = getDb();
  const session = db
    .select()
    .from(agentSessions)
    .where(eq(agentSessions.sessionId, payload.sessionId))
    .get();

  if (!session) {
    console.warn(
      `[ws-main-server] EXECUTION_COMPLETE_EVENT for unknown session: ${payload.sessionId}`,
    );
    return;
  }

  // Idempotency guard: ignore duplicate complete events for sessions already in a terminal state
  if (TERMINAL_SESSION_STATUSES.has(session.status)) {
    console.log(
      `[ws-main-server] Ignoring duplicate EXECUTION_COMPLETE_EVENT for already-terminal session=${payload.sessionId} status=${session.status}`,
    );
    return;
  }

  const now = new Date().toISOString();
  const isPlanningMode = session.executionMode === 'planning';

  // Check if the task is blocked (agent called askQuestion or awaiting feedback)
  let taskBlocked = false;
  if (session.taskId) {
    const currentTask = db.select().from(tasks).where(eq(tasks.id, session.taskId)).get();
    if (currentTask?.subStatus === 'blocked') {
      taskBlocked = true;
    }
  }

  // Resolve workspace context for post-completion actions
  const workspaceContext = resolveWorkspaceContext(db, session.taskId);

  db.transaction((tx) => {
    if (taskBlocked) {
      // Agent exited while task is blocked — pause session, preserve blocked state
      tx.update(agentSessions)
        .set({
          status: 'paused',
          completionSummary: payload.completionSummary ?? null,
          updatedAt: now,
        })
        .where(eq(agentSessions.sessionId, payload.sessionId))
        .run();
    } else if (isPlanningMode && payload.success && session.taskId) {
      // Planning completed successfully — move to plan review, keep in_progress
      tx.update(agentSessions)
        .set({
          status: 'completed',
          completionSummary: payload.completionSummary ?? null,
          updatedAt: now,
        })
        .where(eq(agentSessions.sessionId, payload.sessionId))
        .run();

      tx.update(tasks)
        .set({
          subStatus: 'plan_review' as typeof tasks.$inferInsert.subStatus,
          updatedAt: now,
        })
        .where(eq(tasks.id, session.taskId))
        .run();
    } else {
      // Remote sessions stay as 'submitted' — just update the summary
      const isRemote = session.status === 'submitted';
      const sessionStatus = isRemote ? 'submitted' : payload.success ? 'completed' : 'stopped';

      tx.update(agentSessions)
        .set({
          status: sessionStatus,
          completionSummary: payload.completionSummary ?? null,
          updatedAt: now,
        })
        .where(eq(agentSessions.sessionId, payload.sessionId))
        .run();

      // Remote sessions: don't update task status — work is still running in the cloud
      if (session.taskId && !isRemote) {
        if (payload.success) {
          tx.update(tasks)
            .set({ status: 'done', subStatus: null, updatedAt: now })
            .where(eq(tasks.id, session.taskId))
            .run();
        } else {
          tx.update(tasks)
            .set({
              subStatus: 'failed' as typeof tasks.$inferInsert.subStatus,
              updatedAt: now,
            })
            .where(eq(tasks.id, session.taskId))
            .run();
        }
      }
    }
  });

  // Post-transaction: dispatch async daemon messages
  if (!taskBlocked && payload.success && workspaceContext) {
    if (isPlanningMode && session.taskId) {
      // For Coder workspaces, pull the plan file from remote to local
      const coderCfg = workspaceContext.workspace.coderConfig as {
        workspace: string;
        repoBasePath: string;
      } | null;
      if (workspaceContext.workspace.executionBackend === 'coder' && coderCfg?.workspace) {
        const taskSlug = taskPlanSlug(workspaceContext.workspace.slug, session.taskId);
        // The planning agent names the file, so the remote name is discovered,
        // not computed: match the bare slug and any described variant.
        const planGlob = `${planFilePathFromStem(taskSlug)} ${planFilePathFromStem(`${taskSlug}-*`)}`;
        const taskIdForPull = session.taskId;
        const projectDirName = workspaceContext.projectDir;
        dispatchRemoteFilePull(state, coderCfg.workspace, planGlob, true)
          .then(({ content, filePath }) => {
            const specsDir = path.join(getWorkspaceDir(workspaceContext.workspace), 'projects');
            writePlanFile(specsDir, projectDirName, filePath, content);
          })
          .catch((err) => {
            console.error(
              `[ws-main-server] Failed to pull plan file for session=${payload.sessionId}: ${err.message}`,
            );
            const failNow = new Date().toISOString();
            const db = getDb();
            const reverted = db
              .update(tasks)
              .set({
                subStatus: 'failed' as typeof tasks.$inferInsert.subStatus,
                updatedAt: failNow,
              })
              .where(eq(tasks.id, taskIdForPull))
              .returning()
              .get();
            if (reverted)
              broadcastTaskChange('updated', taskIdForPull, reverted.projectId ?? undefined);
          });
      }
    } else if (
      session.executionMode === 'task' &&
      workspaceContext.workspace.autoAgentCompletion === 'merge'
    ) {
      // Implementation succeeded with auto-merge — dispatch worktree merge
      const repos = (workspaceContext.workspace.repos as string[]) ?? [];
      if (session.worktreePath && repos[0]) {
        // In Coder mode the worktree lives on the remote, so the local
        // repos[0] path doesn't exist there. Derive the remote repo path
        // the same way the runner does: basename(localRepo) joined with
        // coderRepoBasePath.
        const coderCfg =
          workspaceContext.workspace.executionBackend === 'coder'
            ? (workspaceContext.workspace.coderConfig as {
                workspace: string;
                repoBasePath: string;
              } | null)
            : null;
        const repoDir = coderCfg
          ? posix.join(coderCfg.repoBasePath, path.basename(repos[0]))
          : repos[0];
        const taskIdForMerge = session.taskId;
        dispatchWorktreeMerge(state, session.worktreePath, repoDir, coderCfg?.workspace).catch(
          (err) => {
            console.error(
              `[ws-main-server] Failed to merge worktree for session=${payload.sessionId}: ${err.message}`,
            );
            if (taskIdForMerge) {
              const failNow = new Date().toISOString();
              const db = getDb();
              const reverted = db
                .update(tasks)
                .set({
                  status: 'in_progress' as typeof tasks.$inferInsert.status,
                  subStatus: 'failed' as typeof tasks.$inferInsert.subStatus,
                  updatedAt: failNow,
                })
                .where(eq(tasks.id, taskIdForMerge))
                .returning()
                .get();
              if (reverted)
                broadcastTaskChange('updated', taskIdForMerge, reverted.projectId ?? undefined);
            }
          },
        );
      }
    }
  }

  if (session.taskId) {
    const taskRow = db.select().from(tasks).where(eq(tasks.id, session.taskId)).get();
    broadcastTaskChange('updated', session.taskId, taskRow?.projectId ?? undefined);
  }
}

// Compile-time guard: schema enum must stay assignable to the shared protocol
// type, so a schema-only edit can't silently make the clamp cast unsound.
const _schemaTypesMatch: readonly FleetingMemoryType[] = fleetingMemories.type.enumValues;
void _schemaTypesMatch;

const VALID_MEMORY_TYPES: ReadonlySet<string> = new Set(fleetingMemories.type.enumValues);

function clampMemoryType(type: string | undefined): FleetingMemoryType {
  return VALID_MEMORY_TYPES.has(type ?? '') ? (type as FleetingMemoryType) : 'capture';
}

const MAX_MEMORIES_PER_EVENT = 50;
const MAX_MEMORY_CONTENT_LENGTH = 10_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function handleCreateMemoriesEvent(msg: unknown): void {
  const payload = isRecord(msg) ? msg.payload : undefined;
  if (!isRecord(payload)) {
    console.warn('[ws-main-server] CREATE_MEMORIES_EVENT: malformed message, missing payload');
    return;
  }

  const sessionId = payload.sessionId;
  const memories = payload.memories;

  if (typeof sessionId !== 'string' || !sessionId) {
    console.warn('[ws-main-server] CREATE_MEMORIES_EVENT: missing or invalid sessionId');
    return;
  }

  if (!Array.isArray(memories)) {
    console.warn(
      `[ws-main-server] CREATE_MEMORIES_EVENT: memories must be an array for session=${sessionId}`,
    );
    return;
  }

  const allValid = memories.filter((m): m is { content: string; type?: string } => {
    const content = isRecord(m) ? m.content : undefined;
    if (typeof content !== 'string') {
      return false;
    }
    if (content.length === 0) {
      console.warn(
        `[ws-main-server] CREATE_MEMORIES_EVENT: session=${sessionId} memory content is empty, dropping`,
      );
      return false;
    }
    if (content.length > MAX_MEMORY_CONTENT_LENGTH) {
      console.warn(
        `[ws-main-server] CREATE_MEMORIES_EVENT: session=${sessionId} memory content exceeds ${MAX_MEMORY_CONTENT_LENGTH} chars, dropping`,
      );
      return false;
    }
    return true;
  });

  const validated = allValid.slice(0, MAX_MEMORIES_PER_EVENT);
  if (validated.length < allValid.length) {
    console.warn(
      `[ws-main-server] CREATE_MEMORIES_EVENT: session=${sessionId} sent ${allValid.length} valid memories, capping to ${MAX_MEMORIES_PER_EVENT}`,
    );
  }

  console.log(
    `[ws-main-server] CREATE_MEMORIES_EVENT: session=${sessionId} count=${validated.length}`,
  );

  const db = getDb();
  const session = db
    .select()
    .from(agentSessions)
    .where(eq(agentSessions.sessionId, sessionId))
    .get();

  if (!session) {
    console.warn(`[ws-main-server] CREATE_MEMORIES_EVENT for unknown session: ${sessionId}`);
    return;
  }

  const workspaceId = resolveWorkspaceIdFromSession(db, session.taskId, session.taskGroupId);
  if (!workspaceId) {
    console.warn(
      `[ws-main-server] CREATE_MEMORIES_EVENT: cannot resolve workspaceId for session=${sessionId}`,
    );
    return;
  }

  if (validated.length === 0) return;

  const now = new Date().toISOString();
  const rows = validated.map((m) => ({
    workspaceId,
    content: m.content,
    type: clampMemoryType(m.type),
    source: 'agent' as const,
    tags: [] as string[],
    createdAt: now,
  }));

  try {
    db.insert(fleetingMemories).values(rows).run();
    console.log(
      `[ws-main-server] Inserted ${rows.length} fleeting memories for workspaceId=${workspaceId}`,
    );
  } catch (err) {
    console.error('[ws-main-server] CREATE_MEMORIES_EVENT insert failed:', err);
  }
}

/** Resolve workspaceId from a session's task or task group (for memory insertion) */
function resolveWorkspaceIdFromSession(
  db: ReturnType<typeof getDb>,
  taskId: number | null | undefined,
  taskGroupId?: number | null,
): number | null {
  if (taskId) {
    const task = db.select().from(tasks).where(eq(tasks.id, taskId)).get();
    if (task?.projectId) {
      const project = db.select().from(projects).where(eq(projects.id, task.projectId)).get();
      if (project) return project.workspaceId;
    }
  }

  if (taskGroupId) {
    const taskGroup = db.select().from(taskGroups).where(eq(taskGroups.id, taskGroupId)).get();
    if (taskGroup?.projectId) {
      const project = db.select().from(projects).where(eq(projects.id, taskGroup.projectId)).get();
      if (project) return project.workspaceId;
    }
  }

  return null;
}

/** Resolve workspace and project context from a task ID (for post-completion actions) */
function resolveWorkspaceContext(
  db: ReturnType<typeof getDb>,
  taskId: number | null,
): { workspace: typeof workspaces.$inferSelect; projectDir: string } | null {
  if (!taskId) return null;

  const task = db.select().from(tasks).where(eq(tasks.id, taskId)).get();
  if (!task?.projectId) return null;

  const project = db.select().from(projects).where(eq(projects.id, task.projectId)).get();
  if (!project) return null;

  const workspace = db
    .select()
    .from(workspaces)
    .where(eq(workspaces.id, project.workspaceId))
    .get();
  if (!workspace) return null;

  return { workspace, projectDir: project.projectDir ?? project.slug };
}

export function dispatchFileSearch(
  dirs: string[],
  query: string,
  limit: number,
  state: AppState,
  timeoutMs: number = FILE_SEARCH_TIMEOUT_MS,
): Promise<Array<{ label: string; path: string }>> {
  return new Promise((resolve, reject) => {
    if (!state.daemon || state.daemon.readyState !== state.daemon.OPEN) {
      reject(new Error('No daemon connected'));
      return;
    }

    const requestId = randomUUID();

    const timeout = setTimeout(() => {
      state.pendingFileSearches.delete(requestId);
      reject(new Error(`File search timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    state.pendingFileSearches.set(requestId, {
      resolve: (results) => {
        clearTimeout(timeout);
        resolve(results);
      },
      reject: (reason) => {
        clearTimeout(timeout);
        reject(reason);
      },
    });

    const message: SearchFilesRequestMessage = {
      type: 'SEARCH_FILES_REQUEST',
      payload: { requestId, dirs, query, limit },
    };

    state.daemon.send(JSON.stringify(message));
  });
}

export function dispatchValidation(
  paths: string[],
  state: AppState,
  timeoutMs: number = VALIDATION_TIMEOUT_MS,
): Promise<Array<{ path: string; exists: boolean }>> {
  return new Promise((resolve, reject) => {
    if (!state.daemon || state.daemon.readyState !== state.daemon.OPEN) {
      reject(new Error('No daemon connected'));
      return;
    }

    const requestId = randomUUID();

    const timeout = setTimeout(() => {
      state.pendingValidations.delete(requestId);
      reject(new Error(`Validation timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    state.pendingValidations.set(requestId, {
      resolve: (results) => {
        clearTimeout(timeout);
        resolve(results);
      },
      reject: (reason) => {
        clearTimeout(timeout);
        reject(reason);
      },
    });

    const message: ValidatePathsRequestMessage = {
      type: 'VALIDATE_PATHS_REQUEST',
      payload: { requestId, paths },
    };

    state.daemon.send(JSON.stringify(message));
  });
}

// ── Pending response handler ────────────────────────────────────────────────

function resolvePendingResponse<T>(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  payload: any,
  pendingMap: Map<string, { resolve: (result: T) => void; reject: (reason: Error) => void }>,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  extract: (payload: any) => T,
): void {
  const pending = pendingMap.get(payload.requestId);
  if (!pending) return;
  pendingMap.delete(payload.requestId);
  if (payload.error) {
    pending.reject(new Error(payload.error));
  } else {
    pending.resolve(extract(payload));
  }
}

function handleWorktreeAddResult(
  payload:
    | { requestId: string; success: true; worktreePath: string; branch: string }
    | { requestId: string; error: string; code: WorktreeAddErrorCode },
  state: AppState,
): void {
  const pending = state.pendingWorktreeAdd.get(payload.requestId);
  if (!pending) return;
  state.pendingWorktreeAdd.delete(payload.requestId);
  if ('error' in payload) {
    const err = new Error(payload.error) as Error & { code: WorktreeAddErrorCode };
    err.code = payload.code;
    pending.reject(err);
  } else {
    pending.resolve({ worktreePath: payload.worktreePath, branch: payload.branch });
  }
}

function handleWorktreeRemoveResult(
  payload:
    | { requestId: string; success: true }
    | { requestId: string; error: string; code: WorktreeRemoveErrorCode },
  state: AppState,
): void {
  const pending = state.pendingWorktreeRemove.get(payload.requestId);
  if (!pending) return;
  state.pendingWorktreeRemove.delete(payload.requestId);
  if ('error' in payload) {
    const err = new Error(payload.error) as Error & { code: WorktreeRemoveErrorCode };
    err.code = payload.code;
    pending.reject(err);
  } else {
    pending.resolve();
  }
}

// ── Daemon dispatch functions ───────────────────────────────────────────────

function dispatchDaemonOp<T, P extends object = Record<string, unknown>>(
  state: AppState,
  pendingMap: Map<string, { resolve: (result: T) => void; reject: (reason: Error) => void }>,
  messageType: string,
  payload: P,
  timeoutMs: number = GIT_TIMEOUT_MS,
  explicitRequestId?: string,
): Promise<T> {
  return new Promise((resolve, reject) => {
    if (!state.daemon || state.daemon.readyState !== state.daemon.OPEN) {
      reject(new Error('No daemon connected'));
      return;
    }

    const requestId = explicitRequestId ?? randomUUID();

    if (pendingMap.has(requestId)) {
      reject(new Error(`Duplicate requestId: ${requestId}`));
      return;
    }

    const timeout = setTimeout(() => {
      pendingMap.delete(requestId);
      reject(new Error(`Daemon operation timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    pendingMap.set(requestId, {
      resolve: (result) => {
        clearTimeout(timeout);
        resolve(result);
      },
      reject: (reason) => {
        clearTimeout(timeout);
        reject(reason);
      },
    });

    state.daemon.send(JSON.stringify({ type: messageType, payload: { requestId, ...payload } }));
  });
}

export function dispatchGitStatus(
  repoDir: string,
  state: AppState,
  coderWorkspace?: string,
): Promise<GitStatusResult> {
  return dispatchDaemonOp(state, state.pendingGitStatus, 'GIT_STATUS_REQUEST', {
    repoDir,
    coderWorkspace,
  });
}

export function dispatchGitLog(
  repoDir: string,
  state: AppState,
  maxCount?: number,
  coderWorkspace?: string,
): Promise<GitLogResult> {
  return dispatchDaemonOp(state, state.pendingGitLog, 'GIT_LOG_REQUEST', {
    repoDir,
    maxCount,
    coderWorkspace,
  });
}

export function dispatchGitShow(
  repoDir: string,
  commitHash: string,
  state: AppState,
  coderWorkspace?: string,
): Promise<GitShowResult> {
  return dispatchDaemonOp(state, state.pendingGitShow, 'GIT_SHOW_REQUEST', {
    repoDir,
    commitHash,
    coderWorkspace,
  });
}

export function dispatchGitPatch(
  repoDir: string,
  filePath: string,
  spec: GitPatchSpec,
  state: AppState,
  oldPath?: string,
  coderWorkspace?: string,
): Promise<GitPatchResult> {
  return dispatchDaemonOp(state, state.pendingGitPatch, 'GIT_DIFF_REQUEST', {
    repoDir,
    filePath,
    spec,
    oldPath,
    coderWorkspace,
  });
}

export function dispatchGitBranchFiles(
  repoDir: string,
  base: string,
  state: AppState,
  coderWorkspace?: string,
  compareTo?: BranchDiffTarget,
): Promise<GitBranchFilesResult> {
  return dispatchDaemonOp(state, state.pendingGitBranchFiles, 'GIT_BRANCH_FILES_REQUEST', {
    repoDir,
    base,
    compareTo,
    coderWorkspace,
  });
}

// Fetching reaches the network, so it gets the longer worktree-class timeout
// rather than the 15s budget used for local git reads.
export function dispatchGitFetch(
  repoDir: string,
  base: string,
  state: AppState,
  coderWorkspace?: string,
  refspec?: string,
): Promise<GitFetchResult> {
  return dispatchDaemonOp(
    state,
    state.pendingGitFetch,
    'GIT_FETCH_REQUEST',
    { repoDir, base, refspec, coderWorkspace },
    WORKTREE_MERGE_TIMEOUT_MS,
  );
}

export function dispatchGitResetHard(
  repoDir: string,
  ref: string,
  state: AppState,
  coderWorkspace?: string,
): Promise<void> {
  return dispatchDaemonOp(state, state.pendingGitResetHard, 'GIT_RESET_HARD_REQUEST', {
    repoDir,
    ref,
    coderWorkspace,
  });
}

export function dispatchGitDeleteRefs(
  repoDir: string,
  refs: string[],
  state: AppState,
  coderWorkspace?: string,
): Promise<void> {
  return dispatchDaemonOp(state, state.pendingGitDeleteRefs, 'GIT_DELETE_REFS_REQUEST', {
    repoDir,
    refs,
    coderWorkspace,
  });
}

export function dispatchGitRemoteUrl(
  repoDir: string,
  state: AppState,
  coderWorkspace?: string,
): Promise<GitRemoteUrlResult> {
  return dispatchDaemonOp(state, state.pendingGitRemoteUrl, 'GIT_REMOTE_URL_REQUEST', {
    repoDir,
    coderWorkspace,
  });
}

export function dispatchGitBranch(
  repoDir: string,
  state: AppState,
  coderWorkspace?: string,
): Promise<GitBranchResult> {
  return dispatchDaemonOp(state, state.pendingGitBranch, 'GIT_BRANCH_REQUEST', {
    repoDir,
    coderWorkspace,
  });
}

export function dispatchGitDefaultBase(
  repoDir: string,
  state: AppState,
  coderWorkspace?: string,
): Promise<GitDefaultBaseResult> {
  return dispatchDaemonOp(state, state.pendingGitDefaultBase, 'GIT_DEFAULT_BASE_REQUEST', {
    repoDir,
    coderWorkspace,
  });
}

export function dispatchGitWorktreeList(
  repoDir: string,
  state: AppState,
  coderWorkspace?: string,
  resolvePath?: string,
): Promise<GitWorktreeListResult> {
  return dispatchDaemonOp(state, state.pendingGitWorktreeList, 'GIT_WORKTREE_LIST_REQUEST', {
    repoDir,
    resolvePath,
    coderWorkspace,
  });
}

// ── File dispatch functions ──────────────────────────────────────────────────

export function dispatchDirList(dirPath: string, state: AppState): Promise<DirListResult> {
  return dispatchDaemonOp(state, state.pendingDirList, 'DIR_LIST_REQUEST', { dirPath });
}

export function dispatchModDirList(
  containerDir: string,
  dirPath: string,
  state: AppState,
): Promise<DirListResult> {
  return dispatchDaemonOp(state, state.pendingDirList, 'DIR_LIST_REQUEST', {
    dirPath,
    containerDir,
  });
}

export function dispatchCreateDir(
  paths: string[],
  state: AppState,
  timeoutMs: number = VALIDATION_TIMEOUT_MS,
): Promise<CreateDirResult> {
  return dispatchDaemonOp(
    state,
    state.pendingCreateDirs,
    'CREATE_DIR_REQUEST',
    { paths },
    timeoutMs,
  );
}

export function dispatchFileRead(
  repoDir: string,
  filePath: string,
  state: AppState,
  ref?: string,
  coderWorkspace?: string,
  tailBytes?: number,
): Promise<FileReadResult> {
  return dispatchDaemonOp(state, state.pendingFileRead, 'FILE_READ_REQUEST', {
    repoDir,
    filePath,
    ref,
    coderWorkspace,
    tailBytes,
  });
}

export function dispatchModFileRead(
  containerDir: string,
  filePath: string,
  state: AppState,
): Promise<FileReadResult> {
  return dispatchDaemonOp(state, state.pendingFileRead, 'FILE_READ_REQUEST', {
    repoDir: containerDir,
    filePath,
    containerDir,
  });
}

export function dispatchFileReadImage(
  repoDir: string,
  filePath: string,
  state: AppState,
  ref?: string,
  coderWorkspace?: string,
): Promise<FileReadImageResult> {
  // Coder reads stream image bytes over an SSH tunnel; give them the same
  // longer budget as other remote file ops rather than the default git timeout.
  const timeoutMs = coderWorkspace ? REMOTE_FILE_TIMEOUT_MS : GIT_TIMEOUT_MS;
  return dispatchDaemonOp(
    state,
    state.pendingFileReadImage,
    'FILE_READ_IMAGE_REQUEST',
    { repoDir, filePath, ref, coderWorkspace },
    timeoutMs,
  );
}

export function dispatchFileReadRange(
  repoDir: string,
  filePath: string,
  offset: number,
  length: number,
  state: AppState,
): Promise<FileReadRangeResult> {
  return dispatchDaemonOp(state, state.pendingFileReadRange, 'FILE_READ_RANGE_REQUEST', {
    repoDir,
    filePath,
    offset,
    length,
  });
}

export function dispatchModServerStart(
  request: Omit<ModServerStartRequestMessage['payload'], 'requestId'>,
  state: AppState,
): Promise<ModServerState> {
  return dispatchDaemonOp(state, state.pendingModServer, 'MOD_SERVER_START_REQUEST', request);
}

export function dispatchModServerStop(modId: string, state: AppState): Promise<ModServerState> {
  return dispatchDaemonOp(state, state.pendingModServer, 'MOD_SERVER_STOP_REQUEST', { modId });
}

export function dispatchModServerStatus(modId: string, state: AppState): Promise<ModServerState> {
  return dispatchDaemonOp(state, state.pendingModServer, 'MOD_SERVER_STATUS_REQUEST', { modId });
}

export function dispatchGlobFiles(
  repoDir: string,
  patterns: string[],
  state: AppState,
): Promise<GlobFilesResult> {
  return dispatchDaemonOp(state, state.pendingGlobFiles, 'GLOB_FILES_REQUEST', {
    repoDir,
    patterns,
  });
}

export function dispatchFileWrite(
  repoDir: string,
  filePath: string,
  content: string,
  state: AppState,
  coderWorkspace?: string,
  encoding?: 'utf8' | 'base64',
  modGuard?: ModWriteGuard,
): Promise<FileWriteResult> {
  return dispatchDaemonOp(state, state.pendingFileWrite, 'FILE_WRITE_REQUEST', {
    repoDir,
    filePath,
    content,
    encoding,
    coderWorkspace,
    modGuard,
  });
}

export function dispatchFsDelete(
  rootDir: string,
  relPath: string,
  state: AppState,
): Promise<FsDeleteResult> {
  return dispatchDaemonOp(state, state.pendingFsDelete, 'FS_DELETE_REQUEST', {
    rootDir,
    relPath,
  });
}

export function dispatchFsRename(
  rootDir: string,
  oldRelPath: string,
  newRelPath: string,
  state: AppState,
): Promise<FsRenameResult> {
  return dispatchDaemonOp(state, state.pendingFsRename, 'FS_RENAME_REQUEST', {
    rootDir,
    oldRelPath,
    newRelPath,
  });
}

// ── Container dispatch functions ─────────────────────────────────────────────

export function dispatchContainerUp(
  state: AppState,
  workspaceFolder: string,
  repos?: string[],
  config?: ContainerUpRequestMessage['payload']['config'],
  executionBackend?: 'devcontainer' | 'coder',
  coderWorkspace?: string,
  requestId?: string,
): Promise<ContainerUpResult> {
  return dispatchDaemonOp(
    state,
    state.pendingContainerUp,
    'CONTAINER_UP_REQUEST',
    { workspaceFolder, repos, config, executionBackend, coderWorkspace },
    CONTAINER_TIMEOUT_MS,
    requestId,
  );
}

// Pure local file writes (no Docker build) — 15s is ample for a WS roundtrip
// plus three small file writes.
const DEVCONTAINER_GENERATE_TIMEOUT_MS = 15_000;

export function dispatchDevcontainerGenerate(
  state: AppState,
  workspaceFolder: string,
  repos?: string[],
  config?: ContainerUpRequestMessage['payload']['config'],
): Promise<void> {
  return dispatchDaemonOp(
    state,
    state.pendingDevcontainerGenerate,
    'DEVCONTAINER_CONFIG_GENERATE_REQUEST',
    { workspaceFolder, repos, config },
    DEVCONTAINER_GENERATE_TIMEOUT_MS,
  );
}

// ── Execution dispatch functions ─────────────────────────────────────────────

const EXECUTION_TIMEOUT_MS = 300_000;

export function dispatchExecutionStart(
  state: AppState,
  sessionId: string,
  prompt: string,
  flags?: string[],
  config?: ExecutionStartConfig,
): Promise<ExecutionStartResult> {
  return dispatchDaemonOp(
    state,
    state.pendingExecutionStart,
    'EXECUTION_START_REQUEST',
    { sessionId, prompt, flags, config },
    EXECUTION_TIMEOUT_MS,
  );
}

export function dispatchExecutionStop(
  state: AppState,
  sessionId: string,
): Promise<ExecutionStopResult> {
  return dispatchDaemonOp(state, state.pendingExecutionStop, 'EXECUTION_STOP_REQUEST', {
    sessionId,
  });
}

// ── Remote file & worktree dispatch functions ──────────────────────────────

const REMOTE_FILE_TIMEOUT_MS = 30_000;

function dispatchRemoteFilePull(
  state: AppState,
  coderWorkspace: string,
  filePath: string,
  resolveGlob = false,
): Promise<RemoteFilePullResult> {
  return dispatchDaemonOp(
    state,
    state.pendingRemoteFilePull,
    'REMOTE_FILE_PULL_REQUEST',
    { coderWorkspace, filePath, resolveGlob },
    REMOTE_FILE_TIMEOUT_MS,
  );
}

export function dispatchRemoteFilePush(
  state: AppState,
  coderWorkspace: string,
  filePath: string,
  content: string,
): Promise<RemoteFilePushResult> {
  return dispatchDaemonOp(
    state,
    state.pendingRemoteFilePush,
    'REMOTE_FILE_PUSH_REQUEST',
    { coderWorkspace, filePath, content },
    REMOTE_FILE_TIMEOUT_MS,
  );
}

function dispatchWorktreeMerge(
  state: AppState,
  worktreePath: string,
  repoDir: string,
  coderWorkspace?: string,
): Promise<WorktreeMergeResult> {
  return dispatchDaemonOp(
    state,
    state.pendingWorktreeMerge,
    'WORKTREE_MERGE_REQUEST',
    { worktreePath, repoDir, coderWorkspace },
    WORKTREE_MERGE_TIMEOUT_MS,
  );
}

export function dispatchWorktreeAdd(
  state: AppState,
  args: {
    repoDir: string;
    worktreePath: string;
    branch: string;
    createBranch: boolean;
    baseRef?: string;
    coderWorkspace?: string;
  },
): Promise<WorktreeAddResult> {
  return dispatchDaemonOp(
    state,
    state.pendingWorktreeAdd,
    'WORKTREE_ADD_REQUEST',
    args,
    WORKTREE_MERGE_TIMEOUT_MS,
  );
}

export function dispatchWorktreeRemove(
  state: AppState,
  args: {
    repoDir: string;
    worktreePath: string;
    force: boolean;
    coderWorkspace?: string;
  },
): Promise<void> {
  return dispatchDaemonOp<void>(
    state,
    state.pendingWorktreeRemove,
    'WORKTREE_REMOVE_REQUEST',
    args,
    WORKTREE_MERGE_TIMEOUT_MS,
  );
}

export function dispatchUsageScan(
  knownFiles: Record<string, UsageScanFileState>,
  sealedDates: string[],
  state: AppState,
  since?: string,
): Promise<UsageScanDispatchResult> {
  return dispatchDaemonOp(
    state,
    state.pendingUsageScan,
    'USAGE_SCAN_REQUEST',
    { knownFiles, sealedDates, since },
    USAGE_SCAN_TIMEOUT_MS,
  );
}
