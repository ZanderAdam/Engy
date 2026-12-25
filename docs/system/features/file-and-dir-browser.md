---
description: Daemon-proxied user-repo file access and server-local engy-dir file operations.
order: 12
---

# File and Directory Browser

Engy exposes two distinct surfaces for file operations. They share no implementation but are unified in the browser UI.

**Daemon-proxied surface** (`file` router — `web/src/server/trpc/routers/file.ts`) handles everything that touches a user-owned repository. The server never calls `fs` directly on user repos; every operation is forwarded to the client daemon over the `/ws` WebSocket channel using the pending-map dispatch pattern (`dispatchDirList`, `dispatchFileRead`, `dispatchFileWrite`, `dispatchCreateDir`, `dispatchFsDelete`, `dispatchFsRename`, `dispatchValidation`, `dispatchFileSearch` in `web/src/server/ws/server.ts`). The daemon processes the request locally and returns a response that resolves the pending promise. If no daemon is connected at call time the dispatcher rejects immediately with `'No daemon connected'`, which the router surfaces as `PRECONDITION_FAILED`.

**Server-local surface** (`dir` router — `web/src/server/trpc/routers/dir.ts`) handles the engy-owned directories (`system/`, `docs/`, `memory/`, `projects/`, `specs/`) directly via `node:fs`. It enforces two security invariants on every path parameter: absolute paths are rejected with `BAD_REQUEST`; `..`-escaping paths are rejected with `BAD_REQUEST "Path traversal detected"`. Both checks live in the `validatePath` helper at `dir.ts:48`. The `file` router applies a parallel guard (`resolveContainedDirPath` at `file.ts:21`) to the `createDir` mutation; traversal detection on daemon-side delete and rename is delegated to the daemon itself.

**File-type gating** on the server-local surface is handled by `isTextPath` and `isImagePath` from `web/src/lib/file-types.ts`. Text reads and writes accept any extension in the `TEXT_EXTENSIONS` set plus extensionless files; image reads accept the eight MIME types in `IMAGE_MIME`. Binary files that match neither classification are rejected.

**Search** against user repos (`dir.searchRepoFiles` / `dispatchFileSearch`) uses a `SEARCH_FILES_REQUEST` message with a 10-second timeout (`FILE_SEARCH_TIMEOUT_MS = 10_000` in `ws/server.ts`). The daemon fulfils the search using glob and `git ls-files`.

