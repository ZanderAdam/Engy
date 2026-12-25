import type { UsageReducerVersion, UsageSessionScan } from '../usage/types.js';

export interface RegisterMessage {
  type: 'REGISTER';
  payload: { homeDir?: string };
}

/** Server → daemon, first frame on /ws and /ws/terminal-relay. */
export interface DaemonChallengeMessage {
  type: 'DAEMON_CHALLENGE';
  serverNonce: string;
}

/** Daemon → server: HMAC-SHA256(secret, 'daemon:' + serverNonce + ':' + clientNonce), hex. */
export interface DaemonProofMessage {
  type: 'DAEMON_PROOF';
  clientNonce: string;
  proof: string;
}

/** Server → daemon: HMAC-SHA256(secret, 'server:' + clientNonce + ':' + serverNonce), hex. */
export interface DaemonAcceptMessage {
  type: 'DAEMON_ACCEPT';
  proof: string;
}

export interface WorkspaceRootsSyncMessage {
  type: 'WORKSPACE_ROOTS_SYNC';
  payload: {
    workspaces: Array<{
      slug: string;
      repos: string[];
      docsDir?: string | null;
    }>;
  };
}

export interface WatchPathsSyncMessage {
  type: 'WATCH_PATHS_SYNC';
  payload: {
    workspaces: Array<{
      slug: string;
      paths: string[];
    }>;
  };
}

export interface ValidatePathsRequestMessage {
  type: 'VALIDATE_PATHS_REQUEST';
  payload: {
    requestId: string;
    paths: string[];
  };
}

export interface ValidatePathsResponseMessage {
  type: 'VALIDATE_PATHS_RESPONSE';
  payload: {
    requestId: string;
    results: Array<{
      path: string;
      exists: boolean;
    }>;
  };
}

export interface CreateDirRequestMessage {
  type: 'CREATE_DIR_REQUEST';
  payload: {
    requestId: string;
    paths: string[];
  };
}

export interface CreateDirResponseMessage {
  type: 'CREATE_DIR_RESPONSE';
  payload:
    | {
        requestId: string;
        results: Array<{ path: string; success: boolean; error?: string }>;
      }
    | {
        requestId: string;
        error: string;
      };
}

export interface SearchFilesRequestMessage {
  type: 'SEARCH_FILES_REQUEST';
  payload: {
    requestId: string;
    dirs: string[];
    query: string;
    limit: number;
  };
}

export interface SearchFilesResponseMessage {
  type: 'SEARCH_FILES_RESPONSE';
  payload: {
    requestId: string;
    results: Array<{
      label: string;
      path: string;
    }>;
  };
}

export interface FileChangeMessage {
  type: 'FILE_CHANGE';
  payload: {
    workspaceSlug: string;
    path: string;
    eventType: 'add' | 'change' | 'unlink';
  };
}

// ── Git operations (server ↔ daemon) ────────────────────────────────────────

export type GitFileStatus = 'added' | 'modified' | 'deleted' | 'renamed';

export interface GitStatusRequestMessage {
  type: 'GIT_STATUS_REQUEST';
  payload: {
    requestId: string;
    repoDir: string;
    coderWorkspace?: string;
  };
}

