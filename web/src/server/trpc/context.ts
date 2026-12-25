import type WebSocket from 'ws';
import type {
  DirListEntry,
  GitFileStatus,
  GitWorktreeEntry,
  ModServerState,
  TerminalActivityState,
  WorktreeAddErrorCode,
  WorktreeRemoveErrorCode,
  UsageSessionScanResult,
  UsageScanFileState,
} from '@engy/common';
import type { CommentScope } from '../services/comment';
import { createGithubState, type GithubState } from '../github/types';
import type { TurnEndReason } from '@/components/terminal/types';
import type { DISPATCH_STATUSES, StoredEvidence } from '../db/schema';

export type { TurnEndReason };

export interface CreateDirResult {
  results: Array<{ path: string; success: boolean; error?: string }>;
}

export interface TerminalRailGroup {
  id: string;
  name: string;
}

export interface TerminalSessionMeta {
  scopeType: string;
  scopeLabel: string;
  workingDir: string;
  command?: string;
  // Which agent CLI this terminal runs ('claude' | 'codex'; undefined = plain
  // shell or unknown). Drives the worker picker and dispatch paste behavior.
  agentType?: string;
  groupKey?: string;
  workspaceSlug?: string;
  containerMode?: string;
  // True when the daemon was told to run this session in a devcontainer or Coder workspace.
  // Undefined on sessions stored before this field existed.
  sandboxed?: boolean;
  taskId?: number;
  projectId?: number;
  projectSlug?: string;
  // Which worktree branch this terminal runs against (undefined = default
  // branch). Drives grouping-by-worktree in the rail and dropdowns; persisted so
  // grouping survives reloads. Independent of groupKey (combined mode keeps a
  // single project-level groupKey across all worktrees).
  worktreeBranch?: string;
  // Terminal session id of the agent that created this session via the
  // terminal_spawn MCP tool (undefined = user-opened). Counted against the
  // agent-spawn cap so agents cannot fork terminals without bound.
  spawnedBy?: string;
  // How many agent hops separate this terminal from a user-opened one.
  spawnDepth?: number;
  // Set over tRPC only (terminal.startOrchestrator from the dock, or
  // terminal.setOrchestrator); no MCP tool grants it.
  orchestrator?: boolean;
  // Epoch ms of the last browser keystroke relayed here. Persisted with the
  // session meta, but only compared against a 5 second window.
  lastHumanInputAt?: number;
  // Epoch ms of the last focus or keystroke in a browser. Picks the terminal for game feedback.
  lastUsedAt?: number;
  // The agent command ended and the PTY is a plain shell. `agentType` stays for the tab.
  agentExited?: boolean;
  // Set when a host Claude process is spawned, cleared by its first hook. Until then the
  // terminal can show a startup prompt (folder trust), which a pasted Enter would answer.
  agentStarting?: boolean;
  // Epoch ms of the user's last Enter while the agent was starting.
  startupAnsweredAt?: number;
  agentStartedAt?: number;
  // Epoch ms of the last server paste (dispatch, notice or comment). Holds
  // further pastes until the delayed Enter has gone out.
  lastPasteAt?: number;
  // prompt_id of the newest non-subagent UserPromptSubmit hook.
  currentPromptId?: string;
  // Agent-CLI session id this terminal resumed, so history rows track the
  // original conversation thread across restart/resume cycles.
  resumedFrom?: string;
  // Last OSC 0/2 title reported by the browser — doubles as the session's
  // resume summary in the history table.
  lastTitle?: string;
  // Claude's own terminal title, kept apart from lastTitle: the shell retitles
  // the terminal after Claude exits, which must not become the resume summary.
  agentTitle?: string;
  // Activity state computed daemon-side (per-project badges); updated by the
  // relay 'act' handler, available even when no browser has the terminal mounted.
  activityState?: TerminalActivityState;
  activityStateAt?: number;
  // Set when a daemon sync reports the PTY gone while no browser was attached.
  // The session keeps its place in the dock as a tab the user can restore; the
  // restore spawns a fresh PTY (resuming the agent conversation) on demand.
  dormant?: boolean;
  // What the user reads on the parked tab: the CLI recap, or the last reply.
  brief?: string;
  // Stored from each Stop hook, because a park reads the recap after the fact.
  transcriptPath?: string;
  lastReply?: string;
  lastStopAt?: number;
  hookDriven?: boolean;
  // Bounds the hookDriven override: past this window relay `{t:'act'}` is
  // trusted again, so a dropped Stop hook cannot pin the session forever.
  lastHookAt?: number;
  // Set by the session mod's turn events, which are exact, so relay `{t:'act'}`
  // inference no longer applies. Cleared when a new agent process starts.
  turnDriven?: boolean;
  turnRunning?: boolean;
  lastTurnEnd?: TurnEndReason;
  // Claude's own name for the conversation (`session_title` on its hooks).
  sessionTitle?: string;
  // Separate from scopeLabel so a rename stays distinguishable from the default
  // scope name, which the tooltip still shows.
  renamedLabel?: string;
  // A user-made group in the terminal rail. Kept here, not in the browser, so
  // the grouping is the same on every device.
  railGroup?: TerminalRailGroup;
  needsAttention?: boolean;
  attentionMessage?: string;
  lastFailure?: { type: string; message: string; at: number };
  activeSubagents?: number;
  // Where the agent reports it is working, when that differs from the spawn
  // directory (it entered a worktree, or cd'ed). Branch tracking follows this;
  // workingDir stays the spawn identity a respawn must reuse.
  agentCwd?: string;
  cols: number;
  rows: number;
}

