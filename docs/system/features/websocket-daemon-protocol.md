---
description: Daemon registration, request/response dispatch, FILE_CHANGE buffering, and browser broadcast over the /ws control channel.
order: 14
---

# WebSocket Daemon Protocol

The `/ws` control channel is the exclusive path between the server (`web/`) and the local client daemon (`client/`). The server never touches user repos or the local filesystem directly — every such operation is mediated by a typed message sent over this channel and resolved through a promise returned to the calling tRPC procedure or MCP tool.

## Architecture

`web/src/server/ws/server.ts` owns the server side: it creates a `WebSocketServer` (no-server mode, upgrade-routed in `web/server.ts`), handles all incoming messages in `handleMessage`, and exposes named dispatcher functions (`dispatchGitStatus`, `dispatchFileSearch`, `dispatchContainerUp`, etc.) that the rest of the server imports. All shared server state — the daemon socket reference, all 33 pending maps, the watch-path subscriptions, and the browser-listener set — lives in `AppState` from `web/src/server/trpc/context.ts` on `globalThis.__engy_app_state__`.

`client/src/ws/client.ts` owns the client side: `WsClient` manages the `/ws` socket lifecycle (connect, reconnect, ping/keepalive) and dispatches incoming server requests to the appropriate subsystem handler (`handleGitStatusRequest`, `handleContainerUpRequest`, etc.).

## Registration

When the daemon connects it immediately sends `REGISTER` carrying `os.homedir()` as `payload.homeDir`. The server's `handleRegister` stores the new socket in `state.daemon` and the home directory in `state.daemonHomeDir`, then force-sends a `WATCH_PATHS_SYNC` message carrying the current per-workspace union of UI-subscribed watch paths (sent even when empty, so a restarted daemon clears stale watchers). If a second daemon registers while one is already registered the old socket is replaced in `state.daemon` first, then terminated via `ws.terminate()` (not `ws.close()`) so no close-frame reaches it. The client-side closure guard `this.ws !== ws` in the `close` handler silently absorbs the resulting close event on the superseded socket.

On disconnect the `close` handler detects `state.daemon === ws`, sets both `state.daemon` and `state.daemonHomeDir` to `null`, and calls `rejectAllPending`, which drains the pending maps and rejects every in-flight promise with `Error('Daemon disconnected')`. It also clears the mod server states ([mods.md](mods.md)).

## Request/Response Dispatch

The generic `dispatchDaemonOp` function is the single implementation point for all server→daemon RPCs. It:

1. Rejects immediately with `Error('No daemon connected')` if `state.daemon` is `null` or `readyState !== OPEN`.
2. Allocates a `randomUUID()` `requestId` and guards against duplicate ids.
3. Inserts `{ resolve, reject }` into the appropriate typed pending map (e.g. `state.pendingGitStatus`).
4. Starts a `setTimeout` for the op's timeout; on expiry it deletes the pending entry and rejects with `Error('Daemon operation timed out after Xms')`.
5. Sends the typed JSON message to the daemon.

When the matching `*_RESPONSE` arrives, `resolvePendingResponse` finds the entry by `requestId`, deletes it, clears the timer, and either resolves with the extracted payload or rejects if `payload.error` is set.

Timeout constants are defined per operation class in `server.ts`:

| Class | Constant | Value |
|---|---|---|
| `VALIDATION_TIMEOUT_MS` | Path validation | 5 s |
| `FILE_SEARCH_TIMEOUT_MS` | File search | 10 s |
| `GIT_TIMEOUT_MS` | Git ops | 15 s |
| `DEVCONTAINER_GENERATE_TIMEOUT_MS` | Devcontainer config generate | 15 s |
| `EXECUTION_TIMEOUT_MS` | Execution start/stop | 300 s |
| `CONTAINER_TIMEOUT_MS` | Container up/down/status | 300 s |
| `REMOTE_FILE_TIMEOUT_MS` | Remote file pull/push | 30 s |
| `WORKTREE_MERGE_TIMEOUT_MS` | Worktree merge/add/remove | 60 s |
| `USAGE_SCAN_TIMEOUT_MS` | Claude usage transcript scan | 60 s |

Named dispatcher exports (`dispatchGitStatus`, `dispatchFileSearch`, `dispatchContainerUp`, `dispatchExecutionStart`, `dispatchWorktreeMerge`, `dispatchFsDelete`, `dispatchFsRename`, `dispatchUsageScan`, etc.) delegate to `dispatchDaemonOp` — routers and MCP tools import these and never construct raw WebSocket messages themselves.