export interface GitStatusResponseMessage {
  type: 'GIT_STATUS_RESPONSE';
  payload:
    | {
        requestId: string;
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
    | {
        requestId: string;
        error: string;
      };
}

/**
 * Which two snapshots a patch compares, named rather than expressed as a pair of
 * refs. Each kind maps to one git invocation, so the daemon never has to guess
 * what a ref like `:0` was supposed to mean.
 */
export type GitPatchSpec =
  /** Last commit against the index — `git diff --cached`. */
  | { kind: 'staged'; head?: string }
  /** Index against the working tree — `git diff`. */
  | { kind: 'unstaged' }
  /** A commit against its first parent. */
  | { kind: 'commit'; hash: string }
  /** An explicit range; `to` absent means the working tree. */
  | { kind: 'range'; from: string; to?: string };

export interface GitDiffRequestMessage {
  type: 'GIT_DIFF_REQUEST';
  payload: {
    requestId: string;
    repoDir: string;
    filePath: string;
    spec: GitPatchSpec;
    /** Previous path of a rename, so `-M` can pair the two sides. */
    oldPath?: string;
    coderWorkspace?: string;
  };
}

export interface GitDiffResponseMessage {
  type: 'GIT_DIFF_RESPONSE';
  payload:
    | {
        requestId: string;
        patch: string;
        /** Set when the patch exceeded the size cap; `patch` is then empty. */
        truncated?: boolean;
      }
    | {
        requestId: string;
        error: string;
      };
}

export interface GitLogRequestMessage {
  type: 'GIT_LOG_REQUEST';
  payload: {
    requestId: string;
    repoDir: string;
    maxCount?: number;
    coderWorkspace?: string;
  };
}

export interface GitLogResponseMessage {
  type: 'GIT_LOG_RESPONSE';
  payload:
    | {
        requestId: string;
        commits: Array<{ hash: string; message: string; author: string; date: string }>;
      }
    | {
        requestId: string;
        error: string;
      };
}

export interface GitShowRequestMessage {
  type: 'GIT_SHOW_REQUEST';
  payload: {
    requestId: string;
    repoDir: string;
    commitHash: string;
    coderWorkspace?: string;
  };
}

export interface GitShowResponseMessage {
  type: 'GIT_SHOW_RESPONSE';
  payload:
    | {
        requestId: string;
        files: Array<{ path: string; status: GitFileStatus; oldPath?: string }>;
      }
    | {
        requestId: string;
        error: string;
      };
}

/**
 * Which side of the branch diff to compare the merge base against: the working
 * tree (uncommitted edits and untracked files included) or the last commit
 * (exactly what a pull request shows).
 */
export type BranchDiffTarget = 'worktree' | 'head';

export interface GitBranchFilesRequestMessage {
  type: 'GIT_BRANCH_FILES_REQUEST';
  payload: {
    requestId: string;
    repoDir: string;
    base: string;
    compareTo?: BranchDiffTarget;
    coderWorkspace?: string;
  };
}

export interface GitBranchFilesResponseMessage {
  type: 'GIT_BRANCH_FILES_RESPONSE';
  payload:
    | {
        requestId: string;
        files: Array<{
          path: string;
          status: GitFileStatus;
          oldPath?: string;
          contentId?: string;
        }>;
        // Commit the diff was actually taken against — the merge base of `base`
        // and HEAD. Callers read file contents at this ref so the viewer and the
        // file list agree on what "before" means.
        mergeBase: string;
        // Commit HEAD pointed at. Callers name it explicitly rather than reading
        // `HEAD`, so a cached read cannot survive the branch moving on.
        head?: string;
      }
    | {
        requestId: string;
        error: string;
      };
}

export interface GitFetchRequestMessage {
  type: 'GIT_FETCH_REQUEST';
  payload: {
    requestId: string;
    repoDir: string;
    /** Base ref the remote is derived from, e.g. `origin/main`. */
    base: string;
    /** Fetched in place of `base`'s branch, e.g. `+refs/pull/7/head:refs/engy/pr/7`. */
    refspec?: string;
    coderWorkspace?: string;
  };
}

export interface GitFetchResponseMessage {
  type: 'GIT_FETCH_RESPONSE';
  payload:
    | {
        requestId: string;
        /** Remote actually fetched; absent when the base implied none. */
        remote?: string;
      }
    | {
        requestId: string;
        error: string;
      };
}

export interface GitResetHardRequestMessage {
  type: 'GIT_RESET_HARD_REQUEST';
  payload: {
    requestId: string;
    /** Worktree to reset. Refused when it has uncommitted changes. */
    repoDir: string;
    ref: string;
    coderWorkspace?: string;
  };
}

export interface GitResetHardResponseMessage {
  type: 'GIT_RESET_HARD_RESPONSE';
  payload: { requestId: string } | { requestId: string; error: string };
}

export interface GitDeleteRefsRequestMessage {
  type: 'GIT_DELETE_REFS_REQUEST';
  payload: {
    requestId: string;
    repoDir: string;
    /** Full ref names. Only `refs/engy/*` and `refs/heads/engy/review/*` are accepted. */
    refs: string[];
    coderWorkspace?: string;
  };
}

export interface GitDeleteRefsResponseMessage {
  type: 'GIT_DELETE_REFS_RESPONSE';
  payload: { requestId: string } | { requestId: string; error: string };
}

export interface GitRemoteUrlRequestMessage {
  type: 'GIT_REMOTE_URL_REQUEST';
  payload: {
    requestId: string;
    repoDir: string;
    coderWorkspace?: string;
  };
}

export interface GitRemoteUrlResponseMessage {
  type: 'GIT_REMOTE_URL_RESPONSE';
  payload:
    | {
        requestId: string;
        /** URL of the `origin` remote; null when the repo has none. An SSH host alias that resolves to github.com is reported as github.com. */
        url: string | null;
      }
    | {
        requestId: string;
        error: string;
      };
}

/**
 * The checked-out branch alone. Separate from `GIT_STATUS_REQUEST`, which also
 * walks the working tree: a caller that only needs the branch — the diff
 * surface keying its comment threads, the agent review tools — must not pay for
 * a status listing on every call.
 */
export interface GitBranchRequestMessage {
  type: 'GIT_BRANCH_REQUEST';
  payload: {
    requestId: string;
    repoDir: string;
    coderWorkspace?: string;
  };
}

export interface GitBranchResponseMessage {
  type: 'GIT_BRANCH_RESPONSE';
  payload:
    | {
        requestId: string;
        branch: string;
        /** Main repo directory, so a worktree resolves back to the repo it
         *  belongs to. Null when git cannot name one. */
        repoRoot: string | null;
      }
    | {
        requestId: string;
        error: string;
      };
}

export interface GitDefaultBaseRequestMessage {
  type: 'GIT_DEFAULT_BASE_REQUEST';
  payload: {
    requestId: string;
    repoDir: string;
    coderWorkspace?: string;
  };
}

export interface GitDefaultBaseResponseMessage {
  type: 'GIT_DEFAULT_BASE_RESPONSE';
  payload:
    | {
        requestId: string;
        base: string;
      }
    | {
        requestId: string;
        error: string;
      };
}

export interface GitWorktreeEntry {
  path: string;
  branch: string | null;
  isMain: boolean;
  isLocked: boolean;
}

export interface GitWorktreeListRequestMessage {
  type: 'GIT_WORKTREE_LIST_REQUEST';
  payload: {
    requestId: string;
    repoDir: string;
    /** Path to report back in canonical form (`resolvedPath`), so the caller can match it against entry paths, which git prints with symlinks resolved. */
    resolvePath?: string;
    coderWorkspace?: string;
  };
}

export interface GitWorktreeListResponseMessage {
  type: 'GIT_WORKTREE_LIST_RESPONSE';
  payload:
    | { requestId: string; worktrees: GitWorktreeEntry[]; resolvedPath?: string }
    | { requestId: string; error: string };
}

/**
 * Daemon → server: fired when a watched repo's `HEAD` moves to a different
 * branch (`git checkout`/`switch`), not on every commit. `workingDir` is the
 * value a terminal session was registered under, so the server matches it
 * against `TerminalSessionMeta.workingDir` rather than a resolved git root.
 */
export interface WorktreeBranchChangedMessage {
  type: 'WORKTREE_BRANCH_CHANGED_EVENT';
  payload: {
    workingDir: string;
    branch: string;
  };
}

// ── File operations (server ↔ daemon) ────────────────────────────────────────

export interface DirListEntry {
  name: string;
  mtime: number;
}

export interface DirListRequestMessage {
  type: 'DIR_LIST_REQUEST';
  payload: {
    requestId: string;
    dirPath: string;
    /** Set for a mod: the daemon refuses a real path outside this folder. */
    containerDir?: string;
  };
}

export interface DirListResponseMessage {
  type: 'DIR_LIST_RESPONSE';
  payload:
    | { requestId: string; dirs: string[]; files: DirListEntry[] }
    | { requestId: string; error: string };
}

export interface FsDeleteRequestMessage {
  type: 'FS_DELETE_REQUEST';
  payload: {
    requestId: string;
    rootDir: string;
    relPath: string;
  };
}

export interface FsDeleteResponseMessage {
  type: 'FS_DELETE_RESPONSE';
  payload: { requestId: string; success: boolean } | { requestId: string; error: string };
}

export interface FsRenameRequestMessage {
  type: 'FS_RENAME_REQUEST';
  payload: {
    requestId: string;
    rootDir: string;
    oldRelPath: string;
    newRelPath: string;
  };
}

export interface FsRenameResponseMessage {
  type: 'FS_RENAME_RESPONSE';
  payload: { requestId: string; success: boolean } | { requestId: string; error: string };
}

export interface FileReadRequestMessage {
  type: 'FILE_READ_REQUEST';
  payload: {
    requestId: string;
    repoDir: string;
    filePath: string;
    ref?: string;
    coderWorkspace?: string;
    /** Read only the last bytes of the working-tree file. */
    tailBytes?: number;
    /** Set for a mod: the daemon refuses a real path outside this folder. */
    containerDir?: string;
  };
}

export interface FileReadResponseMessage {
  type: 'FILE_READ_RESPONSE';
  payload: { requestId: string; content: string } | { requestId: string; error: string };
}

export interface FileReadImageRequestMessage {
  type: 'FILE_READ_IMAGE_REQUEST';
  payload: {
    requestId: string;
    repoDir: string;
    filePath: string;
    ref?: string;
    coderWorkspace?: string;
  };
}

export interface FileReadImageResponseMessage {
  type: 'FILE_READ_IMAGE_RESPONSE';
  payload: { requestId: string; base64: string } | { requestId: string; error: string };
}

export interface FileReadRangeRequestMessage {
  type: 'FILE_READ_RANGE_REQUEST';
  payload: {
    requestId: string;
    /** The folder that holds the mod. The daemon refuses a real path outside it. */
    repoDir: string;
    filePath: string;
    offset: number;
    /** At most 4 MiB. */
    length: number;
  };
}

export interface FileReadRangeResponseMessage {
  type: 'FILE_READ_RANGE_RESPONSE';
  payload:
    | { requestId: string; size: number; mtimeMs: number; base64: string }
    | { requestId: string; error: string };
}

export interface GlobFilesRequestMessage {
  type: 'GLOB_FILES_REQUEST';
  payload: {
    requestId: string;
    repoDir: string;
    patterns: string[];
  };
}

export interface GlobFilesResponseMessage {
  type: 'GLOB_FILES_RESPONSE';
  payload: { requestId: string; files: string[] } | { requestId: string; error: string };
}

export interface ModWriteGuard {
  modDir: string;
  /** The only folders that a server mod may write. Absent for a static mod. */
  writeDirs?: string[];
}

export interface FileWriteRequestMessage {
  type: 'FILE_WRITE_REQUEST';
  payload: {
    requestId: string;
    repoDir: string;
    filePath: string;
    content: string;
    encoding?: 'utf8' | 'base64';
    coderWorkspace?: string;
    modGuard?: ModWriteGuard;
  };
}

export interface FileWriteResponseMessage {
  type: 'FILE_WRITE_RESPONSE';
  payload: { requestId: string; success: boolean } | { requestId: string; error: string };
}

// ── Mod servers (server ↔ daemon) ────────────────────────────────────────────

export interface ModServerState {
  modId: string;
  status: 'stopped' | 'starting' | 'running' | 'failed';
  port: number | null;
  exitCode: number | null;
  error: string | null;
  log: string[];
}

export interface ModServerStartRequestMessage {
  type: 'MOD_SERVER_START_REQUEST';
  payload: {
    requestId: string;
    modId: string;
    modDir: string;
    containerDir: string;
    command: string[];
    cwd: string;
    basePath: string;
    write: string[];
    read: string[];
  };
}

export interface ModServerStopRequestMessage {
  type: 'MOD_SERVER_STOP_REQUEST';
  payload: { requestId: string; modId: string };
}

export interface ModServerStatusRequestMessage {
  type: 'MOD_SERVER_STATUS_REQUEST';
  payload: { requestId: string; modId: string };
}

export interface ModServerResponseMessage {
  type: 'MOD_SERVER_RESPONSE';
  payload: { requestId: string; state: ModServerState } | { requestId: string; error: string };
}

export interface ModServerStateMessage {
  type: 'MOD_SERVER_STATE';
  payload: { state: ModServerState };
}

// ── Remote file operations (server ↔ daemon) ──────────────────────────────────

export interface RemoteFilePullRequestMessage {
  type: 'REMOTE_FILE_PULL_REQUEST';
  payload: {
    requestId: string;
    coderWorkspace: string;
    /** Literal remote path, or a shell glob when `resolveGlob` is set. */
    filePath: string;
    /** Expand `filePath` remotely and pull the most recently written match. */
    resolveGlob?: boolean;
  };
}

export interface RemoteFilePullResponseMessage {
  type: 'REMOTE_FILE_PULL_RESPONSE';
  payload:
    | { requestId: string; content: string; filePath: string }
    | { requestId: string; error: string };
}

export interface RemoteFilePushRequestMessage {
  type: 'REMOTE_FILE_PUSH_REQUEST';
  payload: {
    requestId: string;
    coderWorkspace: string;
    filePath: string;
    content: string;
  };
}

export interface RemoteFilePushResponseMessage {
  type: 'REMOTE_FILE_PUSH_RESPONSE';
  payload: { requestId: string; success: boolean } | { requestId: string; error: string };
}

// ── Worktree merge operations (server ↔ daemon) ──────────────────────────────

export interface WorktreeMergeRequestMessage {
  type: 'WORKTREE_MERGE_REQUEST';
  payload: {
    requestId: string;
    worktreePath: string;
    repoDir: string;
    // When set, run git commands on the Coder workspace via `coder ssh`.
    // The worktreePath and repoDir are then interpreted as remote paths.
    coderWorkspace?: string;
  };
}

export interface WorktreeMergeResultMessage {
  type: 'WORKTREE_MERGE_RESULT';
  payload:
    | { requestId: string; success: boolean; branch: string }
    | { requestId: string; error: string };
}

export type WorktreeAddErrorCode = 'BRANCH_EXISTS' | 'PATH_EXISTS' | 'OTHER';

export interface WorktreeAddRequestMessage {
  type: 'WORKTREE_ADD_REQUEST';
  payload: {
    requestId: string;
    repoDir: string;
    worktreePath: string;
    branch: string;
    createBranch: boolean;
    baseRef?: string;
    coderWorkspace?: string;
  };
}

export interface WorktreeAddResultMessage {
  type: 'WORKTREE_ADD_RESULT';
  payload:
    | { requestId: string; success: true; worktreePath: string; branch: string }
    | { requestId: string; error: string; code: WorktreeAddErrorCode };
}

export type WorktreeRemoveErrorCode = 'DIRTY' | 'OTHER';

export interface WorktreeRemoveRequestMessage {
  type: 'WORKTREE_REMOVE_REQUEST';
  payload: {
    requestId: string;
    repoDir: string;
    worktreePath: string;
    force: boolean;
    coderWorkspace?: string;
  };
}

export interface WorktreeRemoveResultMessage {
  type: 'WORKTREE_REMOVE_RESULT';
  payload:
    | { requestId: string; success: true }
    | { requestId: string; error: string; code: WorktreeRemoveErrorCode };
}

// ── Container operations (server ↔ daemon) ──────────────────────────────────

export interface ContainerUpRequestMessage {
  type: 'CONTAINER_UP_REQUEST';
  payload: {
    requestId: string;
    workspaceFolder: string;
    repos?: string[];
    config?: {
      allowedDomains?: string[];
      extraPackages?: string[];
      envVars?: Record<string, string>;
      idleTimeout?: number;
    };
    executionBackend?: ExecutionBackend;
    coderWorkspace?: string;
  };
}

export interface ContainerUpResponseMessage {
  type: 'CONTAINER_UP_RESPONSE';
  payload: { requestId: string; containerId: string } | { requestId: string; error: string };
}

export interface ContainerDownRequestMessage {
  type: 'CONTAINER_DOWN_REQUEST';
  payload: {
    requestId: string;
    workspaceFolder: string;
  };
}

export interface ContainerDownResponseMessage {
  type: 'CONTAINER_DOWN_RESPONSE';
  payload: { requestId: string; success: boolean } | { requestId: string; error: string };
}

export interface ContainerStatusRequestMessage {
  type: 'CONTAINER_STATUS_REQUEST';
  payload: {
    requestId: string;
    workspaceFolder: string;
  };
}

export interface ContainerStatusResponseMessage {
  type: 'CONTAINER_STATUS_RESPONSE';
  payload:
    | { requestId: string; running: boolean; containerId?: string }
    | { requestId: string; error: string };
}

export interface ContainerProgressEventMessage {
  type: 'CONTAINER_PROGRESS_EVENT';
  payload: {
    requestId: string;
    line: string;
  };
}

export interface DevcontainerConfigGenerateRequestMessage {
  type: 'DEVCONTAINER_CONFIG_GENERATE_REQUEST';
  payload: {
    requestId: string;
    workspaceFolder: string;
    repos?: string[];
    config?: ContainerUpRequestMessage['payload']['config'];
  };
}

export interface DevcontainerConfigGenerateResponseMessage {
  type: 'DEVCONTAINER_CONFIG_GENERATE_RESPONSE';
  payload: { requestId: string; success: true } | { requestId: string; error: string };
}

// ── Execution operations (server ↔ daemon) ──────────────────────────────────

export type ExecutionBackend = 'devcontainer' | 'coder';

export interface ExecutionStartConfig {
  repoPath: string;
  containerMode: boolean;
  containerWorkspaceFolder?: string;
  executionBackend?: ExecutionBackend;
  coderWorkspace?: string;
  coderRepoBasePath?: string;
  remote?: boolean;
  env?: Record<string, string>;
  // Reuse an existing worktree (set when resuming a prior session via --resume)
  // so the agent runs from the same cwd as the original session and can find
  // its conversation JSONL on disk.
  existingWorktreePath?: string;
}

export interface ExecutionStartRequestMessage {
  type: 'EXECUTION_START_REQUEST';
  payload: {
    requestId: string;
    sessionId: string;
    prompt: string;
    flags?: string[];
    config?: ExecutionStartConfig;
  };
}

export interface ExecutionStartResponseMessage {
  type: 'EXECUTION_START_RESPONSE';
  payload: { requestId: string; sessionId: string } | { requestId: string; error: string };
}

export interface ExecutionStopRequestMessage {
  type: 'EXECUTION_STOP_REQUEST';
  payload: {
    requestId: string;
    sessionId: string;
  };
}

export interface ExecutionStopResponseMessage {
  type: 'EXECUTION_STOP_RESPONSE';
  payload: { requestId: string; success: boolean } | { requestId: string; error: string };
}

export interface ExecutionStatusEventMessage {
  type: 'EXECUTION_STATUS_EVENT';
  payload: {
    sessionId: string;
    status: string;
    taskId?: number;
    worktreePath?: string;
  };
}

export interface ExecutionCompleteEventMessage {
  type: 'EXECUTION_COMPLETE_EVENT';
  payload: {
    sessionId: string;
    exitCode: number;
    success: boolean;
    completionSummary?: string;
  };
}

export type FleetingMemoryType = 'capture' | 'question' | 'blocker' | 'idea' | 'reference';

export interface CreateMemoriesEventMessage {
  type: 'CREATE_MEMORIES_EVENT';
  payload: {
    sessionId: string;
    memories: Array<{ content: string; type?: FleetingMemoryType }>;
  };
}

// ── GitHub PR types ──────────────────────────────────

export type GhPrCiStatus = 'pending' | 'passing' | 'failing' | 'unknown';

export interface GhPrCheck {
  name: string;
  status: string;
  conclusion: string | null;
  detailsUrl: string | null;
  completedAt?: string | null;
}

// ── Usage analytics scan (server ↔ daemon) ──────────────────────────────────

/**
 * Scan bookkeeping for one transcript file. `firstLineDate` /
 * `lastLineDate` are the dates of the file's first and last parsed lines —
 * needed (alongside size/mtime) to compute which past days are sealable
 * without re-reading unchanged files on every scan.
 */
export interface UsageScanFileState {
  sizeBytes: number;
  mtimeMs: number;
  firstLineDate: string | null;
  lastLineDate: string | null;
}

export interface UsageSessionMeta {
  durationMinutes: number | null;
  firstPrompt: string | null;
  linesAdded: number | null;
  linesRemoved: number | null;
  filesModified: number | null;
  gitCommits: number | null;
  toolErrors: number | null;
}

/**
 * `scan.session` already carries `isSubagent` / `parentSessionId` /
 * `agentType` / `agentDescription` (the reducer accepts these at
 * construction) — this wrapper only adds what the reducer has no way to
 * know: the derived repo root and the session-meta side-file enrichment.
 */
export interface UsageSessionScanResult {
  scan: UsageSessionScan;
  repoRoot: string | null;
  meta: UsageSessionMeta | null;
}

export interface UsageScanRequestMessage {
  type: 'USAGE_SCAN_REQUEST';
  payload: {
    requestId: string;
    knownFiles: Record<string, UsageScanFileState>;
    sealedDates: string[];
    /**
     * ISO date (YYYY-MM-DD). When set, a transcript whose own mtime predates
     * it is left unread, so a range-scoped refresh only pays for files with
     * activity inside the visible window. Its stored state is unchanged, so a
     * later scan without a window still reads it.
     */
    since?: string;
  };
}

export interface UsageScanResponseMessage {
  type: 'USAGE_SCAN_RESPONSE';
  payload:
    | {
        requestId: string;
        sessions: UsageSessionScanResult[];
        files: Record<string, UsageScanFileState>;
        newlySealedDates: string[];
        reducerVersion: UsageReducerVersion;
      }
    | { requestId: string; error: string };
}

export type WsMessage =
  | DaemonChallengeMessage
  | DaemonProofMessage
  | DaemonAcceptMessage
  | RegisterMessage
  | WorkspaceRootsSyncMessage
  | WatchPathsSyncMessage
  | ValidatePathsRequestMessage
  | ValidatePathsResponseMessage
  | CreateDirRequestMessage
  | CreateDirResponseMessage
  | SearchFilesRequestMessage
  | SearchFilesResponseMessage
  | FileChangeMessage
  | GitStatusRequestMessage
  | GitStatusResponseMessage
  | GitDiffRequestMessage
  | GitDiffResponseMessage
  | GitLogRequestMessage
  | GitLogResponseMessage
  | GitShowRequestMessage
  | GitShowResponseMessage
  | GitBranchFilesRequestMessage
  | GitBranchFilesResponseMessage
  | GitBranchRequestMessage
  | GitBranchResponseMessage
  | GitDefaultBaseRequestMessage
  | GitDefaultBaseResponseMessage
  | GitFetchRequestMessage
  | GitFetchResponseMessage
  | GitResetHardRequestMessage
  | GitResetHardResponseMessage
  | GitDeleteRefsRequestMessage
  | GitDeleteRefsResponseMessage
  | GitRemoteUrlRequestMessage
  | GitRemoteUrlResponseMessage
  | GitWorktreeListRequestMessage
  | GitWorktreeListResponseMessage
  | WorktreeBranchChangedMessage
  | DirListRequestMessage
  | DirListResponseMessage
  | FileReadRequestMessage
  | FileReadResponseMessage
  | FileReadImageRequestMessage
  | FileReadRangeRequestMessage
  | ModServerStartRequestMessage
  | ModServerStopRequestMessage
  | ModServerStatusRequestMessage
  | FileReadImageResponseMessage
  | FileReadRangeResponseMessage
  | ModServerResponseMessage
  | ModServerStateMessage
  | GlobFilesRequestMessage
  | GlobFilesResponseMessage
  | FileWriteRequestMessage
  | FileWriteResponseMessage
  | FsDeleteRequestMessage
  | FsDeleteResponseMessage
  | FsRenameRequestMessage
  | FsRenameResponseMessage
  | RemoteFilePullRequestMessage
  | RemoteFilePullResponseMessage
  | RemoteFilePushRequestMessage
  | RemoteFilePushResponseMessage
  | WorktreeMergeRequestMessage
  | WorktreeMergeResultMessage
  | WorktreeAddRequestMessage
  | WorktreeAddResultMessage
  | WorktreeRemoveRequestMessage
  | WorktreeRemoveResultMessage
  | ContainerUpRequestMessage
  | ContainerUpResponseMessage
  | ContainerDownRequestMessage
  | ContainerDownResponseMessage
  | ContainerStatusRequestMessage
  | ContainerStatusResponseMessage
  | ContainerProgressEventMessage
  | DevcontainerConfigGenerateRequestMessage
  | DevcontainerConfigGenerateResponseMessage
  | ExecutionStartRequestMessage
  | ExecutionStartResponseMessage
  | ExecutionStopRequestMessage
  | ExecutionStopResponseMessage
  | ExecutionStatusEventMessage
  | ExecutionCompleteEventMessage
  | CreateMemoriesEventMessage
  | UsageScanRequestMessage
  | UsageScanResponseMessage;

export type ClientToServerMessage =
  | DaemonProofMessage
  | RegisterMessage
  | ValidatePathsResponseMessage
  | CreateDirResponseMessage
  | SearchFilesResponseMessage
  | FileChangeMessage
  | GitStatusResponseMessage
  | GitDiffResponseMessage
  | GitLogResponseMessage
  | GitShowResponseMessage
  | GitBranchFilesResponseMessage
  | GitBranchResponseMessage
  | GitDefaultBaseResponseMessage
  | GitFetchResponseMessage
  | GitResetHardResponseMessage
  | GitDeleteRefsResponseMessage
  | GitRemoteUrlResponseMessage
  | GitWorktreeListResponseMessage
  | WorktreeBranchChangedMessage
  | DirListResponseMessage
  | FileReadResponseMessage
  | FileReadImageResponseMessage
  | FileReadRangeResponseMessage
  | ModServerResponseMessage
  | ModServerStateMessage
  | GlobFilesResponseMessage
  | FileWriteResponseMessage
  | FsDeleteResponseMessage
  | FsRenameResponseMessage
  | RemoteFilePullResponseMessage
  | RemoteFilePushResponseMessage
  | WorktreeMergeResultMessage
  | WorktreeAddResultMessage
  | WorktreeRemoveResultMessage
  | ContainerUpResponseMessage
  | ContainerDownResponseMessage
  | ContainerStatusResponseMessage
  | ContainerProgressEventMessage
  | DevcontainerConfigGenerateResponseMessage
  | ExecutionStartResponseMessage
  | ExecutionStopResponseMessage
  | ExecutionStatusEventMessage
  | ExecutionCompleteEventMessage
  | CreateMemoriesEventMessage
  | UsageScanResponseMessage;

export type ServerToClientMessage =
  | DaemonChallengeMessage
  | DaemonAcceptMessage
  | WorkspaceRootsSyncMessage
  | WatchPathsSyncMessage
  | ValidatePathsRequestMessage
  | CreateDirRequestMessage
  | SearchFilesRequestMessage
  | GitStatusRequestMessage
  | GitDiffRequestMessage
  | GitLogRequestMessage
  | GitShowRequestMessage
  | GitBranchFilesRequestMessage
  | GitBranchRequestMessage
  | GitDefaultBaseRequestMessage
  | GitFetchRequestMessage
  | GitResetHardRequestMessage
  | GitDeleteRefsRequestMessage
  | GitRemoteUrlRequestMessage
  | GitWorktreeListRequestMessage
  | DirListRequestMessage
  | FileReadRequestMessage
  | FileReadImageRequestMessage
  | FileReadRangeRequestMessage
  | ModServerStartRequestMessage
  | ModServerStopRequestMessage
  | ModServerStatusRequestMessage
  | GlobFilesRequestMessage
  | FileWriteRequestMessage
  | FsDeleteRequestMessage
  | FsRenameRequestMessage
  | RemoteFilePullRequestMessage
  | RemoteFilePushRequestMessage
  | WorktreeMergeRequestMessage
  | WorktreeAddRequestMessage
  | WorktreeRemoveRequestMessage
  | ContainerUpRequestMessage
  | ContainerDownRequestMessage
  | ContainerStatusRequestMessage
  | DevcontainerConfigGenerateRequestMessage
  | ExecutionStartRequestMessage
  | ExecutionStopRequestMessage
  | UsageScanRequestMessage;

// ── Compact terminal relay types (server ↔ daemon) ──────────────────────────

// Server → Daemon commands
export interface TerminalSpawnCmd {
  t: 'spawn';
  sessionId: string;
  workingDir: string;
  command?: string;
  cols: number;
  rows: number;
  scopeType: string;
  scopeLabel: string;
  containerWorkspaceFolder?: string;
  coderWorkspace?: string;
  serverPort?: number;
  agentToken?: string;
  mcpUrl?: string;
  hookUrl?: string;
}

export interface TerminalInputCmd {
  t: 'i';
  sessionId: string;
  d: string;
  /** Drop the input when the agent of the session has ended and a shell is left. */
  agentOnly?: boolean;
}

export interface TerminalResizeCmd {
  t: 'resize';
  sessionId: string;
  cols: number;
  rows: number;
}

export interface TerminalKillCmd {
  t: 'kill';
  sessionId: string;
}

export interface TerminalReconnectCmd {
  t: 'reconnect';
  sessionId: string;
  /**
   * Last known size of the session. The daemon sizes its screen mirror to this
   * before serializing, so the snapshot is addressed to the geometry the
   * reattaching browser renders at instead of whatever size the mirror drifted
   * to while no browser was attached. Absent when no size was ever recorded.
   */
  cols?: number;
  rows?: number;
}

/**
 * Browser → server → daemon: the user viewed/focused the terminal, so a
 * done/waiting activity state is acknowledged back to idle.
 */
export interface TerminalAckCmd {
  t: 'ack';
  sessionId: string;
}

/**
 * Server → daemon: the agent reported a working directory different from the
 * one its PTY was spawned in — it entered a worktree, or simply `cd`ed. The
 * daemon re-resolves the git dir and re-points this session's `HEAD` watch, so
 * the branch subheader follows the agent instead of freezing at spawn.
 */
export interface TerminalCwdCmd {
  t: 'cwd';
  sessionId: string;
  workingDir: string;
}

/**
 * Browser → server only (never forwarded to the daemon): liveness probe sent by
 * the wake handler while the socket looks OPEN. Answered with `TerminalPongEvent`.
 */
export interface TerminalPingCmd {
  t: 'ping';
  sessionId: string;
}

/** Server → browser only: reply to `TerminalPingCmd`. */
export interface TerminalPongEvent {
  t: 'pong';
}

/**
 * Bidirectional between browser and server only (never forwarded to the daemon).
 * Browser → server: reports an OSC title; the server stores it as the session's
 * `lastTitle` / resume summary. Server → browser: re-delivers the stored title
 * after a `reconnected` snapshot, which carries no OSC title of its own.
 */
export interface TerminalTitleMsg {
  t: 'title';
  sessionId: string;
  title: string;
}

export type TerminalRelayCommand =
  | TerminalSpawnCmd
  | TerminalInputCmd
  | TerminalResizeCmd
  | TerminalKillCmd
  | TerminalReconnectCmd
  | TerminalAckCmd
  | TerminalCwdCmd;

// Daemon → Server events
export interface TerminalOutputEvent {
  t: 'o';
  sessionId: string;
  d: string;
}

export interface TerminalExitEvent {
  t: 'exit';
  sessionId: string;
  exitCode: number;
  /** The session stays as a restorable tab, so the browser must not call it exited. */
  parked?: boolean;
}

/**
 * Daemon → server → (pending browsers only): full session resync. `snapshot` is
 * the serialized state of the daemon's headless terminal (screen + scrollback),
 * safe to write into a freshly reset xterm — unlike raw output chunks, whose
 * cursor-relative TUI frames only render correctly against the live screen.
 * `cols`/`rows` are the mirror's size at serialization: the snapshot only
 * renders correctly on a grid of exactly that size.
 */
export interface TerminalReconnectedEvent {
  t: 'reconnected';
  sessionId: string;
  snapshot: string;
  cols: number;
  rows: number;
}

export interface TerminalErrorEvent {
  t: 'error';
  sessionId?: string;
  message: string;
}

/**
 * Sent by daemon on connect to announce which sessions it still has alive,
 * with each session's current activity state so states dropped during a relay
 * outage are healed on reconnect.
 */
export interface TerminalSyncEvent {
  t: 'sync';
  sessionIds: string[];
  activity?: { sessionId: string; state: TerminalActivityState }[];
  /** Sessions whose agent command has ended. Absent from a daemon that cannot tell. */
  agentExited?: string[];
}

/** Daemon → server: the agent command of a session ended and its PTY is a plain shell now. */
export interface TerminalAgentExitEvent {
  t: 'agentExit';
  sessionId: string;
}

/**
 * Terminal activity state, computed daemon-side from PTY output/input so it is
 * available even when no browser has the terminal mounted. `active` = producing
 * output (busy), `waiting` = blocked on user input (bell/prompt), `done` =
 * finished but unacknowledged, `idle` = nothing pending.
 */
export type TerminalActivityState = 'idle' | 'active' | 'waiting' | 'done';

/** Daemon → server: a session's activity state changed (emitted on transitions). */
export interface TerminalActivityEvent {
  t: 'act';
  sessionId: string;
  state: TerminalActivityState;
}

export type TerminalRelayEvent =
  | TerminalOutputEvent
  | TerminalExitEvent
  | TerminalReconnectedEvent
  | TerminalErrorEvent
  | TerminalSyncEvent
  | TerminalAgentExitEvent
  | TerminalActivityEvent;

// ── Voice dictation messages (browser ↔ server only — never touches the daemon) ──

/** Browser → server: begin a voice-dictation turn; a `TurnRecognizer` is created for it. */
export interface VoiceStartCmd {
  t: 'voice_start';
}

/** Browser → server: end the current turn; flushes any remaining text as final. */
export interface VoiceStopCmd {
  t: 'voice_stop';
}

/**
 * Server → browser: one finalized speech segment, decoded as soon as
 * server-side VAD (Silero, via `sherpa-onnx-node`) closes it — or, for the
 * turn's last segment, when `voice_stop` flushes a trailing span that never
 * closed on silence. This is NOT the old streaming `voice_partial`: it never
 * revises a growing hypothesis. Each message is complete, final text for its
 * own span of audio, and the client appends it rather than replacing
 * anything. Zero or more arrive per turn, in order, ahead of the
 * turn-ending `voice_final`.
 *
 * Push-to-talk decodes every segment regardless of the wake word (the key
 * hold is already the deliberate gesture — see FR-TG2.12); `wake` reports
 * whether the wake word fired anywhere within this segment's span, which is
 * what the client routes on: false inserts as dictation, true resolves
 * against the action registry instead (FR-TG2.16).
 */
export interface VoiceSegmentEvent {
  t: 'voice_segment';
  transcript: string;
  wake: boolean;
}

/** Server → browser: the turn has fully ended — every segment for it
 * (including any flushed trailing span) has already been sent as
 * `voice_segment`. Carries no text of its own; it is purely a completion
 * signal so the client can stop the finalize-timeout clock and return to
 * idle. */
export interface VoiceFinalEvent {
  t: 'voice_final';
}

/** Server → browser: the recognizer failed to initialise or process audio. */
export interface VoiceErrorEvent {
  t: 'voice_error';
  message: string;
}

/**
 * Server → browser: the wake word was detected in the live audio stream.
 * Sent the moment the streaming KeywordSpotter fires, independently of
 * `voice_segment` — a turn can see a `voice_wake` with no `voice_segment`
 * ever following it (the utterance was addressed but resolution then found
 * nothing to decode into, or the VAD segment closed before decode finished).
 * This is what lets the client distinguish "it did not hear me" (no
 * `voice_wake` at all) from "it heard me but did not understand" (a
 * `voice_wake` with no matching action) per FR-TG2.15.
 */
export interface VoiceWakeEvent {
  t: 'voice_wake';
}

export type VoiceControlCmd = VoiceStartCmd | VoiceStopCmd;
export type VoiceEvent = VoiceSegmentEvent | VoiceFinalEvent | VoiceErrorEvent | VoiceWakeEvent;