export interface GitStatusResult {
  files: Array<{
    path: string;
    status: GitFileStatus;
    staged: boolean;
    oldPath?: string;
    contentId?: string;
    indexId?: string;
  }>;
  branch: string;
  head?: string;
}

export interface GitLogResult {
  commits: Array<{ hash: string; message: string; author: string; date: string }>;
}

export interface GitPatchResult {
  patch: string;
  /** Set when the patch exceeded the daemon's size cap; `patch` is then empty. */
  truncated?: boolean;
}

export interface GitShowResult {
  files: Array<{ path: string; status: GitFileStatus; oldPath?: string }>;
}

export interface GitBranchFilesResult {
  files: Array<{ path: string; status: GitFileStatus; oldPath?: string; contentId?: string }>;
  mergeBase: string;
  head?: string;
}

export interface GitBranchResult {
  branch: string;
  repoRoot: string | null;
}

export interface GitDefaultBaseResult {
  base: string;
}

export interface GitFetchResult {
  remote?: string;
}

export interface GitRemoteUrlResult {
  url: string | null;
}

export interface ContainerUpResult {
  containerId: string;
}

export interface ContainerDownResult {
  success: boolean;
}

export interface ContainerStatusResult {
  running: boolean;
  containerId?: string;
}

export interface ExecutionStartResult {
  sessionId: string;
}

export interface ExecutionStopResult {
  success: boolean;
}

export interface DirListResult {
  dirs: string[];
  files: DirListEntry[];
}

export interface FsDeleteResult {
  success: boolean;
}

export interface FsRenameResult {
  success: boolean;
}

export interface FileReadResult {
  content: string;
}

export interface FileReadImageResult {
  base64: string;
}

export interface FileReadRangeResult {
  size: number;
  mtimeMs: number;
  base64: string;
}

export interface GlobFilesResult {
  files: string[];
}

export interface FileWriteResult {
  success: boolean;
}

export interface RemoteFilePullResult {
  content: string;
  filePath: string;
}

export interface RemoteFilePushResult {
  success: boolean;
}

export interface WorktreeMergeResult {
  success: boolean;
  branch: string;
}

export interface WorktreeAddResult {
  worktreePath: string;
  branch: string;
}

export interface WorktreeAddError extends Error {
  code: WorktreeAddErrorCode;
}

export interface WorktreeRemoveError extends Error {
  code: WorktreeRemoveErrorCode;
}

export interface GitWorktreeListResult {
  worktrees: GitWorktreeEntry[];
  resolvedPath?: string;
}

export interface UsageScanDispatchResult {
  sessions: UsageSessionScanResult[];
  files: Record<string, UsageScanFileState>;
  newlySealedDates: string[];
  // Typed loosely: a daemon that runs older code sends another number or none.
  reducerVersion: number | undefined;
}

export interface LiveCommentTarget {
  scope: CommentScope;
  sessionId: string;
  filePath?: string;
}

export type DispatchStatus = (typeof DISPATCH_STATUSES)[number];