## FILE_CHANGE and Watch Subscriptions

When the daemon detects a filesystem change it sends a `FILE_CHANGE` message (`{ workspaceSlug, path, eventType }`); `handleFileChange` in `server.ts` relays it straight to `broadcastFileChange` (see below). What the daemon watches is subscription-driven: browser surfaces send `WATCH_SUBSCRIBE` snapshots over `/ws/events` — each message carries that socket's full current set of absolute paths grouped by workspace (replace semantics). The server guards every path (absolute, no `..` segments, under the workspace's docs dir), stores per-socket snapshots in `state.watchSubscriptions`, and pushes the per-workspace union to the daemon as `WATCH_PATHS_SYNC` (`web/src/server/ws/watch-subscriptions.ts`) — debounced 300 ms, deduped against the last sent payload, force-sent on daemon `REGISTER`, and recomputed when a browser socket closes or errors.

## Browser Broadcast (`/ws/events`)

`web/src/server/ws/events-server.ts` creates a second `WebSocketServer` on `/ws/events`. On connection it adds the browser socket to `state.fileChangeListeners`; on close or error it removes it.

`web/src/server/ws/broadcast.ts` contains the broadcast infrastructure:

- `broadcastEvent(event)` iterates `state.fileChangeListeners` and calls `ws.send(msg)` for every socket whose `readyState === WebSocket.OPEN`. Closed or connecting sockets are silently skipped.
- Thirteen typed wrapper functions — `broadcastFileChange`, `broadcastTaskChange`, `broadcastQuestionChange`, `broadcastTerminalSessionsChange`, `broadcastMemoryChange`, `broadcastTerminalActivityChange`, `broadcastTerminalBranchChange`, `broadcastTerminalWorkersChange`, `broadcastPrChange`, `broadcastPrAttention`, `broadcastVoiceSpeak`, `broadcastCommentChange`, `broadcastUsageChange` — each construct their typed payload and call `broadcastEvent`. No caller uses `broadcastEvent` directly.

Broadcasts are fire-and-forget and must not be awaited.

## Client-Side Reliability (`WsClient`)

**Outbox.** `WsClient.send()` transmits immediately when `this.ws.readyState === WebSocket.OPEN`. If the socket is not open and the message type is one of `EXECUTION_STATUS_EVENT`, `EXECUTION_COMPLETE_EVENT`, or `CREATE_MEMORIES_EVENT`, the message is queued in `this.outbox` (capacity `OUTBOX_MAX = 100`). On overflow the outbox prefers evicting the oldest `EXECUTION_STATUS_EVENT` entry rather than a complete or memories event; if no status event is present the oldest entry of any type is dropped. On reconnect the `open` handler calls `flushOutbox()` which drains the queue in order before any new messages are sent.

**Reconnect with exponential backoff.** `computeBackoff(attempt)` computes `min(1000 × 2^attempt, 30_000)` with ±20 % jitter (`JITTER_FACTOR = 0.2`). `scheduleReconnect()` calls it, increments `this.attempt`, and schedules `createConnection()`. `close()` sets `intentionallyClosed = true` so no reconnect is scheduled. On reconnect the `open` handler resets `this.attempt` to 0, resends `REGISTER`, and calls `flushOutbox()`.

**Daemon secret per attempt.** The client calls `resolveDaemonSecret()` (`client/src/ws/daemon-handshake.ts`) each time it opens a socket, so both sockets read the secret at the moment they dial. It prefers `ENGY_DAEMON_SECRET` and falls back to `{ENGY_DIR}/daemon-secret`. The daemon and the server start together, thus the secret file can still be absent when the daemon builds its client; a value captured once would stay `undefined` and every reconnect would fail. Resolving per attempt also picks up a changed secret without a daemon restart.

**Ping/pong keepalive.** `startPing(which)` schedules an `setInterval` every `PING_INTERVAL_MS = 30_000 ms`. Each interval checks whether `Date.now() - this.lastPong[which]` exceeds `PING_INTERVAL_MS × PONG_DEADLINE_INTERVALS` (= 60 s). If the deadline is exceeded the socket is `terminate()`d to break half-open connections; otherwise `ws.ping()` is sent. `lastPong` is seeded to `Date.now()` on `startPing` so the first interval never false-positives.

## Requirements

