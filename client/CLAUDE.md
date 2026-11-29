# Client Package

Local Node.js daemon. Connects to the web server via WebSocket and handles everything the server can't (or shouldn't) do directly: path validation, file watching, git operations, terminal PTYs, devcontainer/coder management, agent process spawning.

See root `AGENTS.md` for monorepo commands.

## Orientation

- `src/index.ts` — entry point; orchestrates all subsystems and graceful shutdown (SIGINT/SIGTERM).
- `src/ws/client.ts` — WebSocket client. Two connections (see below). Auto-reconnect with exponential backoff (1s → 30s max, 20% jitter). Routes incoming messages to the right subsystem handler.
- `src/watcher.ts` — chokidar watcher over the per-workspace path sets delivered by `WATCH_PATHS_SYNC` (UI-subscribed files/dirs; dot-segments and `node_modules` beneath subscribed dirs ignored; empty set = nothing watched). Emits `FILE_CHANGE`.
- `src/git/` — git ops via `simple-git` + `execFile`. Git-first file search (`git ls-files`, fallback to recursive traversal max depth 10 with no name filtering — dotfiles and `node_modules`/build dirs are surfaced). `DIR_LIST_REQUEST` (single-level, used by the Code tab tree) likewise returns every readable entry unfiltered.
- `src/terminal/` — PTY spawning and suspend/resume lifecycle. See `src/terminal/CLAUDE.md` for wire format and security rules.
- `src/container/` — devcontainer + coder workspace lifecycle, devcontainer config generation. Handles `CONTAINER_UP/DOWN/STATUS_*` and `DEVCONTAINER_CONFIG_GENERATE_*` requests.
- `src/runner/` — agent process spawner (Claude Code CLI invocations). Handles `EXECUTION_START/STOP_*` and emits `EXECUTION_STATUS_EVENT` / `EXECUTION_COMPLETE_EVENT`.

## Path containment

`WsClient.isDaemonPathAllowed` is the last line of defence. A path is allowed when it is inside a synced root (`WORKSPACE_ROOTS_SYNC` repos and docs dirs, plus `ENGY_DIR`) both as text and after `realpath` of the path (nearest existing parent for new files) and of each root. Rules for handlers:

- Every request that carries a host path calls `assertDaemonRootAllowed` (or `isDaemonPathAllowed`) before it acts. For file ops, check the full path (`resolveAndValidatePath(repoDir, filePath)`), not only `repoDir`.
- Writes (`FILE_WRITE`, `FS_RENAME`, `FS_DELETE`, `CREATE_DIR`) also go through `assertNoGitSegment`; a `.git` path is never written. Delete and rename use `asEntry` so a symlink is acted on, not followed.
- `FILE_WRITE` and `CREATE_DIR` use `writeFileGuarded` / `mkdirGuarded`, and working-tree `FILE_READ` and `FILE_READ_IMAGE` use `readFileGuarded` / `readBytesGuarded` (`path-guard.ts`): check the resolved parent, write a temp file with `O_NOFOLLOW` and rename it, then check again. On Linux both helpers pin the parent with an `O_DIRECTORY|O_NOFOLLOW` descriptor, check `/proc/self/fd/<fd>`, and create and rename through that path, so a parent swap after the check cannot redirect the write. Elsewhere Node has no `openat`: the race is narrowed, a swap between the check and the rename can still win, and the second check removes the file but cannot undo the write. A symlink at the target is resolved and checked, and the write goes to the link's target.
- Terminal `spawn` and `cwd` frames are checked in `client.ts` on the host (not for container or Coder sessions). Terminal commands run in order through `terminalQueue`.
- The daemon refuses to start against a plain `http://` or `ws://` server URL that is neither loopback nor an address of one of this machine's own interfaces (`path-guard.ts`).
- `resolveEngyDir()` (`src/engy-dir.ts`) is the one place that resolves `ENGY_DIR`; use it, never read `process.env.ENGY_DIR` directly.

## Git hooks and config

Every git command the daemon starts goes through `localGitRunner` or `safeSimpleGit` (`src/git/index.ts`). Both set `core.fsmonitor=false`, `core.hooksPath=/dev/null` (and `protocol.ext.allow=never` on the runner), so hooks in a repo's `.git/hooks` do not run on operations the daemon performs itself (`worktree add`, `merge`, `fetch`, `reset --hard`). This is a decision: a sandboxed agent can write `.git/hooks`, and the daemon must not run them on the host. `core.sshCommand` and `credential.helper` are not overridden because users rely on them; the devcontainer mounts `.git/config` and `.git/hooks` read-only to cover that path. Do not add direct `execFile('git', ...)` calls.

## WebSocket connections

Two separate sockets to the server, both auto-reconnecting independently:

1. **`/ws`** — control channel. Server requests (validation, file search, git, container, execution) plus daemon-initiated `FILE_CHANGE` and `WORKSPACES_SYNC` traffic.
2. **`/ws/terminal-relay`** — raw terminal I/O. The server relays bytes between this and browser `/ws/terminal` sockets.

Both sockets open with the `engy-daemon` subprotocol and no master token. `src/ws/daemon-handshake.ts` answers the server's `DAEMON_CHALLENGE` with an HMAC proof and verifies the server's `DAEMON_ACCEPT`; the daemon sends `REGISTER`, pings and every other frame only after that, and closes the socket if the server cannot prove the secret. The secret comes from `ENGY_DAEMON_SECRET` or `{ENGY_DIR}/daemon-secret`, read on every attempt; without it the daemon logs and retries. Fake servers in tests use `HandshakingWebSocketServer` (`src/ws/handshake-test-server.ts`).

Protocol catalog lives in `common/CLAUDE.md` (~60 message types in `@engy/common/src/ws/protocol.ts`).

## Testing

Tests colocated (`module.ts` → `module.test.ts`). Coverage threshold 90/85/90/90 across `src/**`, excluding `src/index.ts`.

Patterns:
- **Git tests** use real temporary git repos — no mocks.
- **Terminal tests** mock `node-pty`; assert on spawn args and the sequence of outgoing wire messages.
- **WS tests** use real `WebSocketServer` instances on ephemeral ports with local `waitForConnection`/`waitForMessage` Promise helpers.
- **Watcher tests** use real temp directories in polling mode.