export interface DispatchEntry {
  correlationId: string;
  workerSessionId: string;
  message: string;
  /**
   * queued: waiting in the worker inbox. written: the PTY write was sent.
   * delivered: the worker's UserPromptSubmit hook confirmed the turn started.
   * stopped: the turn ended with no terminal_reply.
   */
  status: DispatchStatus;
  result?: string;
  error?: string;
  createdAt: number;
  writtenAt?: number;
  deliveredAt?: number;
  repliedAt?: number;
  /** Terminal session of the agent that dispatched (from its /mcp/<token> identity). */
  originSessionId?: string;
  /** Push the settled result into the origin terminal instead of requiring terminal_collect polling. */
  notifyOnReply?: boolean;
  /** Which path settled this dispatch: the model's own reply, or the Stop-hook fallback. */
  settledBy?: 'reply' | 'hook';
  /**
   * `prompt_id` of the UserPromptSubmit that opened the turn this dispatch's
   * paste started — the same Stop that closes that turn carries an identical
   * id, so settlement matches on it instead of settling on any Stop.
   */
  deliveryPromptId?: string;
  stopReason?: string;
  lastOutput?: string;
  evidence?: StoredEvidence;
}

interface DispatchWorker {
  description: string;
  connectedAt: number;
}

export interface AppState {
  daemon: WebSocket | null;
  pendingValidations: Map<
    string,
    {
      resolve: (results: Array<{ path: string; exists: boolean }>) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingFileSearches: Map<
    string,
    {
      resolve: (results: Array<{ label: string; path: string }>) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingGitStatus: Map<
    string,
    {
      resolve: (result: GitStatusResult) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingGitLog: Map<
    string,
    {
      resolve: (result: GitLogResult) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingGitShow: Map<
    string,
    {
      resolve: (result: GitShowResult) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingGitPatch: Map<
    string,
    {
      resolve: (result: GitPatchResult) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingGitBranchFiles: Map<
    string,
    {
      resolve: (result: GitBranchFilesResult) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingGitBranch: Map<
    string,
    {
      resolve: (result: GitBranchResult) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingGitDefaultBase: Map<
    string,
    {
      resolve: (result: GitDefaultBaseResult) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingGitFetch: Map<
    string,
    {
      resolve: (result: GitFetchResult) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingGitResetHard: Map<
    string,
    {
      resolve: (result: void) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingGitDeleteRefs: Map<
    string,
    {
      resolve: (result: void) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingGitRemoteUrl: Map<
    string,
    {
      resolve: (result: GitRemoteUrlResult) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingContainerUp: Map<
    string,
    {
      resolve: (result: ContainerUpResult) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingContainerDown: Map<
    string,
    {
      resolve: (result: ContainerDownResult) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingContainerStatus: Map<
    string,
    {
      resolve: (result: ContainerStatusResult) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingDevcontainerGenerate: Map<
    string,
    {
      resolve: () => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingExecutionStart: Map<
    string,
    {
      resolve: (result: ExecutionStartResult) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingExecutionStop: Map<
    string,
    {
      resolve: (result: ExecutionStopResult) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingDirList: Map<
    string,
    {
      resolve: (result: DirListResult) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingFileRead: Map<
    string,
    {
      resolve: (result: FileReadResult) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingFileReadImage: Map<
    string,
    {
      resolve: (result: FileReadImageResult) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingModServer: Map<
    string,
    {
      resolve: (result: ModServerState) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingFileReadRange: Map<
    string,
    {
      resolve: (result: FileReadRangeResult) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingGlobFiles: Map<
    string,
    {
      resolve: (result: GlobFilesResult) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingFileWrite: Map<
    string,
    {
      resolve: (result: FileWriteResult) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingRemoteFilePull: Map<
    string,
    {
      resolve: (result: RemoteFilePullResult) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingRemoteFilePush: Map<
    string,
    {
      resolve: (result: RemoteFilePushResult) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingWorktreeMerge: Map<
    string,
    {
      resolve: (result: WorktreeMergeResult) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingWorktreeAdd: Map<
    string,
    {
      resolve: (result: WorktreeAddResult) => void;
      reject: (reason: Error | WorktreeAddError) => void;
    }
  >;
  pendingWorktreeRemove: Map<
    string,
    {
      resolve: () => void;
      reject: (reason: Error | WorktreeRemoveError) => void;
    }
  >;
  pendingGitWorktreeList: Map<
    string,
    {
      resolve: (result: GitWorktreeListResult) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingCreateDirs: Map<
    string,
    {
      resolve: (result: CreateDirResult) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingFsDelete: Map<
    string,
    {
      resolve: (result: FsDeleteResult) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingFsRename: Map<
    string,
    {
      resolve: (result: FsRenameResult) => void;
      reject: (reason: Error) => void;
    }
  >;
  pendingUsageScan: Map<
    string,
    {
      resolve: (result: UsageScanDispatchResult) => void;
      reject: (reason: Error) => void;
    }
  >;
  daemonHomeDir: string | null;
  /** Per-socket watch subscriptions: socket → (workspaceSlug → paths) */
  watchSubscriptions: Map<WebSocket, Map<string, Set<string>>>;
  /** Debounce timer handle for batching watch sync to the daemon */
  watchSyncTimer: ReturnType<typeof setTimeout> | null;
  /** JSON-serialized last union sent to the daemon, for dedup */
  lastSentWatchPaths: string | null;
  /** Maps sessionId → set of browser WebSockets for multi-attach terminal I/O relay */
  terminalSessions: Map<string, Set<WebSocket>>;
  /** Persists terminal session metadata across browser disconnects for session restoration */
  terminalSessionMeta: Map<string, TerminalSessionMeta>;
  /** Tracks which browser WSes are awaiting a reconnect buffer replay (not broadcast to all) */
  pendingReconnects: Map<string, Set<WebSocket>>;
  /**
   * sessionIds that are mid-spawn — gates concurrent connects to prevent duplicate
   * PTYs when maybeStartContainer is slow. Resolved (and removed) once the spawn
   * attempt finishes, whether it succeeded or failed.
   */
  spawningSessions: Map<string, Promise<void>>;
  /** Dedicated daemon WebSocket for terminal traffic (zero-parse relay) */
  terminalDaemon: WebSocket | null;
  /**
   * Sessions the daemon last reported alive via `{ t: 'sync' }`, plus sync
   * bookkeeping. A restarted server has an empty `terminalSessionMeta`, so this
   * set is what lets it classify a browser reconnect as an existing session
   * (adopt + reconnect) instead of respawning over a live PTY. `syncWaiters`
   * holds browser connections that arrived before the daemon's sync and are
   * waiting for it to classify.
   */
  daemonTerminalSessions: {
    synced: boolean;
    ids: Set<string>;
    syncWaiters: Set<() => void>;
    // Sessions whose agent command ended. Undefined before a sync from a daemon that reports it.
    agentExited?: Set<string>;
  };
  /**
   * Sessions whose meta was restored from the DB at boot and not yet validated
   * against a daemon sync. Browser connects for these (and for sessions with no
   * meta at all) wait for the sync before classifying; live sessions with
   * in-memory meta skip the wait. Cleared by the first sync, which purges any
   * restored entries the daemon no longer has.
   */
  restoredTerminalSessions: Set<string>;
  /** Browser WebSockets subscribed to file change events */
  fileChangeListeners: Set<WebSocket>;
  /** Callbacks for streaming container build progress to terminals */
  containerProgressListeners: Map<string, (line: string) => void>;
  /** Timer handle for the PR polling self-scheduling chain; null until startPrPoller is called */
  prPollerTimer: ReturnType<typeof setTimeout> | null;
  /** Latest PR sync error per repo; cleared on next success */
  prRepoErrors: Map<string, string>;
  pendingReviewSlots: Map<number, number>;
  autoReviewedShas: Map<string, string>;
  /** Maps `repo#prNumber` → GitHub PR updatedAt from the last successful review-comment sync */
  prReviewCommentLastSyncedAt: Map<string, string>;
  /** GitHub viewer, availability status and rate-limit budget; never holds the token */
  github: GithubState;
  /** `owner/name` per repo path from the `origin` remote; null for a non-GitHub remote */
  repoFullNames: Map<string, string | null>;
  /** Terminal sessions connected as dispatch workers (sessionId → description) */
  dispatchWorkers: Map<string, DispatchWorker>;
  /** Callbacks awaiting a dispatch reply, keyed by correlationId. Dispatches themselves live in SQLite. */
  dispatchWaiters: Map<string, Array<(entry: DispatchEntry) => void>>;
  /** Recent PTY output tail per agent terminal (bounded; for terminal_status) */
  terminalOutputTails: Map<string, string>;
  /** Spawn timestamps per spawning terminal session, for the spawn rate limit */
  spawnAttempts: Map<string, number[]>;
  /** Sessions with a pending delivery retry timer (typing or written hold) */
  deliveryRetries: Map<string, { timer: NodeJS.Timeout; fireAt: number }>;
  /** Runs when a hold ends (installed at startup; the dispatch inbox flush when unset) */
  deliveryRetryFlush: ((state: AppState, sessionId: string) => unknown) | null;
  onTerminalLost: ((state: AppState, sessionId: string) => void) | null;
  /** Comment scopes in live mode, keyed by commentScopeKey (in-memory; lost on restart) */
  liveCommentTargets: Map<string, LiveCommentTarget>;
}

const GLOBAL_KEY = '__engy_app_state__' as const;

export function createAppState(): AppState {
  return {
    daemon: null,
    pendingValidations: new Map(),
    pendingFileSearches: new Map(),
    pendingGitStatus: new Map(),
    pendingGitLog: new Map(),
    pendingGitShow: new Map(),
    pendingGitPatch: new Map(),
    pendingGitBranchFiles: new Map(),
    pendingGitBranch: new Map(),
    pendingGitDefaultBase: new Map(),
    pendingGitFetch: new Map(),
    pendingGitResetHard: new Map(),
    pendingGitDeleteRefs: new Map(),
    pendingGitRemoteUrl: new Map(),
    pendingContainerUp: new Map(),
    pendingContainerDown: new Map(),
    pendingContainerStatus: new Map(),
    pendingDevcontainerGenerate: new Map(),
    pendingExecutionStart: new Map(),
    pendingExecutionStop: new Map(),
    pendingDirList: new Map(),
    pendingFileRead: new Map(),
    pendingFileReadImage: new Map(),
    pendingModServer: new Map(),
    pendingFileReadRange: new Map(),
    pendingGlobFiles: new Map(),
    pendingFileWrite: new Map(),
    pendingRemoteFilePull: new Map(),
    pendingRemoteFilePush: new Map(),
    pendingWorktreeMerge: new Map(),
    pendingWorktreeAdd: new Map(),
    pendingWorktreeRemove: new Map(),
    pendingGitWorktreeList: new Map(),
    pendingCreateDirs: new Map(),
    pendingFsDelete: new Map(),
    pendingFsRename: new Map(),
    pendingUsageScan: new Map(),
    daemonHomeDir: null,
    watchSubscriptions: new Map(),
    watchSyncTimer: null,
    lastSentWatchPaths: null,
    terminalSessions: new Map(),
    terminalSessionMeta: new Map(),
    pendingReconnects: new Map(),
    spawningSessions: new Map(),
    terminalDaemon: null,
    daemonTerminalSessions: { synced: false, ids: new Set(), syncWaiters: new Set() },
    restoredTerminalSessions: new Set(),
    fileChangeListeners: new Set(),
    containerProgressListeners: new Map(),
    prPollerTimer: null,
    prRepoErrors: new Map(),
    pendingReviewSlots: new Map(),
    autoReviewedShas: new Map(),
    prReviewCommentLastSyncedAt: new Map(),
    github: createGithubState(),
    repoFullNames: new Map(),
    dispatchWorkers: new Map(),
    dispatchWaiters: new Map(),
    liveCommentTargets: new Map(),
    terminalOutputTails: new Map(),
    spawnAttempts: new Map(),
    deliveryRetries: new Map(),
    deliveryRetryFlush: null,
    onTerminalLost: null,
  };
}

export function getAppState(): AppState {
  const g = globalThis as Record<string, unknown>;
  if (!g[GLOBAL_KEY]) {
    g[GLOBAL_KEY] = createAppState();
  }
  return g[GLOBAL_KEY] as AppState;
}

export function resetAppState(): void {
  const g = globalThis as Record<string, unknown>;
  const state = g[GLOBAL_KEY] as AppState | undefined;
  if (state?.watchSyncTimer) {
    clearTimeout(state.watchSyncTimer);
    state.watchSyncTimer = null;
  }
  g[GLOBAL_KEY] = undefined;
}