| ID | Requirement (EARS) |
|----|--------------------|
| FR-WS-010 | WHEN the daemon sends `REGISTER`, the system SHALL store the socket as `state.daemon`, store `payload.homeDir` (or `null` if absent) as `state.daemonHomeDir`, and respond with a `WATCH_PATHS_SYNC` message containing the current per-workspace union of subscribed watch paths (sent even when the union is empty). |
| FR-WS-020 | WHEN a second daemon sends `REGISTER` while one is already registered, the system SHALL atomically replace `state.daemon` with the new socket before terminating the old socket via `ws.terminate()`, so the old socket receives no close-frame. |
| FR-WS-030 | WHEN the registered daemon's socket closes, the system SHALL set `state.daemon` and `state.daemonHomeDir` to `null` and reject every in-flight pending-map promise with `Error('Daemon disconnected')`, and SHALL clear the mod server states. |
| FR-WS-040 | WHEN a daemon operation is dispatched, the system SHALL assign a `randomUUID` `requestId`, record `{ resolve, reject }` in the typed pending map, and start a per-class timeout timer before sending the request to the daemon. |
| FR-WS-050 | WHEN a `*_RESPONSE` message arrives with a known `requestId`, the system SHALL remove the pending-map entry, cancel the timeout, and resolve the promise; IF `payload.error` is set, THEN the system SHALL reject the promise instead. |
| FR-WS-060 | IF `state.daemon` is `null` or its `readyState` is not `OPEN`, THEN the system SHALL immediately reject the dispatch promise with `Error('No daemon connected')` without inserting into the pending map. |
| FR-WS-070 | IF no `*_RESPONSE` arrives before the operation's timeout elapses, THEN the system SHALL remove the pending-map entry and reject the promise with a timed-out error. The error message varies by dispatcher: `dispatchDaemonOp`-based operations use `'Daemon operation timed out after Xms'`; `dispatchValidation` uses `'Validation timed out after Xms'`; `dispatchFileSearch` uses `'File search timed out after Xms'`. |
| FR-WS-080 | IF a `dispatchDaemonOp` call uses a `requestId` that already exists in the pending map, THEN the system SHALL reject the dispatch promise with `Error('Duplicate requestId: …')` without sending to the daemon. |
| FR-WS-100 | WHEN a browser connects to `/ws/events`, the system SHALL add its socket to `state.fileChangeListeners` and remove it on close or error. |
| FR-WS-110 | WHEN `broadcastEvent` is called, the system SHALL send the serialised event to every socket in `state.fileChangeListeners` whose `readyState === WebSocket.OPEN`, silently skipping all others. |
| FR-WS-120 | WHEN `WsClient.send()` is called with a message of type `EXECUTION_STATUS_EVENT`, `EXECUTION_COMPLETE_EVENT`, or `CREATE_MEMORIES_EVENT` and the socket is not `OPEN` or has not yet received `DAEMON_ACCEPT`, the system SHALL enqueue the message in the outbox, evict the oldest `EXECUTION_STATUS_EVENT` entry on overflow before falling back to evicting the oldest entry of any type, and flush the outbox in order once the next handshake is accepted. Before `DAEMON_ACCEPT`, other control frames and all terminal relay frames SHALL be dropped. |
| FR-WS-130 | WHEN the `/ws` socket closes unintentionally, the system SHALL schedule reconnection after a delay of `min(1000 × 2^attempt, 30_000) ms` with ±20 % jitter, resend `REGISTER` on reconnect, and suppress reconnection IF `intentionallyClosed` is `true`. |
| FR-WS-140 | WHILE the `/ws` socket is `OPEN`, the system SHALL send a ping every `30 s` and terminate the socket via `ws.terminate()` IF no pong has been received for 60 s (two ping intervals' worth of time) since the last pong. |
| FR-WS-190 | WHEN a `WATCH_SUBSCRIBE` message arrives on `/ws/events`, the system SHALL replace that socket's stored subscription snapshot with the message's full path set, silently dropping paths that are not absolute, contain a `..` segment, lie outside the workspace's docs dir, or reference an unknown workspace slug. |
| FR-WS-200 | WHEN the per-workspace union of watch subscriptions changes (message received or socket closed), the system SHALL send the daemon a `WATCH_PATHS_SYNC` with the new union, debounced 300 ms and skipped when identical to the last sent payload; a force send (daemon `REGISTER`) SHALL bypass the dedup. |
| FR-WS-210 | WHEN the daemon receives `USAGE_SCAN_REQUEST` with `knownFiles` and `sealedDates`, the system SHALL scan the Claude transcript tree under its own home directory and respond with `USAGE_SCAN_RESPONSE` containing `{ requestId, sessions, files, newlySealedDates, reducerVersion }` on success or `{ requestId, error }` on failure. The response SHALL carry rollups only: no transcript line, content block or file body SHALL cross the channel. |
| FR-WS-220 | WHERE `GIT_WORKTREE_LIST_REQUEST` carries `resolvePath`, the daemon SHALL answer `GIT_WORKTREE_LIST_RESPONSE` with `resolvedPath`, the git top level of that path with symlinks resolved, so the server can compare a stored path with the entry paths that git prints; WHEN the request has no `resolvePath`, the response SHALL carry no `resolvedPath`. |
| FR-WS-230 | WHEN a WebSocket upgrade for `/ws` or `/ws/terminal-relay` arrives, the system SHALL accept it only IF the peer address is loopback or the configured bind address. IF `ENGY_DAEMON_REMOTE=1` is set, the system SHALL accept any peer address. In all other conditions the system SHALL reject the upgrade with `403` before it creates a socket. |
| FR-WS-240 | WHEN a WebSocket upgrade for `/ws/terminal` or `/ws/events` arrives without an `Origin` header, the system SHALL reject the upgrade with `403` before creating a socket. |
| FR-WS-250 | WHEN the daemon opens `/ws` or `/ws/terminal-relay`, the system SHALL resolve the daemon secret again for that attempt (`ENGY_DAEMON_SECRET`, else `{ENGY_DIR}/daemon-secret`), and SHALL NOT open the socket, and SHALL log that it waits and retries, IF no secret is resolved. The daemon SHALL NOT send the master token on these sockets; it offers the `engy-daemon` subprotocol. |
| FR-WS-260 | IF `ENGY_AUTH_TOKEN` is set to fewer than 16 characters in token mode, THEN the system SHALL refuse to start. |
| FR-WS-270 | IF a `GIT_DELETE_REFS`, `GIT_RESET_HARD`, `GIT_REMOTE_URL`, `GIT_BRANCH`, `CONTAINER_UP` (devcontainer), `CONTAINER_DOWN`, `CONTAINER_STATUS` or `DEVCONTAINER_CONFIG_GENERATE` request names a local path outside the allowed daemon roots, THEN the daemon SHALL answer with a `Path is outside allowed workspace roots` error and SHALL NOT act on the path. |
| FR-WS-280 | IF a gated HTTP request or WebSocket upgrade carries `Sec-Fetch-Site: cross-site` or `same-site` and its Origin is not in `ENGY_ALLOWED_ORIGINS`, THEN the system SHALL refuse it in every auth mode, also when the request has no `Origin` header. |
| FR-WS-290 | WHEN `ENGY_AUTH_MODE` is unset, the system SHALL use token mode on every bind host, loopback included, and SHALL accept `none` only when `ENGY_AUTH_MODE=none` is set on a loopback bind. |
| FR-WS-300 | WHERE the server runs in token mode, the system SHALL derive an agent token per terminal session as HMAC-SHA256(master token, sessionId), SHALL send it to the daemon in the `spawn` frame (including a respawn), and SHALL accept it only on `/mcp/<sessionId>` and `/hooks/<sessionId>` for that same session id and only while that session is live; every other gated surface SHALL accept the master token only. |
| FR-WS-510 | WHEN the daemon receives a terminal `spawn` frame for a host session (no `containerWorkspaceFolder` and no `coderWorkspace`) or a `cwd` frame, the system SHALL ignore it unless `workingDir` is inside the allowed roots after symlinks are resolved; frames of one relay socket SHALL be handled in arrival order. |
| FR-WS-520 | WHEN the daemon handles `CONTAINER_UP_REQUEST` or `DEVCONTAINER_CONFIG_GENERATE_REQUEST` outside Coder mode, the system SHALL refuse the request unless every entry of `repos` is inside the allowed roots. |
| FR-WS-530 | WHEN the daemon starts with an `ENGY_SERVER_URL` that is plain `http://` or `ws://` and neither a loopback host nor an address of one of this machine's own network interfaces, or is not a valid http(s) URL, the system SHALL throw a startup error that says to use `https://`, and SHALL NOT send the daemon secret. |
| FR-WS-540 | The system SHALL read the auth token only from the `x-engy-token` header or the `engy-token.<token>` WebSocket subprotocol, and SHALL ignore a `?token=` query parameter on every gated request. |
| FR-WS-550 | IF `AUTH_SECRET` is set to fewer than 32 characters while password login is on, THEN the system SHALL refuse to start and name the minimum length. |
| FR-WS-570 | WHEN the daemon receives a terminal `spawn` or `cwd` frame with a `containerWorkspaceFolder`, the system SHALL ignore it unless that value is an absolute path inside the allowed roots after symlinks are resolved. |
| FR-WS-580 | WHEN the allowed roots have not arrived within the wait limit, the daemon SHALL stop waiting for them on later terminal frames and check those frames against the roots it has. |
| FR-WS-590 | The daemon SHALL resolve `ENGY_DIR` in one place (a leading `~` expanded, then made absolute) and use that value for its pid file, auth token, allowed roots and generated devcontainer config. |
| FR-WS-1050 | WHEN a browser request to the server (tRPC or an `authFetch` call) returns `401`, the web app SHALL show a full-page notice that says this browser has no valid Engy token and how to fix it (open the printed `/?token=<token>` link once; the token is in `{ENGY_DIR}/auth-token`), and SHALL add a link to `/login` WHERE password login is on. |
| FR-WS-1550 | WHEN the account password changes through the `ENGY_LOGIN_PASSWORD` override at start, the system SHALL replace the master token in `{ENGY_DIR}/auth-token` with a new random token and use it from then on, so a token a signed-in browser fetched earlier stops working; WHEN `ENGY_AUTH_TOKEN` pins the token, the system SHALL keep it and log a warning instead. Agent tokens derive from the master token and change with it. |
| FR-WS-1560 | WHEN a peer opens `/ws` or `/ws/terminal-relay`, the server SHALL send `DAEMON_CHALLENGE` with a fresh 32-byte nonce, and SHALL accept the peer as the daemon or relay only after `DAEMON_PROOF` carries HMAC-SHA256(daemon secret, `daemon:` + serverNonce + `:` + clientNonce), checked in constant time, and SHALL then send `DAEMON_ACCEPT` with HMAC-SHA256(secret, `server:` + clientNonce + `:` + serverNonce); the daemon SHALL send `REGISTER` or any other frame only after it verified that proof, and SHALL close the socket IF the proof is wrong. The secret SHALL NOT cross the wire. |
| FR-WS-1561 | IF a peer on `/ws` or `/ws/terminal-relay` sends another frame first, sends a wrong proof, sends a handshake frame over 4 KiB, or does not finish the handshake within 10 seconds, THEN the server SHALL terminate the socket, and SHALL NOT replace the live daemon or the live terminal relay or change their state. The server SHALL keep an error listener on the socket after a failed handshake, so a malformed frame cannot crash it, and SHALL terminate any unauthenticated socket beyond 4 pending ones per endpoint. |
| FR-WS-1570 | The server SHALL set a maximum frame size on every WebSocket endpoint (daemon `/ws` 64 MiB, `/ws/terminal-relay` 16 MiB, `/ws/terminal` and `/ws/voice` 1 MiB, `/ws/events` 64 KiB) and close a socket that sends a larger frame; `POST /api/terminal/sessions/group` SHALL answer `413` for a body over 1,000,000 bytes. |
| FR-WS-1580 | The server SHALL answer `403` to every HTTP request and every WebSocket upgrade whose `Host` header is not loopback, the bind host or an `ENGY_ALLOWED_ORIGINS` entry (except `/mcp` and `/hooks`, which run their own Host check), before any auth or routing. |
| FR-WS-1590 | IF an upgrade on `/ws` or `/ws/terminal-relay` offers the `engy-daemon` subprotocol and carries an `Origin` header, THEN the server SHALL answer `403` before the upgrade, because the daemon sends no `Origin` and a web page must not reach the daemon handshake. |
| FR-WS-1600 | WHILE the auth mode is `token`, the system SHALL accept the `Host` header `host.docker.internal` (any port) on `/mcp/<sessionId>` and `/hooks/<sessionId>`, so a devcontainer agent can reach them with its agent token, and SHALL refuse that Host on every other surface. |
| FR-WS-1610 | WHEN the server opens its database, the system SHALL set `{ENGY_DIR}` to mode `0700` and the database files to mode `0600`, including on an install whose directory already exists, so other users on the machine cannot read workspace docs or the database. |

## Sources

No prior knowledge found.