**Live change notifications** are subscription-driven. Browser surfaces that consume `FILE_CHANGE` events (open doc dock tabs via `useWatchPaths` in `web/src/contexts/events-context.tsx`, and the task pages' `plans/` directories) declare the absolute paths they display; the server unions them per workspace (`web/src/server/ws/watch-subscriptions.ts`) and syncs the union to the daemon as `WATCH_PATHS_SYNC`. The daemon's `SpecWatcher` (`client/src/watcher.ts`, chokidar polling at 1-second intervals to avoid macOS libuv/PTY interference) watches exactly those paths — files or directories — pruning dot-segments and `node_modules` beneath subscribed directories, and watches nothing when no surface is open. On `add`, `change`, or `unlink` it sends `FILE_CHANGE` to the server; `adddir`/`unlinkdir` are silently dropped by `mapEventType`. The server's `handleFileChange` relays the event to `broadcastFileChange` (`web/src/server/ws/broadcast.ts`), which sends it to every WebSocket in `state.fileChangeListeners` whose `readyState === OPEN`. Browser clients connect to `/ws/events` (`web/src/server/ws/events-server.ts`), which registers and deregisters sockets on connection and close. Events missed while a watcher is (re)created are covered by fresh-on-mount queries and the editor's manual "Reload from disk" button.

**Reindex on write/delete** — the `dir.write` and `dir.deleteFile` procedures call `reindexCollection` (`dir.ts:38`) after a successful operation when a `workspaceSlug` is supplied. `detectCollection` maps the `dirPath` to one of `system | docs | projects | memory`; if matched, `updateAndEmbed` is called best-effort — failures are logged and never surfaced to the caller.

**Directory listing variants** — the `dir.list` procedure returns only `.md` files and subdirectories that contain at least one `.md` file within `MAX_DEPTH = 5` levels, skipping hidden (`.`-prefixed) entries. `dir.listFiles` uses `collectMarkdownFilesAndDirs` to return all file types with `{ path, mtime }` metadata, also skipping hidden entries and silently ignoring unreadable subdirs. `dir.home` returns `os.homedir()` directly; `file.home` requires a connected daemon whose `daemonHomeDir` has been set on registration.

## Requirements

| ID | Requirement (EARS) |
|----|--------------------|
| FR-FILES-010 | IF no daemon is connected, THEN the system SHALL reject calls to `file.home` and `file.validatePaths` with a `PRECONDITION_FAILED` error; other `file` router calls (`listDir`, `read`, `write`, `createDir`, `deleteEntry`, `renameEntry`) delegate to `dispatchDaemonOp` which rejects with a raw `Error('No daemon connected')` (not wrapped as `PRECONDITION_FAILED`). |
| FR-FILES-020 | WHEN `file.home` is called with a connected daemon whose `daemonHomeDir` is null, the system SHALL throw `PRECONDITION_FAILED` indicating the daemon did not report a home directory. |
| FR-FILES-030 | WHEN `file.home` is called with a connected daemon whose `daemonHomeDir` is set, the system SHALL return `{ path }` containing that home directory path. |
| FR-FILES-040 | WHEN `file.validatePaths` is called, the system SHALL send a `VALIDATE_PATHS_REQUEST` to the daemon and return `{ results }` containing a per-path `{ path, exists }` map on success. |
| FR-FILES-050 | WHEN `file.listDir` is called and the daemon reports ENOENT or "not found", the system SHALL throw `NOT_FOUND`. |
| FR-FILES-060 | IF `file.createDir` receives an absolute `relPath`, THEN the system SHALL throw `BAD_REQUEST` "Absolute paths not allowed" before dispatching to the daemon. |
| FR-FILES-070 | IF `file.createDir` receives a `..`-escaping `relPath`, THEN the system SHALL throw `BAD_REQUEST` "Path traversal detected" before dispatching to the daemon. |
| FR-FILES-080 | WHEN `file.createDir` dispatches to the daemon and the daemon returns a failure result, the system SHALL throw `BAD_REQUEST` with the daemon's error message. |
| FR-FILES-090 | WHEN `dir.list` is called on a valid directory, the system SHALL return only `.md` files and subdirectories containing at least one `.md` file within five levels, excluding hidden entries, with both lists sorted alphabetically. |
| FR-FILES-100 | IF `dir.list`, `dir.listFiles`, or `dir.read` is called with a path that does not exist, THEN the system SHALL throw `NOT_FOUND`. |
| FR-FILES-110 | IF `dir.read` or `dir.write` is called with a file path whose extension is not in the text-readable set (as determined by `isTextPath`), THEN the system SHALL throw `BAD_REQUEST`. |
| FR-FILES-120 | IF `dir.read` is called on a file whose size exceeds 2 000 000 bytes, THEN the system SHALL throw `BAD_REQUEST` indicating the file is too large to preview. |
| FR-FILES-130 | WHEN `dir.read` is called on a valid text file within the directory bounds, the system SHALL return `{ content }` as a UTF-8 string. |
| FR-FILES-140 | IF `dir.readImage` is called with a path whose extension is not a supported image type (as determined by `isImagePath`), THEN the system SHALL throw `BAD_REQUEST`. |
| FR-FILES-150 | WHEN `dir.readImage` is called on a valid image file, the system SHALL return `{ dataUri }` as a base64 data URI. |
| FR-FILES-160 | WHEN `dir.write` succeeds and a `workspaceSlug` is supplied, the system SHALL trigger a best-effort reindex of the matching knowledge collection (`system`, `docs`, `projects`, or `memory`) without failing the write on reindex error. |
| FR-FILES-170 | IF `dir.renameFile` or `dir.renameDir` targets a path that already exists, THEN the system SHALL throw `CONFLICT`. |
| FR-FILES-180 | WHEN `dir.searchRepoFiles` is called with a connected daemon, the system SHALL send a `SEARCH_FILES_REQUEST` and resolve with `{ results }` from the daemon; IF no response arrives within 10 000 ms, THEN the system SHALL reject with a timeout error. |
| FR-FILES-190 | WHEN the daemon's `SpecWatcher` detects an `add`, `change`, or `unlink` event on a subscribed path (or beneath a subscribed directory, excluding dot-segments and `node_modules`), the system SHALL send a `FILE_CHANGE` WebSocket message containing `{ workspaceSlug, path, eventType }` to the server; paths absent from the latest `WATCH_PATHS_SYNC` (including workspaces with empty path sets) SHALL emit nothing. |
| FR-FILES-200 | WHEN the server receives a `FILE_CHANGE` message from the daemon, the system SHALL broadcast a `FILE_CHANGE` event to all open `/ws/events` browser connections. (Subscription aggregation is specified in the websocket-daemon-protocol area as FR-WS-190/FR-WS-200.) |
| FR-FILES-210 | IF `file.readImage` is called with a path whose extension is not a supported image type (as determined by `imageMimeType`), THEN the system SHALL throw `BAD_REQUEST` before contacting the daemon. |
| FR-FILES-220 | IF `file.readImage` is called for a supported image while no daemon is connected, THEN the system SHALL throw `PRECONDITION_FAILED`. |
| FR-FILES-230 | WHEN `file.readImage` is called for a supported image with a connected daemon, the system SHALL dispatch a `FILE_READ_IMAGE_REQUEST` (reading from the working tree or a git `ref`, via `worktreePath`/`coderWorkspace` when supplied) and return `{ dataUri }` as a `data:<mime>;base64,<bytes>` URI built from the daemon's base64 payload. |
| FR-FILES-240 | WHEN `file.read` is called with `allowMissing` and the daemon reports ENOENT or "not found", the system SHALL resolve with `null`; WHEN `allowMissing` is not set, the system SHALL reject with the daemon error. |
| FR-FILES-250 | IF `dir.write` is called with `createOnly` and the target file already exists, THEN the system SHALL throw `CONFLICT` and leave the existing file unchanged. |
| FR-FILES-260 | IF `file.validatePaths` is called with more than 64 paths, THEN the system SHALL reject the call before it reaches the daemon. |
| FR-FILES-470 | WHEN the daemon handles `FILE_READ`, `FILE_READ_IMAGE`, `DIR_LIST`, `FILE_WRITE`, `FS_DELETE`, `FS_RENAME`, `CREATE_DIR`, `GLOB_FILES`, `SEARCH_FILES` or `FILE_READ_RANGE`, the system SHALL resolve symlinks in the target path (the nearest existing parent when the target does not exist) and in each allowed root, and refuse the request when the resolved target is outside every resolved root; `FS_DELETE` and `FS_RENAME` SHALL NOT follow a symlink in the last path segment. |
| FR-FILES-480 | WHEN a `FILE_WRITE`, `FS_RENAME` (source or target), `FS_DELETE` or `CREATE_DIR` request names a path with a `.git` segment, either as given or after symlinks are resolved, the daemon SHALL refuse it with an error. |
| FR-FILES-490 | WHEN the daemon handles `FILE_READ` with `tailBytes` and a `ref`, the system SHALL apply the same symlink-resolved root check to the full path as for a working-tree read, because the tail is read from the working tree. |
| FR-FILES-500 | WHEN the daemon handles `CREATE_DIR`, the system SHALL apply the same `.git` check after symlinks are resolved as for `FILE_WRITE`, and refuse a path that reaches a `.git` directory through a symlink. |
| FR-FILES-510 | WHEN the daemon handles `FILE_WRITE` or `CREATE_DIR`, the system SHALL check the symlink-resolved parent directory against the allowed roots and, on Linux, pin it with an `O_DIRECTORY` and `O_NOFOLLOW` descriptor, check that descriptor and create files and directories through it. `FILE_WRITE` SHALL write through a temporary file with a random name opened with `O_EXCL` and `O_NOFOLLOW`, keep the mode of an existing file, rename it onto the target, and remove the temporary file on failure. WHEN the target is a symlink, the system SHALL check the link's resolved path against the allowed roots, refuse a link that points outside them, and write to the link's target so the link stays. Where no descriptor pinning exists, the system SHALL check the parent again afterwards and remove the file when the parent moved outside the roots. |
| FR-FILES-520 | WHEN the daemon handles a working-tree `FILE_READ` or `FILE_READ_IMAGE` on Linux, the system SHALL open the file first and refuse it when the resolved path of the open descriptor is outside the allowed roots. |

## Sources

No prior knowledge found.
