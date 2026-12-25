---
description: PTY session lifecycle — spawn, suspend/resume, multi-attach, kill, expiry, activity tracking, and daemon-sync across reconnects.
order: 7
---

# Terminal Relay

Engy provides persistent, multiplexed terminal sessions that survive browser
disconnects and daemon reconnects. The relay spans two WebSocket endpoints and
two packages: the server side in `web/src/server/ws/terminal-server.ts`
(`createTerminalWebSocketServer` for `/ws/terminal`, `createTerminalRelayWebSocketServer`
for `/ws/terminal-relay`) and the daemon side in `client/src/terminal/manager.ts`
(`TerminalManager`) and `client/src/terminal/session-manager.ts` (`SessionManager`).

## Architecture

Browser xterm panes connect to `/ws/terminal` with `sessionId`, `workingDir`,
`cols`, `rows`, `scopeType`, and `scopeLabel` as URL query parameters. The server
relays those connections through `/ws/terminal-relay` to the daemon, which owns
the actual PTY processes. The two-layer design allows the server to run remotely
while PTYs live on the developer's machine.

Server state is held in `AppState` (defined in `web/src/server/trpc/context.ts`):

- `terminalSessions: Map<sessionId, Set<WebSocket>>` — all browser sockets
  currently attached to a session (supports multi-attach).
- `terminalSessionMeta: Map<sessionId, TerminalSessionMeta>` — spawn parameters
  and activity state, kept alive across browser disconnects so sessions can be
  respawned when the daemon reconnects. A `dormant` marker records that the PTY
  died with the daemon while nobody was attached.
- `terminalDaemon: WebSocket | null` — the single relay socket to the daemon.
- `pendingReconnects: Map<sessionId, Set<WebSocket>>` — tracks which specific
  browser sockets requested a reconnect, so the snapshot resync is directed only
  to them and not to every already-attached browser.
- `spawningSessions: Map<sessionId, Promise<void>>` — in-flight spawn gates that
  serialise concurrent connections for the same `sessionId`.
- `daemonTerminalSessions: { synced, ids, syncWaiters }` — the alive session ids
  the daemon last reported via `{ t: 'sync' }` (maintained on spawn/exit/kill),
  whether a sync has been received on the current relay connection, and browser
  connections waiting for that sync before classifying.

`terminalSessionMeta` is additionally mirrored to the `terminal_sessions`
SQLite table (`web/src/server/ws/terminal-session-store.ts`): written through
on every meta mutation (spawn, adoption, groupKey update, resize, activity),
deleted on exit/kill/sync-purge, and restored into the map at server boot
(`loadPersistedTerminalSessions` in `web/server.ts`). Persistence is
best-effort — DB failures are logged and never interrupt the relay.

The daemon side tracks sessions via `SessionManager` (a typed `Map` wrapper with
a 5-minute expiry constant `SESSION_EXPIRY_MS` and a 30-second cleanup interval
`CLEANUP_INTERVAL_MS`, both in `session-manager.ts`). Every session feeds its raw
PTY output into a per-session `@xterm/headless` terminal (10,000-line scrollback,
sized with the PTY) whose serialized state — via `@xterm/addon-serialize` — is
the replay source for reconnecting browsers. Raw chunk history is never replayed:
TUI repaint frames are cursor-relative and only render correctly against the
live screen they were emitted into.

## Session lifecycle

**Spawn.** On a fresh browser connection the server sends `{ t: 'spawn', sessionId,
workingDir, cols, rows, scopeType, scopeLabel }` to the daemon. Spawn parameters
are persisted to `terminalSessionMeta` only after the message is sent — this
prevents a second concurrent connection from routing through the reconnect path
before the daemon has processed the spawn. If a `workspaceSlug` is provided
and the workspace has `containerEnabled`, `maybeStartContainer` runs first:
it starts the devcontainer via `dispatchContainerUp` or sets `coderWorkspace`
for Coder execution, streaming progress lines as terminal output until the
container is ready. The daemon passes a spawn `command` to the shell as an argument and never types it into the PTY. The script is the command, then a `printf` of the agent end marker, then `exec` of a fresh shell, each on its own line: `$SHELL -i -c` locally, `bash -i -c` after `cd` in a devcontainer, and `bash -c` after `cd` in a Coder workspace. The reason: a shell startup prompt such as oh-my-zsh's update question reads typed bytes and drops the first character.

**Suspend / resume.** The daemon self-suspends active sessions when its own
`/ws/terminal-relay` connection to the server drops: the `ws.on('close')` handler
in `client/src/ws/client.ts` calls `TerminalManager.suspend()` for every active
session (sets `session.state = 'suspended'` and records `suspendedAt`). On the
server side, when the last browser socket for a session closes, the server simply
removes that browser WS from the session set and retains `terminalSessionMeta`
— no suspend message is sent to the daemon. PTY output continues to be written
into the headless terminal but is not forwarded. When a browser reconnects (or a second browser attaches to
a live session), the server sends `{ t: 'reconnect', sessionId, cols, rows }`,
carrying the last known size so the daemon can size the PTY and its screen
mirror to the geometry the reattaching browser renders at before serializing.
The daemon flushes the headless terminal's write queue and replies with
`{ t: 'reconnected', sessionId, snapshot, cols, rows }` — the serialized screen
plus scrollback, and the size it was serialized at; the server delivers this resync exclusively to the browsers tracked
in `pendingReconnects` (followed by the session's stored title, `agentTitle` else `lastTitle`, since the
snapshot carries no OSC title), not to all attached browsers. The browser sizes
its xterm to the snapshot's `cols`/`rows`, resets it, and writes the snapshot in
place of whatever it had; it then re-fits the pane, so a size gap reaches the
PTY as a resize and the program repaints.

**Wake probing.** The browser's `ReconnectingSocket` listens for
`visibilitychange`/`online`. On wake with an OPEN socket it does not blindly
force-reconnect: it sends `{ t: 'ping' }`, which the server answers directly with
`{ t: 'pong' }` (never forwarded to the daemon), and only if no pong arrives
within 3 seconds is the socket treated as a post-sleep zombie and
force-reconnected. Ordinary tab switches therefore keep the socket — and the
xterm's accumulated scrollback — intact.

**Multi-attach.** Multiple browsers can attach to the same session simultaneously.
The `terminalSessions` map stores a `Set<WebSocket>` per session. All subsequent
`{ t: 'o' }` output is broadcast to every member of the set via
`broadcastToSession`. Input from any attached browser is forwarded raw to the
daemon. When one browser disconnects the session entry is kept; it is removed
only when the set empties.

**Kill.** A browser sends `{ t: 'kill', sessionId }`. The server intercepts it
before forwarding: deletes `terminalSessionMeta`, sends `{ t: 'exit', sessionId,
exitCode: 0 }` to every other attached browser and closes their sockets (code
1001), then removes the session from `terminalSessions` and broadcasts
`destroyed`. The kill message is also forwarded to the daemon so `TerminalManager.kill()`
sends SIGTERM and schedules SIGKILL after 3 seconds (`SIGTERM_TIMEOUT_MS = 3_000`
at `manager.ts:9`).

**Resize.** Browsers send `{ t: 'resize', sessionId, cols, rows }` whenever the
fitted xterm dimensions change. The server updates `cols`/`rows` on the session's
`terminalSessionMeta` entry before forwarding, so the meta always reflects the
last known size rather than the initial spawn size. This matters because a
browser otherwise only resends when its own fitted dimensions change — it assumes
the PTY already has whatever it last sent — so any server-side respawn or dropped
resize must be healed from the meta, not the browser.

That assumption does not survive a session being shared. The PTY has one size and
any number of attached browsers, so a phone resizing it leaves the laptop's pane
believing a size the PTY no longer has, with nothing local to trigger a correction
— the terminal stays sized for the phone. A pane therefore **re-asserts** its size,
rather than comparing it against what it last sent, whenever it becomes the one
being looked at: its dock panel turns visible, focus enters it, or its document
returns to `visible`. The daemon drops a resize to the size its mirror already
holds, so the re-assertions that change nothing never reach the running program.

**PTY natural exit.** When the PTY process exits the daemon sends `{ t: 'exit',
sessionId, exitCode }`. The server forwards it to all attached browsers, removes
both maps, and broadcasts `destroyed`.

**Expiry.** `SessionManager.cleanup()` runs on a 30-second interval. Suspended
sessions that have been disconnected for more than 5 minutes (`SESSION_EXPIRY_MS`
in `session-manager.ts`) trigger the expire callback, which sends `{ t: 'exit',
sessionId, exitCode: -1 }` to the server.

**Daemon disconnect / reconnect.** When the `/ws/terminal-relay` socket closes,
`state.terminalDaemon` is set to `null` but `terminalSessionMeta` is kept intact.
When a new daemon connects it sends `{ t: 'sync', sessionIds: [...], agentExited: [...] }`. The
server records that alive set in `daemonTerminalSessions.ids`, then compares its
meta map against it: sessions absent from the daemon that have an open browser
are respawned transparently (with container config restored from the DB, at the
last known `cols`/`rows`); agent-spawned sessions with no open browser are
purged from both maps, because a worker nobody watches may still hold unsettled
dispatches. Every other browserless session goes **dormant** (see below) rather
than being deleted. Sessions the daemon still has get a `{ t: 'resize' }` with
the last known size re-asserted if a browser is attached — resizes sent while
the relay was down were dropped, and the browser will not resend them.

**Parked sessions.** Parking is the manual way into the dormant state: the user stops a live Claude terminal and keeps it as a tab. The session gets a brief, shown on the placeholder: the CLI's `away_summary` recap from the transcript when it is current, else the last assistant reply. No hook fires for the recap, and the entry is not public CLI API, so the last reply stays as the fallback. The rail lists every dormant session, parked or not, in one Parked group.

**Dormant sessions.** A daemon restart kills every PTY, and the terminals the
user had open are exactly the ones nobody is attached to when it happens (page
closed, another project on screen). Those sessions keep their metadata — marked
`dormant: true` with the activity state reset to `idle`, mirrored to SQLite —
so the tab is still there next time the project is opened. Nothing respawns on
its own: restoring resumes an agent conversation, which is not something to do
behind the user's back for every terminal they ever left open. The dock renders
a dormant tab as a placeholder holding no socket, and its restore action mounts
the terminal — the resulting socket connect, carrying `restore=1`, is what tells the server to spawn a
fresh PTY from the stored metadata (`--session-id` rewritten to `--resume` and the prompt dropped, per
FR-TERMINAL-380). The same spawn-instead-of-reconnect rule covers any connect
for a session a synced daemon does not list: a reconnect for an unknown session
comes back as `exit -1` and would tear down the session the connect meant to
restore. A dormant session still counts as live for the resume dropdown, which
only offers sessions with no tab left to restore.

**Server restart.** The mirror scenario — the server restarts (e.g. `pnpm
cycle-web`) while the daemon keeps its PTYs alive — wipes all in-memory state,
including `terminalSessionMeta`. Classifying a reconnecting browser by meta
alone would send a fresh `spawn`, and the daemon's `spawnPty` kills any existing
PTY with the same `sessionId` — destroying the session the restart was supposed
to preserve. Three mechanisms prevent this. First, the restarted server reloads
`terminalSessionMeta` from the `terminal_sessions` SQLite mirror at boot, so
sessions with no attached browser stay listed and reattachable. Second, until a
sync has been received on the current relay connection, browser connects for
sessions without trusted local state — no meta at all, or meta restored from
the DB and not yet validated (`state.restoredTerminalSessions`) — wait (up to
`DAEMON_SYNC_WAIT_MS = 10_000` in `terminal-server.ts`) for the daemon's sync
before classifying; a no-meta connect would otherwise spawn over a surviving
PTY. Live sessions with in-memory meta skip the wait. Third, if the daemon reported a session
alive that the server has no meta for (e.g. the DB row was lost), the server
*adopts* it — rebuilding `terminalSessionMeta` from the connection's query
parameters (which carry all meta fields) and routing through the reconnect
path. Restored entries the daemon no longer has are purged (and their rows
deleted) by the existing sync reconciliation.

## Concurrent spawn serialisation

React Strict Mode mounts components twice, causing two simultaneous `/ws/terminal`
connections for the same `sessionId`. The server installs a `Promise` in
`state.spawningSessions` synchronously (before any `await`) on the first
connection. The second connection awaits that gate, then re-classifies: if
`terminalSessionMeta` was set by the first connection it routes through the
reconnect path; if the first spawn was abandoned (no meta) it falls through to
its own fresh spawn.

## Activity tracking

The daemon feeds PTY output through `createTerminalActivityParser` (in
`client/src/terminal/activity-parse.ts`) to detect bell (`hasBell`) and prompt
(`hasPrompt`) signals. `createActivityTracker` (`client/src/terminal/activity-tracker.ts`)
debounces these signals with a 3-second window (`ACTIVITY_DEBOUNCE_MS = 3_000`
at `manager.ts:13`) and emits `{ t: 'act', sessionId, state }` messages —
`idle`, `active`, `waiting`, or `done`. Tracking runs even while a session is
suspended. The server stores `activityState` on `terminalSessionMeta` and
broadcasts a per-project delta via `broadcastTerminalActivityChange`. State deltas carry
`sessionWorkspaceSlug` and the snapshot carries `workspaceSlug`, because project
slugs repeat across workspaces. The delta does not use the name `workspaceSlug`:
the events scope filter would drop it for other workspaces, and the Command Center
dock needs every workspace's activity. `removed` deltas need only `sessionId`.

Three healing paths keep the stored/browser state from drifting when messages
are dropped: the daemon's reconnect sync carries every live session's current
activity state so the server adopts states missed during a relay outage; the
browser's project-activity store re-seeds from `GET /api/terminal/activity`
whenever the `/ws/events` socket (re)connects; and focusing a terminal sends
`{ t: 'ack', sessionId }`, which the server intercepts (clears `activityState`
to `idle` and broadcasts) before forwarding to the daemon so its tracker
settles too.

The browser runs no activity heuristic of its own: every tab badge follows the
server state, seeded from `listTerminalSessions` and then updated by
`TERMINAL_ACTIVITY_CHANGE`. A browser-side copy saw only its own resizes and
reconnects, so a repaint caused by another browser, device, or the server
settled it to `done` while the daemon correctly ignored it.

## Security

`TerminalManager.spawn()` tests the `command` string against `DANGEROUS_FLAG_RE`
(`client/src/terminal/manager.ts`) before calling `pty.spawn()`. The regex
covers per-CLI permission-bypass flags — Claude Code's
`--dangerously-skip-permissions` and Codex's
`--dangerously-bypass-approvals-and-sandbox`. On a match it sends
`{ t: 'exit', sessionId, exitCode: 1 }` and returns without spawning, unless
`isIsolated` is true (`isIsolated = !!containerWorkspaceFolder ||
!!opts.coderWorkspace`).

## Cross-terminal dispatch

Terminal sessions can be connected as **dispatch workers**
(`terminal.connectWorker` tRPC mutation, with a user-supplied description).
Agents in other sessions dispatch prompts to workers via the `terminal_*` MCP
tools (see the MCP Server Session feature). Delivery writes into the worker's
PTY stdin over the existing input path (`web/src/server/terminal-dispatch.ts`):
the message plus a reply contract is sent as a bracketed paste, followed by
Enter after a per-agent-type delay (`AgentPasteBehavior` in
`web/src/lib/agent-types.ts`). For workers whose CLI carries a per-session MCP
endpoint the contract is `[engy-dispatch <correlationId>]` plus "report the
outcome via terminal_reply" — the server matches the reply by the worker's
identity, and the `UserPromptSubmit` hook ties the turn to the dispatch by the
id in the marker (checked live with a 6 KB paste: the hook `prompt` carries the
full text, so the marker survives). Workers without one also get the id in the
contract text and must echo it. Delivery is idle-gated: dispatches to a busy worker queue in
the `dispatches` SQLite table and flush one at a time, oldest first, on
`act → idle/done` transitions — queued settled-dispatch notices for that
terminal (the `dispatch_notices` table, see FR-MCP-180) flush first. Dispatches,
the inbox and notices therefore survive a web restart; only the sync-wait
callbacks are process-local. A dispatch moves through `queued`, `written` (the
PTY write was sent), `delivered` (the worker's `UserPromptSubmit` hook opened
the turn the paste started), then `replied`, `stopped` or `failed`. A PTY write
alone never reads as delivered; a worker with no hook channel stays `written`.
Delivery also holds while a human typed in the target terminal in the last 5
seconds (`HUMAN_TYPING_HOLD_MS`), tracked from browser input frames on the relay
(xterm focus and cursor-position replies do not count), and a timer retries the
flush once the hold ends. The idle gate stays; the system never sends Escape to
recover a worker. The relay keeps a bounded 64 KB output buffer for every agent
terminal so `terminal_status` can report recent lines; it is for debugging and
never feeds status.

One agent terminal per project can hold the **orchestrator** role
(`terminal.setOrchestrator`; `terminal.startOrchestrator` spawns an agent
terminal in the scope of the current dock and marks it). The robot button in the
Claude dock is one click: it focuses the project's live orchestrator, or starts
one when there is none, and never clears the role. The rail lists the orchestrator first
in its project. A project here is the
workspace and project slug pair, so all worktrees of a project count as one, and
workspace-scope terminals of a workspace count as one project. The flag lives on the session meta, is
persisted with it, and is set by tRPC only: no MCP tool grants it.

## Hook channel

`POST /hooks/<sessionId>` (`web/src/server/hooks/index.ts`, mounted in
`web/server.ts` beside `/mcp`) is a second per-session HTTP endpoint, addressed
the same way as `/mcp/<sessionId>`: the terminal session id in the path names
the session. The id is not a secret, because session ids are listed to every
caller: `web/server.ts` admits a request only with the master token or that
session's agent token (FR-TERMINAL-1340). The Engy session mod (`plugins/engy/hooks/engy-session.ts`, a
Claude Code function-hooks module shipped in the Engy plugin) forwards each
lifecycle event's raw payload — `SessionStart`, `UserPromptSubmit`, `Stop`,
`StopFailure`, `Notification`, `SubagentStart`, `SubagentStop`, `CwdChanged`
— to this endpoint. A `Record<string, HookHandler[]>` registry dispatches each
event to every handler registered for it, in a fixed declared order
(`web/src/server/hooks/index.ts`); handlers act through side effects and the
endpoint answers `200 {}`. An unknown session id or an unregistered event both
return `200 {}` rather than erroring, since sessions outlive a server's memory
of them.

The plugin is pointed at a session by an env prefix on the spawn command:
`buildAgentCommand` in `web/src/lib/agent-types.ts` emits
`ENGY_MCP_URL='<origin>/mcp/<sessionId>' ENGY_HOOK_URL='<origin>/hooks/<sessionId>' claude …`,
deriving the hook URL from the session's own `mcpUrl`, plus `ENGY_MEMORY_CAPTURE=1` when the
workspace turns memory capture on. The Engy plugin is enabled user-wide, so the
mod reads `ENGY_HOOK_URL` first and does nothing in any Claude session without
it. On that first read the mod keeps the hook URL and the memory-capture flag (in `$.state`, which a module
reload keeps, and in a module variable, which `/clear` keeps) and unsets them in
its own process environment: env is inherited, so otherwise the agent's shell
and any nested `claude` it starts would carry the parent's hook URL and forward
its events as the parent session. Registration is claude-only; Codex gets no prefix. The mod needs Claude
Code 2.1.287 or later, and an organization that manages Claude Code runs
`classic.*` hooks only from plugins its managed settings list. Each forward is
bounded by a 5-second timeout: a `$` call in flight does not count toward a
hook's own budget, so without that bound a dead endpoint would hold the turn.
`SessionStart` is the one event whose response the mod reads: it appends the
server's flat `{ additionalContext }` to the event's result.

`plugins/engy/hooks/gate-turns.tsx` tracks quality-gate skills. Claude Code loads one hooks module per plugin, so `engy-session.ts` registers its hooks. A skill marks itself as a gate with `gate: true` in its frontmatter (`engy:review` in the plugin, `ui-test` in this repo). `gate-turns.tsx` counts user turns in `$.state`, records the turn each gate last ran, and draws a dim row above the prompt such as `review: 2 turns ago · ui-test: this turn`. It runs in every Claude session, with or without `ENGY_HOOK_URL`, and sends nothing to Engy.

The Engy MCP server comes from the same plugin: `plugins/engy/.mcp.json`
declares `Engy` with the URL `${ENGY_MCP_URL:-http://localhost:3000/mcp}`, so
an Engy-spawned session connects to its own `/mcp/<sessionId>` and any other
Claude session to the plain `/mcp` endpoint. A server declared in a
plugin's `.mcp.json` is named `plugin:engy:Engy`, so its tools are
`mcp__plugin_engy_Engy__*`. The mod leaves `ENGY_MCP_URL` set, because
`/reload-plugins` expands `.mcp.json` again from the process environment;
without it the session reconnects to the plain `/mcp` endpoint and loses its
terminal identity. A nested `claude` therefore shares the parent's MCP
identity. Codex keeps its `-c mcp_servers.Engy.url=…` flag.

Once a session accepts any hook event its metadata is marked `hookDriven` with
`lastHookAt` stamped and persisted, which is what the activity override below
and the terminal-identity title path key off. `Stop` and `UserPromptSubmit`
(and `StopFailure`, `Notification`) can also fire from inside a subagent,
distinguished only by a `agent_id` field on the payload — subagent events reuse
the parent session's own `session_id`, so every handler that mutates
session-level state ignores a payload carrying one; only `SubagentStart` and
`SubagentStop`, which are about the subagent itself, read it.

Hook-driven activity replaces the bell/regex heuristic for sessions that opt
in by producing at least one event: `UserPromptSubmit` → `active`, `Stop` →
`done`, a `Notification` matching `permission_prompt` / `agent_needs_input` /
`elicitation_dialog` → `waiting`, matching `idle_prompt` → `idle`
(`web/src/server/hooks/activity.ts`). Because hook POSTs and PTY output travel
different transports, a `Stop` can land before trailing PTY output that would
otherwise re-trigger the daemon's own heuristic and flip the state back —
so relay-sourced `{t:'act'}` messages are ignored for a `hookDriven` session
while its `lastHookAt` is inside a 6-second trust window
(`ACTIVITY_HOOK_TRUST_WINDOW_MS`, double the daemon's 3-second
`ACTIVITY_DEBOUNCE_MS`). Past that window relay truth is trusted again, so a
dropped `Stop` self-heals instead of pinning a session at `active` forever and
silently stalling its dispatch inbox. Hook-derived transitions persist,
broadcast, and flush the dispatch inbox through the same applier as
daemon-derived ones, so the browser tab badge follows them through the same
broadcast as every other session. `hookDriven` is also surfaced on
`listTerminalSessions` (`GET /api/terminal/sessions`).

The channel also feeds terminal identity and dispatch delivery. On `Stop` a
title is derived from `last_assistant_message` and stored server-side
(`meta.lastTitle`) so an agent-spawned terminal with no browser attached still
gets one; a `Notification` matching the three prompt/input types above marks
the session `needsAttention`, cleared on the next `Stop`, `UserPromptSubmit`,
or browser focus ack. When the mark turns on, a `TERMINAL_ATTENTION` broadcast lets
the browser show an OS notification while Engy is in the background
(`web/src/components/notifications/use-agent-notifications.ts`). A `Stop` carrying the `prompt_id` of the turn a dispatch was
delivered into marks that dispatch `stopped` — the turn ended with no
`terminal_reply`, which proves nothing about the work — with a reason and the
worker's last output, recorded as `settledBy: 'hook'` vs. `'reply'`. Silence
alone never marks a worker dead. `StopFailure` records `lastFailure` on the session and holds it out
of dispatch delivery until the session's next turn (or a 5-minute fallback,
`STOP_FAILURE_HOLD_MS`, in case it never turns again).
`SubagentStart`/`SubagentStop` maintain a live `activeSubagents` count, floored
at zero against an unmatched stop.

## Session resume

Claude terminals adopt the terminal's own session id as the CLI conversation id
(`--session-id __ENGY_SESSION__` in `buildAgentCommand`, substituted at spawn),
so past conversations are addressable for `claude --resume`. A write-ahead
history table (`terminal_session_history`,
`web/src/server/ws/terminal-session-history.ts`) gets an upserted row the
moment an agent terminal spawns — teardown only stamps `closedAt`, so no crash
timing loses a session. The browser reports OSC title changes over the terminal
socket (`{ t: 'title' }`, server-terminated) and the last title becomes the
row's summary. A Claude session ignores these titles and takes its summary from the `Stop` hook, because the shell retitles the terminal to `user@host:path` after Claude exits. The new-terminal dropdown's "Resume Session" group
(`terminal.listSessionHistory` tRPC query + `session-history-entries.ts`) lists
closed sessions per repo/worktree — narrowed to the project being viewed, so a
project's dropdown never offers another project's sessions — and reopens them in
their original cwd with `claude --resume <id>`; resumed terminals carry `resumedFrom` so history keeps
tracking the original conversation. Codex cannot be assigned a session id at
spawn, so directories with recorded Codex sessions get a "Resume Codex
session…" entry that launches `codex resume` (the CLI's own cwd-filtered
picker). When the daemon loses a PTY
and the server respawns it, `--session-id` is rewritten to `--resume` so the
conversation continues instead of failing on a duplicate id.

## Terminal identity

A terminal's label carries two lines: the main line is `renamedLabel ??
oscTitle ?? scopeLabel` (`resolveTerminalLabel` in
`web/src/components/terminal/terminal-label.ts`, shared by the rail hover, the
"all terminals" dropdown, and the dock tab's own parallel render) — a manual
rename always wins, then the agent's own hook-derived title, then the scope
name. The sub line is the session's live `worktreeBranch`, kept current by a
daemon-side `chokidar` watch on the repo's `HEAD` (resolving a worktree's
`.git` file to its real git dir via `git rev-parse --absolute-git-dir`, one
watch per resolved git dir shared across every session pointed at it) rather
than the URL param it was seeded from at spawn, which never updated once a
session switched branches. The watch follows the agent rather than the PTY:
hook payloads carry no branch field, so `cwd` on each non-subagent event
(`CwdChanged` included) is the only signal that a session entered a worktree,
and a differing one is
stored as `agentCwd` and pushed to the daemon as `{t:'cwd'}` to re-resolve the
git dir (`web/src/server/hooks/cwd.ts`). `workingDir` stays the spawn
identity, so a respawn still lands where the terminal was opened.

`claude --name` is deliberately not passed. It pins the CLI's OSC terminal
title to a constant, and the browser shows every reported OSC title as the
tab's live label — so the name overwrote each hook-derived title on the next
repaint and froze the label at the scope name.

## Live session context

On `SessionStart`, a project-bound session receives `additionalContext`
summarising its project/workspace/branch, in-progress tasks (`todo`,
`in_progress`, `review`, each with `blockedBy`), and a few relevant workspace
memories (lexical search, 3-second timeout, degrading to task-only context on
failure) — capped at a combined 4,000-character budget with a visible
truncation marker (`web/src/server/hooks/session-context.ts`). The same
content is returned regardless of the `SessionStart` matcher (`startup`,
`resume`, `compact`, `fork`), which is what makes a `--resume`d session's
otherwise-frozen context current again. A session with no `projectId` bound
gets `{}`.

## Viewport scrolling

The browser pane (`web/src/components/terminal/terminal.tsx`) leaves auto-follow
to xterm's own `isUserScrolling` state rather than mirroring it: scrolling into
the scrollback stops output from following the bottom, and reaching the bottom
resumes it. The pane only reads the buffer, to show a "Bottom" button while the
view sits above `baseY`. Two gestures need help. An upward wheel from the bottom
gets a forced one-line scroll, because while following, each write resets the
viewport and sub-line trackpad deltas never accumulate.

Touch drags are handled outright (`touch-scroll.ts` converts drag pixels to whole lines), because native scrolling only covers the margins beyond the last row and column, where a drag reaches `.xterm-viewport` instead of the `.xterm-screen` overlay. On the normal screen the lines scroll the scrollback. The alternate screen has no scrollback, so a full-screen TUI such as Codex (which enters it by default) scrolls only on wheel input: each line goes to `.xterm-screen` as one synthetic `wheel` event, and xterm encodes it as a mouse wheel report or as an arrow key, whichever the program asked for. The pane uses **pointer** events and takes a pointer capture on the container at `pointerdown`, rather than touch events: a finger lands on a `<span>` inside a row, and the first line scrolled makes xterm re-render that row and destroy the span, at which point iOS Safari stops delivering the gesture (Chrome retargets detached nodes, so this only reproduces on a device). The capture keeps the rest of the drag on the container. The container's `touch-action: pinch-zoom` is part of the mechanism — a browser-claimed pan cancels the pointer stream — and is the narrowest value that still works, so two-finger zoom stays with the browser. The trade-off is that a single-finger drag always scrolls and can never select text; xterm's selection is mouse-driven and never worked from touch anyway. The container also stops every touch event (`touchstart`, `touchmove`, `touchend`, `touchcancel`) in the capture phase. xterm 6 tracks touches with a listener on the document: it scrolls on `touchmove`, which doubles each drag, and it cancels `touchstart` and `touchend`, so the browser fires no `mousedown` for a tap. xterm focuses its hidden textarea only from that `mousedown`, so without the stop a tap does not open the touch keyboard.

## Mobile compose

Typing straight into xterm's hidden textarea is unreliable on mobile: Chrome for
Android ignores the `autocorrect`/`spellcheck` attributes xterm sets
(crbug.com/901839), and Gboard's composition events duplicate and jumble
characters (xterm.js#3600). The pane sets `inputmode` on that textarea to get an
input type Android treats as suggestion-free, and a floating pencil button in the
pane's bottom-right corner opens `mobile-composer.tsx` — a full-pane overlay with
a plain textarea, every keyboard nicety left on, and a working Enter key for
newlines. Send delivers the text as one bracketed paste (`bracketed-paste.ts`)
followed by a separate Enter, so line breaks stay line breaks and no
per-keystroke composition reaches the PTY.

Both the pencil and the overlay's Cancel/Send row sit at the bottom, under the
thumb. Keeping them clear of the keyboard is normally the platform's job —
`app/layout.tsx` sets `interactive-widget: resizes-content`, so the layout
viewport shrinks and the actions ride up on their own. `use-keyboard-inset.ts`
is the fallback for engines that ignore that hint (iOS Safari before 17.4),
which shrink only the visual viewport: it reports the difference as keyboard
height and the overlay pads itself by that much. On engines that honour the
hint it correctly reports zero.

## Mobile key rail

`mobile-terminal-controls.tsx` renders a fixed column of keys down the right edge
of a mobile terminal pane, for the keys a touch keyboard cannot send at all
(Escape, Tab, Shift+Tab) or sends only awkwardly (arrows, menu digits). Each
button fires on `pointerdown`, not click, so a press registers the instant the
finger lands.

Keys that are rare but still needed — ← → for prompt editing, `^C`, digits 4/5
for longer menus — live behind a `⋯` toggle that opens a second column instead of
lengthening the rail, which is already near the height of a phone in landscape.
Three constraints shape that panel:

- The toggle sits **above** Esc rather than below Enter, because the rail is
  bottom-anchored (`justify-end`) and appending would push every existing key
  away from the thumb.
- The panel is **absolutely positioned over the terminal**, not a second flex
  column. Sharing the row would shrink the pane and cost a PTY resize plus a full
  TUI redraw on every open and close.
- It stays open until a pointer lands outside the control area — pressing keys
  inside it never closes it, since the reason to open it is to press ← several
  times in a row. The outside press is observed in the capture phase and not
  swallowed, so the same tap still reaches the terminal.
- It is hidden, and its toggle disabled, while the compose overlay is up —
  suppressed by deriving openness from `expanded && !composing` rather than
  mirroring the prop into state in an effect, so it returns as it was afterwards.
  The
  overlay covers only the terminal pane, not the rail beside it, so an open
  column would paint over the overlay's Cancel/Send row and swallow that tap.
  Paint order alone cannot settle it: both are `z-20` in the same stacking
  context, so the rail wins purely by coming later in `terminal.tsx`, and raising
  the overlay instead would tie with the `z-30` bottom-terminal toggle. Removing
  the overlap is the only stable fix — the rail cannot simply be unmounted while
  composing, since that would widen the pane and cost the very PTY resize the
  overlay positioning exists to avoid.

A long-press on ↑/↓ was rejected for this: it would either send the wrong bytes
(↑ on pointerdown, then ← on the hold) or delay the rail's most-used keys behind
a hold timer, and it would spend the one gesture worth reserving for key repeat.

The panel's `^V` is deliberately labelled `^V` and not "Paste". Engy holds no
clipboard code at all: `\x16` travels down the relay as a plain byte and the
agent CLI reads the clipboard of *the machine it runs on*. From a desktop browser
that is the same machine the user copied from, so paste appears to work natively;
from a phone it is still the dev machine's clipboard, never the phone's. Bridging
a phone's clipboard — an image especially — cannot be done with a keystroke: the
bytes have to cross the WebSocket and land in a file whose path is then written
into the prompt, since a PTY carries no image channel.

### Image upload

The `⋯` column has an **Upload image** button that does that bridging for images. It is a `<label>` around a hidden file input, because a programmatic `input.click()` from `pointerdown` gets no user activation on touch and the picker never opens.

`use-terminal-image-upload.ts` checks type (PNG, JPEG, GIF, WebP) and size (5 MB, the agent's own limits, in `lib/terminal-image.ts`) before it reads the file as base64. It then calls `terminal.uploadImage`. The server looks up the session's `workingDir`, writes the image to `<workingDir>/.engy/paste/` through `FILE_WRITE_REQUEST` with `encoding: 'base64'`, and writes a `.gitignore` of `*` next to it so uploads never show as repo changes. The browser pastes the returned absolute path into the prompt as a bracketed paste, with no Enter, so the user can add text first. No path mapping is needed: a devcontainer mounts the repo at its host path, and for a coder session the write runs inside the coder workspace, where the PTY's `cd` also lands.

## Requirements

Functional requirements in EARS notation. These are the single source of truth
for the terminal-relay feature's behaviour. Tag the verifying tests with the FR id
in their title string, e.g. `it('[FR-TERMINAL-010] ...', ...)`, and run
`trace` (or `engy:validate`) to check coverage.

| ID | Requirement (EARS) |
|----|--------------------|
| FR-TERMINAL-010 | WHEN a browser connects to `/ws/terminal` without a `sessionId` or without a `workingDir` query parameter, the system SHALL close the WebSocket with code 1008. |
| FR-TERMINAL-020 | WHEN a browser connects to `/ws/terminal` with valid `sessionId` and `workingDir` and no session for that id exists, the system SHALL send `{ t: 'spawn', sessionId, workingDir, cols, rows, scopeType, scopeLabel }` to the daemon relay and persist the session metadata in `terminalSessionMeta`. |
| FR-TERMINAL-030 | WHEN a new terminal session is successfully spawned, the system SHALL broadcast a `created` terminal-sessions change event. |
| FR-TERMINAL-040 | WHEN all browser sockets for a session close, the system SHALL set the daemon-side session state to `suspended`, retain `terminalSessionMeta`, and continue writing PTY output into the session's headless terminal mirror (10,000-line scrollback) without forwarding it to any browser. |
| FR-TERMINAL-050 | WHEN a browser reconnects with a `sessionId` whose metadata is already present, the system SHALL send `{ t: 'reconnect', sessionId, cols, rows }` (the last known size, per FR-TERMINAL-470) to the daemon and deliver the `{ t: 'reconnected', sessionId, snapshot, cols, rows }` reply — the serialized state of the session's headless terminal (scrollback depth per FR-TERMINAL-450), serialized only after its write queue has drained, tagged with the headless terminal's size at serialization — exclusively to the browsers that issued the reconnect request, not to all attached browsers. |
| FR-TERMINAL-060 | WHILE multiple browsers are attached to the same session, the system SHALL broadcast every `{ t: 'o' }` output frame to all attached browser sockets and forward input from any attached browser raw to the daemon. |
| FR-TERMINAL-070 | WHEN one browser disconnects from a session that still has other attached browsers, the system SHALL retain the session entry and continue delivering output to the remaining browsers; the entry SHALL be removed only when all attached browsers have disconnected. |
| FR-TERMINAL-080 | WHEN a browser sends `{ t: 'kill', sessionId }`, the system SHALL delete session metadata, send `{ t: 'exit', sessionId, exitCode: 0 }` to every other attached browser and close their sockets with code 1001, remove the session entry, forward the kill message to the daemon (which SHALL send SIGTERM and escalate to SIGKILL after 3 seconds), and broadcast a `destroyed` terminal-sessions change event with `reason: 'killed'` (on which browsers remove the terminal tab). |
| FR-TERMINAL-090 | WHEN the PTY process exits on the daemon side for a session still known to the server, the system SHALL forward `{ t: 'exit', sessionId, exitCode }` to all attached browsers, remove the session from both `terminalSessions` and `terminalSessionMeta`, and broadcast a `destroyed` terminal-sessions change event without a `reason` (the tab stays visible with its final output); an exit for a session already torn down (killed or agent-closed) SHALL be ignored rather than re-broadcast. |
| FR-TERMINAL-100 | WHEN the `/ws/terminal-relay` socket closes, the system SHALL set `terminalDaemon` to null and retain all `terminalSessionMeta` entries so sessions can be respawned when a new daemon connects. |
| FR-TERMINAL-110 | WHEN a newly connected daemon sends `{ t: 'sync', sessionIds }`, the system SHALL respawn (with container/coder config restored) every session in `terminalSessionMeta` absent from the daemon list that has at least one open browser socket; agent-spawned entries absent from the daemon list with no open browser socket (metadata carrying `spawnedBy`, or a connected dispatch worker) SHALL be removed fully — session meta deleted, unsettled dispatches failed, the dispatch-worker entry dropped, and a `destroyed` terminal-sessions change broadcast. |
| FR-TERMINAL-120 | WHEN two browser connections for the same `sessionId` arrive concurrently before the first spawn completes, the system SHALL serialise them so the second connection routes through the reconnect path once the first spawn resolves, rather than spawning a duplicate PTY. |
| FR-TERMINAL-130 | WHILE a session is active or suspended, the system SHALL parse PTY output for bell and prompt signals, debounce the signals with a 3-second window, and send `{ t: 'act', sessionId, state }` to the server; the server SHALL store the activity state on session metadata and broadcast a per-project terminal-activity change event. |
| FR-TERMINAL-140 | IF a spawn command on a host-mode session (no `containerWorkspaceFolder` and no `coderWorkspace`) contains a permission-bypass flag (`--dangerously-skip-permissions` or `--dangerously-bypass-approvals-and-sandbox`), the system SHALL send `{ t: 'exit', sessionId, exitCode: 1 }` and not spawn the PTY. |
| FR-TERMINAL-150 | WHEN a browser sends `{ t: 'resize', sessionId, cols, rows }`, the system SHALL update `cols`/`rows` on the session's `terminalSessionMeta` entry, so that respawn and size re-assertion use the last known terminal size instead of the initial spawn size. |
| FR-TERMINAL-160 | WHEN a newly connected daemon sends `{ t: 'sync', sessionIds }`, the system SHALL send `{ t: 'resize', sessionId, cols, rows }` with the last known size to the daemon for every session in the daemon list that has at least one open browser socket, so resizes dropped during a relay outage are healed. |
| FR-TERMINAL-170 | WHEN a client requests the global terminal list via `GET /api/terminal/sessions?all=1`, the system SHALL return every session in `terminalSessionMeta`, each carrying `projectSlug`, `worktreeBranch`, and `activityState`. |
| FR-TERMINAL-180 | The Command Center tab's terminal dock SHALL hold every terminal across all projects. Its mobile terminal list SHALL group them by project then by worktree branch, with project-less sessions in a trailing bucket. |
| FR-TERMINAL-190 | WHEN the user activates a project group's new-terminal control in the Command Center dock's terminal list, the system SHALL open a new terminal whose scope is cloned from that group's first terminal — base label without any trailing ordinal suffix, no task binding — so the session registers under that project's own groupKey; the generic new-terminal control in that dock's header SHALL be disabled, so creation cannot silently target another project. |
| FR-TERMINAL-200 | WHEN a browser connects with a `sessionId` that has no `terminalSessionMeta` entry but is present in the daemon's last-synced alive session set, the system SHALL rebuild the session metadata from the connection's query parameters and route the connection through the reconnect path instead of spawning a new PTY, so live sessions survive a server restart. |
| FR-TERMINAL-210 | WHEN a browser connects for a session with no in-memory metadata, or whose metadata was restored from the database and not yet validated by a daemon sync, and no sync has been received on the current relay connection, the system SHALL wait up to 10 seconds for the daemon's `{ t: 'sync' }` before classifying the connection as spawn or reconnect. |
| FR-TERMINAL-220 | The system SHALL mirror `terminalSessionMeta` to the `terminal_sessions` SQLite table — written through on meta creation and mutation, deleted on exit/kill/sync-purge — and SHALL restore the persisted entries into `terminalSessionMeta` at server boot, so sessions with no attached browser survive a server restart. |
| FR-TERMINAL-230 | WHEN a newly connected daemon sends `{ t: 'sync' }`, the daemon SHALL include each live session's current activity state, and the server SHALL adopt any state that differs from the stored `activityState`, within the limits of FR-TERMINAL-2170 for a session with turn events — persisting it and broadcasting a per-project terminal-activity change — so activity transitions dropped during a relay outage are healed. |
| FR-TERMINAL-240 | WHEN the user focuses a terminal in a browser, the browser SHALL send `{ t: 'ack', sessionId }`; the server SHALL clear the session's stored `activityState` to `idle` (persisting and broadcasting the change), except WHILE the session's turn is still running (FR-TERMINAL-2170), and forward the ack to the daemon, whose activity tracker SHALL settle to idle — so a done/waiting badge clears once the terminal is viewed. |
| FR-TERMINAL-250 | WHEN the browser's `/ws/events` socket (re)connects, the system SHALL re-seed the project-activity store from `GET /api/terminal/activity`, replacing the full session set, so activity deltas broadcast while the socket was disconnected are healed. |
| FR-TERMINAL-260 | WHEN a browser connects to `/ws/terminal` with an `agentType` query parameter, the system SHALL persist it on the session metadata and include it in the session list endpoint. |
| FR-TERMINAL-270 | WHEN a dispatch is created for a worker whose activity state is idle or done and whose inbox is empty, the system SHALL immediately inject the message plus the reply contract into the worker's PTY as a bracketed paste, followed by Enter after the worker agent type's submit delay; the contract SHALL carry the `[engy-dispatch <correlationId>]` marker in both forms, and SHALL NOT ask the worker to echo the id when its command carries its per-session `/mcp/<sessionId>` endpoint; the dispatch SHALL then read `written`, not `delivered`. |
| FR-TERMINAL-280 | WHEN a dispatch is created for a worker that is active, waiting, or has queued dispatches, the system SHALL queue it in the per-worker inbox (the `dispatches` table, oldest first); WHEN the worker's activity state transitions to idle or done, the system SHALL deliver exactly one queued dispatch; a `written` dispatch younger than 60 seconds SHALL also hold the inbox and any notice or comment paste, so a worker without hooks does not receive two at once. WHEN a lost session is respawned for an agent terminal, the system SHALL mark it `active` so queued items flush after the restored CLI settles. WHEN the user disconnects a terminal as a worker, the system SHALL fail that terminal's queued dispatches. WHEN a stale agent session goes dormant on a daemon sync, the system SHALL fail its unsettled dispatches and drop its output buffer. The system SHALL also hold any paste to a terminal for 2 seconds after the previous paste, so two pastes cannot land before the delayed Enter. |
| FR-TERMINAL-290 | WHEN a worker terminal exits or is killed, the system SHALL mark all its queued, written and delivered dispatches as failed, resolve any waiters, remove the session from the connected-worker set, drop its output tail and the notices queued for it. |
| FR-TERMINAL-300 | WHILE a session runs an agent CLI, connected as a worker or not, the system SHALL buffer its PTY output in a bounded tail (65536 characters) for status reporting; plain shells SHALL NOT be buffered. |
| FR-TERMINAL-310 | WHEN spawning a terminal whose command contains the MCP session placeholder (`__ENGY_SESSION__`), the system SHALL substitute the session id before sending the spawn to the daemon and SHALL store the substituted command in `terminalSessionMeta`, so the agent's Engy MCP endpoint is `/mcp/<sessionId>`. |
| FR-TERMINAL-320 | WHEN building a Claude terminal command without a resume target, the system SHALL include `--session-id __ENGY_SESSION__` so the spawned CLI adopts the terminal's session id (substituted at spawn per FR-TERMINAL-310, including server-originated `terminal_spawn` spawns), making the conversation addressable for later resume. |
| FR-TERMINAL-330 | WHEN the browser detects an OSC 0/2 title change on a terminal, it SHALL send `{ t: 'title', sessionId, title }` on the terminal socket; the server SHALL NOT forward the message to the daemon. Unless the session runs Claude, the server SHALL sanitize the title, store it as `lastTitle` on the session metadata, and update the session's history-row summary. For a Claude session the server SHALL instead store the sanitized title, without its leading status mark (a spinner frame or `✳`), as `agentTitle`, and SHALL keep `lastTitle` and the history summary from its `Stop` hook (FR-TERMINAL-710), so the shell title that replaces Claude's after Claude exits does not become the session's summary. A tab built from the session list (after a reload or an Engy restart) SHALL start its subtitle from `agentTitle`, else `lastTitle`. |
| FR-TERMINAL-340 | WHEN an agent terminal session (metadata carries `agentType`) is spawned, the system SHALL upsert a session-history row keyed by the session's agent-CLI session id (`resumedFrom` when the terminal is a resume, else the terminal `sessionId`) carrying agentType, workingDir, scopeLabel, summary (initially `scopeLabel`), workspaceSlug, projectSlug, worktreeBranch, containerMode, and startedAt — so the row exists even if the daemon or machine dies mid-session; WHEN the session is torn down (daemon exit, kill/destroy, or daemon-sync purge) the system SHALL stamp `closedAt` on the row. History SHALL be pruned to the newest 50 rows per workspace; sessions without `agentType` SHALL NOT be recorded. |
| FR-TERMINAL-350 | WHEN the client queries recent session history for a workspace, the system SHALL return stored rows newest-first, excluding rows whose key matches a currently-live session's `resumedFrom` or `sessionId`, so open terminals never appear as resumable; WHEN the query carries a project slug the returned rows SHALL be limited to that project, and the client SHALL carry the project it is viewing so a project's dropdown never offers another project's sessions. |
| FR-TERMINAL-360 | WHEN the user activates a resume entry in the new-terminal dropdown, the system SHALL open a new terminal in the history row's original workingDir (and original containerMode) whose command is `claude --resume <session-id>` with the standard Engy env prefix, permission-mode, and `--add-dir` flags — and without `--session-id` — and SHALL tag the new session's metadata with `resumedFrom: <session-id>`. |
| FR-TERMINAL-370 | WHILE the Codex agent is active, the new-terminal dropdown SHALL offer a "Resume Codex session…" entry for each directory with recorded Codex session history, opening a terminal running `codex resume` (the CLI's interactive picker) in that directory; directories without any session history SHALL NOT appear in the resume group. |
| FR-TERMINAL-380 | WHEN the server respawns a session whose stored command contains `--session-id <id>` (daemon lost the PTY), it SHALL rewrite the flag to `--resume <id>` and drop the positional prompt before sending the spawn, keeping every other flag (including `--append-system-prompt`), so the respawned CLI continues the conversation instead of failing on a duplicate session id or resending the original prompt as a new turn. |
| FR-TERMINAL-390 | WHILE the user drags a single touch point across a terminal pane on the normal screen, the system SHALL scroll the terminal buffer by the whole lines the drag covers — for the whole drag, wherever it started, and whether or not the running program has mouse reporting on — carrying sub-line movement over to later moves within the same drag and discarding it when a new drag starts; WHILE the pane's row height is not measurable (a hidden pane), it SHALL NOT scroll. |
| FR-TERMINAL-395 | WHILE the alternate screen is active (a full-screen TUI such as Codex), WHEN the user drags a single touch point across a terminal pane, the system SHALL send each whole line the drag covers to the program as one wheel step at the touch point — a mouse wheel report while the program has mouse reporting on, an arrow key otherwise — instead of scrolling the buffer, which has no scrollback there. |
| FR-TERMINAL-397 | WHEN the user taps a terminal pane on a touch device, the system SHALL focus the terminal's input so the touch keyboard opens and typed keys reach the PTY. |
| FR-TERMINAL-400 | WHEN the user sends a message from the mobile compose overlay, the system SHALL deliver it to the PTY as a single bracketed paste with line breaks as carriage returns and any paste sentinels in the text stripped, followed by a separate Enter. |
| FR-TERMINAL-410 | WHEN the browser wakes (`visibilitychange` to visible, or `online`) while its terminal socket is OPEN, the system SHALL send `{ t: 'ping' }` — answered by the server with `{ t: 'pong' }` without daemon involvement — and force-reconnect the socket only IF no pong arrives within 3 seconds; WHEN the socket is not OPEN on wake it SHALL reconnect immediately. |
| FR-TERMINAL-420 | WHEN the server forwards a `reconnected` snapshot to the pending browsers of a session that has a stored `agentTitle` or `lastTitle`, it SHALL follow the snapshot with `{ t: 'title', sessionId, title }` carrying `agentTitle`, else `lastTitle`, to those same browsers. |
| FR-TERMINAL-430 | WHEN spawning a terminal session, the daemon SHALL set `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1` in the session environment — via the PTY env on host, `--remote-env` for container sessions, and `coder ssh -e` for Coder sessions — so CLAUDE.md files from `--add-dir` directories load into context. |
| FR-TERMINAL-440 | WHEN the user activates the `⋯` toggle on the mobile key rail, the system SHALL open a second key column — `4`, `5`, `Ctrl+C` (`\x03`), `Ctrl+V` (`\x16`), `←` (`\x1b[D`), `→` (`\x1b[C`) top-to-bottom — overlaid on the terminal pane without resizing it; WHILE that column is open, pressing any key in it SHALL send that key and leave the column open, and the column SHALL close only WHEN the toggle is activated again or a pointer press lands outside the control area, without preventing that press from reaching the terminal. WHILE the mobile compose overlay is open, the column SHALL be hidden and its toggle disabled — so no key can sit over the overlay's own actions — and SHALL return to whichever state it held once the overlay closes. |
| FR-TERMINAL-450 | WHEN serializing a reconnect snapshot, the daemon SHALL include up to 5,000 lines of the headless terminal's scrollback for every session, whether or not it was spawned with a command, so a browser that reattaches keeps the history it would have held live; a full-screen program's repaint frames stay out of that scrollback on their own, because they are drawn on the alternate screen, which the serializer appends as a single screen. |
| FR-TERMINAL-455 | WHILE the program in a session has SGR mouse encoding on (`CSI ? 1006 h`, as Codex does), the daemon SHALL end each reconnect snapshot with `CSI ? 1006 h`, because the serialize addon restores the mouse tracking mode but not its encoding; without it a reattached browser reports the wheel in the default encoding, which the pane drops, and wheel and touch scroll do nothing. |
| FR-TERMINAL-460 | WHILE a terminal pane has no laid-out box (a background workspace tab, an unselected dock tab, or a collapsed panel), the browser SHALL NOT fit the pane nor send a resize for it, and SHALL fit it once the browser reports a measured box — a hidden element's computed style yields the declared percentage rather than pixels, which would size the pane to roughly 10 columns by 5 rows and reflow away its buffer. |
| FR-TERMINAL-470 | WHEN sending a reconnect to the daemon, the system SHALL include the session's last known `cols`/`rows` from `terminalSessionMeta`, and the daemon SHALL resize the PTY and its screen mirror to that size — when it differs from the mirror's current size — before serializing the snapshot, so the snapshot is addressed to the geometry the reattaching browser renders at rather than the size the mirror drifted to while unattended. |
| FR-TERMINAL-480 | WHEN a terminal pane becomes the one being looked at — its dock panel turns visible, focus enters it, or its document returns to `visible` — the browser SHALL re-assert the pane's fitted size to the PTY rather than compare it against the size that pane last sent, because a session is shared and another device may have resized it meanwhile. |
| FR-TERMINAL-490 | WHEN the daemon receives a resize for a session whose screen mirror already has those dimensions, it SHALL ignore it — neither resizing the PTY nor suppressing activity — so the re-assertions of FR-TERMINAL-480 cost the running program no redraw. |
| FR-TERMINAL-500 | WHEN a newly connected daemon sends `{ t: 'sync', sessionIds }` and a user-opened session in `terminalSessionMeta` is absent from the daemon list with no open browser socket, the system SHALL mark that session dormant — persisting `dormant: true` and an `idle` activity state on its metadata — instead of deleting it, so a terminal nobody was watching survives the daemon restart as a restorable tab. |
| FR-TERMINAL-510 | WHEN a browser connects with `restore=1` for a session whose stored metadata is dormant, or connects for one which a synced daemon does not report alive, the system SHALL spawn a fresh PTY from the stored metadata (command rewritten per FR-TERMINAL-380, last known size, container/coder config restored) and clear the dormant marker, rather than sending `{ t: 'reconnect' }` — which the daemon answers for an unknown session with `exit -1`, destroying the session the connect meant to restore. |
| FR-TERMINAL-520 | WHILE the session list reports a session as dormant, the browser SHALL render its tab as a stopped placeholder that opens no terminal socket and offers a restore action, and SHALL mount the terminal — connecting its socket, which restores the session per FR-TERMINAL-510 — only WHEN that action is activated. |
| FR-TERMINAL-530 | WHEN the user closes a dormant tab, the client SHALL ask the server to discard that session — deleting its metadata and persisted row, stamping its history row closed so the conversation returns to the resume dropdown, and broadcasting the `destroyed` change — because a dormant tab has no terminal socket to carry a kill; a discard request for a session that is not dormant SHALL be refused. |
| FR-TERMINAL-540 | WHEN a `POST /hooks/<sessionId>` request arrives with a JSON body carrying `hook_event_name`, the system SHALL respond `200` with a JSON body; a malformed (non-JSON) body or one missing `hook_event_name` SHALL respond `400`, and a non-`POST` method SHALL respond `405`. |
| FR-TERMINAL-550 | WHEN a hook event has one or more handlers registered for its `hook_event_name`, the system SHALL invoke every registered handler in a fixed, declared registration order and respond `200 {}`, or `500` WHEN a handler throws; WHEN no handler is registered for an event, the system SHALL log it and respond `200 {}` without failing. |
| FR-TERMINAL-570 | WHEN a hook POST arrives for a session id absent from `terminalSessionMeta`, the system SHALL respond `200 {}` without invoking any handler, and SHALL log the unknown session id at most once per id through a bounded (500-entry) LRU set rather than an unbounded map. |
| FR-TERMINAL-580 | WHEN a hook request body exceeds 1,000,000 bytes, the system SHALL reject it with `413` and stop buffering further chunks rather than concatenating an oversized body into memory. |
| FR-TERMINAL-590 | WHEN a hook POST is accepted for a known session, the system SHALL set `hookDriven: true` and `lastHookAt` to the current time on that session's metadata and persist it, so the activity override rule (FR-TERMINAL-770) survives a server restart. |
| FR-TERMINAL-600 | WHEN a `Stop`, `UserPromptSubmit`, `StopFailure`, or `Notification` hook payload carries an `agent_id` — fired from inside a subagent, which reuses its parent session's own `session_id` — every handler that mutates session-level state (activity, title, attention, dispatch settlement and turn-tagging, `StopFailure` recording/clearing) SHALL ignore the payload; `SubagentStart` and `SubagentStop`, which are about the subagent itself, SHALL NOT apply this exclusion. |
| FR-TERMINAL-610 | The system SHALL point the Engy plugin at a claude session by prefixing the claude command with `ENGY_MCP_URL='<mcpUrl>'` and `ENGY_HOOK_URL='<hook URL>'`, deriving the hook URL by replacing the `/mcp/` segment of the session's `mcpUrl` with `/hooks/`, and SHALL NOT pass `--mcp-config`; the plugin's MCP server SHALL connect to `ENGY_MCP_URL` (default `http://localhost:3000/mcp`), and its session mod (`plugins/engy/hooks/engy-session.ts`) SHALL forward the raw payload of `UserPromptSubmit`, `Stop`, `StopFailure`, `Notification`, `SubagentStart`, `SubagentStop`, `CwdChanged`, and `SessionStart` to the hook URL, plus the turn and tool events of FR-TERMINAL-2140 and FR-TERMINAL-2150. The prefix SHALL be emitted only for the `claude` agent type (never `codex`) and SHALL be present at all three places a claude command is built — browser-initiated spawn, restart-adoption (the stored command replayed verbatim), and server-originated `spawnAgentTerminal` — including on the `--resume` branch. |
| FR-TERMINAL-620 | Each forward from the session mod SHALL give up after 5 seconds and let the event go on unchanged, so a slow or dead Engy endpoint never holds a turn. |
| FR-TERMINAL-630 | The session mod SHALL do nothing — no request, no change to the event — in a Claude session whose environment has no `ENGY_HOOK_URL`, since the Engy plugin is enabled user-wide and the mod loads in every Claude session on the machine. WHEN it first reads `ENGY_HOOK_URL`, the mod SHALL keep the value for the life of the process (across `/clear` and a module reload) and unset `ENGY_HOOK_URL` and `ENGY_MEMORY_CAPTURE` in its own environment, so no child process — the agent's shell, or a nested `claude` that would forward its events as this session's — inherits them. The mod SHALL leave `ENGY_MCP_URL` set, so a plugin reload reconnects to the session's own MCP endpoint. |
| FR-TERMINAL-640 | On `SessionStart` the session mod SHALL append the server's `additionalContext` to the event's result. WHEN the session's metadata carries a bound `projectId`, the server SHALL respond with a flat `{ additionalContext }` containing the project/workspace name, branch, and in-progress tasks (`todo`, `in_progress`, `review`, sorted `in_progress` → `review` → `todo`, each with its `blockedBy`); the same content SHALL be returned regardless of the `SessionStart` matcher (`startup`, `resume`, `compact`, `fork`). WHEN the session carries no `projectId`, the system SHALL return `{}`. |
| FR-TERMINAL-650 | The `SessionStart` context SHALL additionally include up to 3 workspace memories relevant to the project name, found via a lexical-mode search bounded by an explicit 3-second timeout and filtered to exclude superseded memories; a search failure or timeout SHALL degrade to task-only context rather than failing the hook. The combined tasks-plus-memories block SHALL be capped at 4,000 characters, appending a visible truncation marker when the cap is exceeded. |
| FR-TERMINAL-660 | The dock tab's one-line label SHALL render the session's manual rename (`renamedLabel`) if set, otherwise Claude's session title (`sessionTitle`), otherwise the agent-derived title (`oscTitle`), otherwise the scope label, in that precedence. |
| FR-TERMINAL-670 | The terminal label's sub line SHALL render the session's current `worktreeBranch`, and SHALL render no sub line when the branch is unset. |
| FR-TERMINAL-680 | WHEN a terminal is renamed, the system SHALL record the new value in `renamedLabel`, distinct from `scopeLabel`, so the original scope identity stays available (e.g. to the tooltip) and the label precedence (FR-TERMINAL-660) can distinguish a manual rename from the default scope name. |
| FR-TERMINAL-690 | The daemon SHALL watch each terminal session's tracked directory's `HEAD` (resolved via `git rev-parse --absolute-git-dir`, so a worktree's `.git` file resolves correctly) and, on a branch change, send `WORKTREE_BRANCH_CHANGED_EVENT`; the server SHALL update the matching sessions' `worktreeBranch`, persist it, and broadcast the change. Watches SHALL be deduplicated by resolved git directory, one per repo shared across every session pointed at it. |
| FR-TERMINAL-710 | WHEN `Stop` fires for a session (excluding a subagent's own `Stop`), the system SHALL derive a title from the first non-blank line of `last_assistant_message`, and — WHEN it differs from the stored `lastTitle` — SHALL store it, push it to any already-attached browsers, and update the session-history row (keyed by `resumedFrom` when the terminal is a resume, else the session id) with it as the summary, so an agent-spawned terminal with no browser attached still gets a title and a resumable summary. |
| FR-TERMINAL-720 | A title SHALL pass through `sanitizeOscTitle` (stripping control characters, trimming, and capping length at a code-point boundary) before being persisted, regardless of whether it originated from the browser's OSC report or the hook-derived `Stop` title. |
| FR-TERMINAL-730 | WHEN a `Notification` matches `permission_prompt`, `agent_needs_input`, or `elicitation_dialog` (and is not a subagent event), the system SHALL set the session's `needsAttention`; the mark SHALL be cleared on the session's next `Stop`, `UserPromptSubmit`, or browser focus ack. |
| FR-TERMINAL-740 | The terminal rail hover and the "all terminals" dropdown (`TerminalSessionLabel`) SHALL render a distinct attention indicator alongside the main label when the session's `needsAttention` is set, separate from the activity-state icon coloring. |
| FR-TERMINAL-760 | WHEN a hook-driven session receives `UserPromptSubmit` (non-subagent), the system SHALL set its activity state to `active`; WHEN it receives `Stop` (non-subagent), to `done`; WHEN it receives `Notification` matching `permission_prompt`, `agent_needs_input`, or `elicitation_dialog`, to `waiting`; WHEN it receives `Notification` matching `idle_prompt`, to `idle`. |
| FR-TERMINAL-770 | WHILE a session without turn events (FR-TERMINAL-2170) is `hookDriven` and its `lastHookAt` is less than 6 seconds old (`ACTIVITY_HOOK_TRUST_WINDOW_MS`, double the daemon's 3-second `ACTIVITY_DEBOUNCE_MS`), the system SHALL ignore a relay-sourced `{t:'act'}` message for that session, so trailing PTY output cannot overwrite a fresher hook-derived state; a hook-sourced or user-sourced (focus ack) activity change SHALL always apply regardless of the window. |
| FR-TERMINAL-780 | WHEN a relay-sourced `{t:'act'}` message arrives for a `hookDriven` session without turn events whose `lastHookAt` is 6 seconds old or older, the system SHALL apply it, so a session that stops receiving hook events (e.g. after its last `UserPromptSubmit`) returns to daemon-derived activity rather than being stranded at a stale state with its dispatch inbox blocked. |
| FR-TERMINAL-790 | A hook-derived activity change SHALL persist and broadcast through the same applier as a daemon-derived one, carrying the session's `hookDriven` flag on the broadcast payload, and SHALL flush the session's dispatch inbox on a transition to `idle` or `done`. |
| FR-TERMINAL-800 | The browser tab badge SHALL show the server's activity state for every session, hook-driven or not: seeded from the session's `listTerminalSessions` entry at load, updated by each `TERMINAL_ACTIVITY_CHANGE` broadcast, and re-read from `listTerminalSessions` on every `/ws/events` reconnect. The shared activity store that feeds task cards and the task terminal button SHALL be seeded and updated from the same sources. The browser SHALL NOT compute activity from PTY output, so a repaint the daemon suppresses (a resize or reconnect from another browser, device, or the server) cannot turn a tab `done`. |
| FR-TERMINAL-810 | WHEN `Stop` fires (non-subagent) carrying the `prompt_id` that a prior `UserPromptSubmit` tagged onto the written dispatch whose own `[engy-dispatch <id>]` marker it carried (which that `UserPromptSubmit` moved to `delivered`), the system SHALL settle that dispatch as `stopped` with a `stopReason` and `lastOutput` taken from `last_assistant_message` with control characters stripped before it reaches the terminal injection, and SHALL NOT mark it replied; a `Stop` for a turn that never delivered a dispatch, or for an unrelated turn, SHALL leave any outstanding dispatch untouched. |
| FR-TERMINAL-820 | A dispatch already settled (`replied` or `failed`) — including one settled by an explicit `terminal_reply` before its `Stop` hook fires — SHALL NOT be re-settled by a subsequent `Stop` hook. |
| FR-TERMINAL-830 | A dispatch settled by the `Stop`-hook safety net SHALL record `settledBy: 'hook'`; one settled by an explicit `terminal_reply` SHALL record `settledBy: 'reply'`; both values SHALL be stored on the dispatch row and returned by `terminal_collect`. |
| FR-TERMINAL-840 | WHEN `StopFailure` fires (non-subagent), the system SHALL record `{ type, message, at }` as the session's `lastFailure` and hold it out of dispatch delivery (`isDeliverable` returns false) until the earlier of: the session's next `UserPromptSubmit` or `Stop` (which clears `lastFailure` immediately), or 5 minutes elapsing since the failure (`STOP_FAILURE_HOLD_MS`, a fallback for a session that never turns again); `lastFailure` SHALL be exposed through the terminal session list. |
| FR-TERMINAL-850 | WHEN `SubagentStart` fires, the system SHALL add the reported `agent_id` to the session's active-subagent set and set `activeSubagents` to the set's size; WHEN `SubagentStop` fires, it SHALL remove that `agent_id`; an unmatched `SubagentStop` SHALL be a no-op, so the count never goes negative. `activeSubagents` SHALL be exposed through the terminal session list. |
| FR-TERMINAL-860 | WHEN persisted terminal sessions are restored at server boot, the system SHALL reset each restored session's `activeSubagents` to `undefined`, because the live active-subagent set is process-only and cannot be recovered, so a stale persisted count cannot desync from the next `SubagentStop`. |
| FR-TERMINAL-870 | WHEN a non-subagent hook event reports a `cwd` (`new_cwd` on `CwdChanged`) differing from the session's tracked directory, the system SHALL record it as `agentCwd`, persist it, and send the daemon a `{t:'cwd'}` command so the session's `HEAD` watch is re-resolved against that directory; `workingDir` SHALL be left as the spawn identity a respawn reuses. The system SHALL match `WORKTREE_BRANCH_CHANGED_EVENT` against `agentCwd ?? workingDir`, so a session whose agent entered a worktree reports that worktree's branch, and SHALL carry that tracked directory to the browser — in the `TERMINAL_BRANCH_CHANGE` broadcast for a live tab, and as `agentCwd` in the session listing for a tab rebuilt after a reload — so a surface that follows the agent, such as the link to a branch review, points where the agent is rather than where its terminal was opened. WHEN a lost session is respawned, the system SHALL clear `agentCwd`, because the new PTY starts at `workingDir` and the daemon reports that directory's branch immediately — a retained `agentCwd` would reject that report and strand the session on the branch of a worktree it has left. |
| FR-TERMINAL-880 | WHEN the daemon handles a reconnect for a session, it SHALL suppress that session's activity tracking for the full activity-suppress window, applied after any resize the reconnect performs, so the reattach redraw is not counted as the program doing work. A browser socket drops routinely (a backgrounded tab, a flaky network), and without this every reattached terminal settled to `done` and read as finished work. |
| FR-TERMINAL-890 | An activity tracker's output-suppression window SHALL never be shortened by a later, shorter suppression request, so the narrow window a resize sets cannot cancel the wider one a reconnect sets regardless of the order the two arrive. |
| FR-TERMINAL-900 | WHILE the user holds Ctrl+Alt, the browser SHALL number the terminals the visible terminal rail lists 1 to n, top to bottom in the rail's displayed order (after worktree, project and user grouping), wherever those terminals are listed; members of a collapsed user group are not listed and SHALL take no number, while worktree collapse SHALL NOT change numbers (FR-TERMINAL-980); terminals of in-app tabs that are not on screen SHALL take no number, and the numbers SHALL change when the rail order changes. WHEN a digit 1-9 is pressed with Ctrl+Alt held, the browser SHALL focus the terminal carrying that number; voice "focus terminal N" SHALL use the same numbers. Ctrl+digit and Alt+digit are reserved by browsers for their own tabs and cannot be used. |
| FR-TERMINAL-910 | The terminal rail SHALL carry a grouping checkbox, on by default, persisted and shared across in-app tabs and browser tabs. WHILE it is off, the rail SHALL list the terminals flat in dock order (user groups still gather their members, see FR-TERMINAL-1010) instead of splitting them into per-worktree groups; Command Center's project grouping SHALL be unaffected. |
| FR-TERMINAL-920 | The terminal rail SHALL list terminals in the dock's panel order, except that a user group gathers its members at its first member's position (FR-TERMINAL-1010), so a tab reordered in the dock reorders the rail. WHEN the user drops a rail entry on the top or bottom edge of another entry, the system SHALL show an insertion line while dragging and SHALL move that terminal's dock panel before or after the target, which republishes the rail list — the rail SHALL hold no order of its own. |
| FR-TERMINAL-930 | WHEN a browser receives a `reconnected` snapshot, it SHALL resize its terminal grid to the snapshot's `cols`/`rows` before it resets the terminal and writes the snapshot, and SHALL re-assert its fitted size after the write completes, so a full-screen program's frame is never written into a grid of another size and any size gap reaches the PTY as a resize that makes the program repaint. |
| FR-TERMINAL-940 | WHEN `countAgentSpawnedSessions` counts live agent-spawned sessions against `AGENT_SPAWN_LIMIT`, the system SHALL NOT count sessions spawned by an agent review (`spawnedBy` `auto-review`), because an agent cannot close them with `terminal_close`. |
| FR-TERMINAL-950 | WHILE the PRs tab of a project is open, the default terminal scope SHALL ignore the `wt` search parameter, so the dock group key matches the group key of the review terminals (`projectGroupKey` with no worktree). |
| FR-TERMINAL-960 | WHEN a `terminal:focus` request is waiting for its terminal to take focus, and the user focuses a different text input outside a terminal before it does, the browser SHALL cancel the request and leave focus on that input; WHEN focus stays where the request came from, or moves to a terminal, the request SHALL still focus its terminal. |
| FR-TERMINAL-970 | WHEN the user starts a rename from the terminal rail or a dock tab, the rename input SHALL start from the terminal's name (FR-TERMINAL-2200): its manual rename (`renamedLabel`) if set, otherwise Claude's session title, otherwise the scope label, and SHALL treat a commit equal to that value as no change. |
| FR-TERMINAL-980 | WHEN the user activates a worktree header in the terminal rail's expanded list, the system SHALL collapse or expand that group; WHILE a group is collapsed, its header SHALL show the number of hidden terminals and an attention indicator if any hidden terminal's `needsAttention` is set. Collapsed state SHALL persist per group and be shared across in-app tabs and browser tabs; it SHALL only hide rows, never change dock order or terminal numbering, and the narrow dots rail SHALL ignore worktree collapsed state. |
| FR-TERMINAL-990 | WHEN the user picks a PNG, JPEG, GIF or WebP image of at most 5 MB from the Upload image button in the mobile `⋯` key column, the system SHALL write its bytes unchanged to `<workingDir>/.engy/paste/` of that session — inside the coder workspace for an isolated coder session, on the host otherwise — next to a `.gitignore` that ignores everything there, and SHALL paste the file's absolute path into the terminal as a bracketed paste without sending Enter; IF the image has another type or is larger than 5 MB, THEN the system SHALL show an error and write and paste nothing. |
| FR-TERMINAL-1000 | WHEN the user drops a rail entry on the middle of another entry in the expanded list, the system SHALL put both terminals in a new group, or add the dropped terminal to the target's group; an edge drop SHALL give the dropped terminal the target's group, so a drop beside an ungrouped terminal takes it out of its group. WHEN the user drops a terminal on a group header, the system SHALL add it as the group's last member, or, on the header's top edge, place it above the group and outside it. The collapsed dots view SHALL offer no middle zone, so it cannot make a group; its edge drops follow the edge-drop rule above. |
| FR-TERMINAL-1010 | The rail SHALL show each group inside its worktree section at the position of its first member, with its members in dock order, a name the user can rename by double-click (the new name SHALL reach every member, in every section), and a collapse control whose state is kept per browser; a collapsed group SHALL hide its members in both the expanded list and the dots view. WHILE worktree grouping is on, a drop SHALL NOT group terminals from different worktrees or projects; it SHALL only sort them. A group with no members SHALL disappear. |
| FR-TERMINAL-1070 | WHEN the user parks a live Claude terminal, the system SHALL send the daemon a kill, mark the session dormant with an `idle` activity state, keep its metadata and persisted row (the daemon's later exit SHALL NOT tear it down), send attached browsers `{ t: 'exit', parked: true }` before closing them so their sockets do not reconnect, fail its unsettled dispatches, and SHALL NOT stamp `closedAt` on its history row. |
| FR-TERMINAL-1072 | IF a browser connects for a dormant session without `restore=1`, THEN the system SHALL answer `{ t: 'exit', parked: true }`, close the socket, and SHALL NOT spawn a PTY, so only the user's restore action resumes the agent. |
| FR-TERMINAL-1073 | IF a daemon sync lists a dormant session as alive, THEN the system SHALL send the daemon a kill for it; WHILE a session is dormant, activity updates SHALL NOT change its state. |
| FR-TERMINAL-1075 | IF a park targets a session that is not a Claude terminal, was spawned by an agent, has no `Stop` yet (nothing to resume), or no daemon is connected, THEN the system SHALL refuse the park with an error and leave the session running. |
| FR-TERMINAL-1080 | WHEN `Stop` fires (non-subagent), the system SHALL store the payload's `transcript_path`, the `last_assistant_message` capped at 4000 characters, and the time, so a later park can build a brief. |
| FR-TERMINAL-1085 | WHEN a session is parked, the system SHALL read the last 1 MiB of its transcript through the daemon and store as its brief the newest `away_summary` entry not older than the last `Stop`; IF there is no such entry or the read fails, THEN the system SHALL use the stored last reply. |
| FR-TERMINAL-1090 | The terminal rail, and the mobile terminal list, SHALL show dormant sessions apart from the live list, in a Parked group at the bottom that starts collapsed and shows a count, SHALL group them inside it the same way as the live list (by worktree, by project too in the Command Center dock's mobile list, and in the rail also by rail group, with collapse state apart from the live headers) but without the project's new-terminal and new-task actions, SHALL give them no number, and SHALL return a restored session to its rail group, which parking does not change. |
| FR-TERMINAL-1095 | WHILE a session has a brief, the browser SHALL show it on the stopped placeholder and in the hover text of its rail entry and dock tab; WHEN the session is restored, the system SHALL clear the brief. |
| FR-TERMINAL-1020 | WHEN the browser posts `{ sessionIds, group }` to `/api/terminal/sessions/group`, the server SHALL store `group` (`{ id, name }`, name trimmed; `null` removes it) on each listed session's metadata, persist it so it survives a server restart, return it in the session list, and broadcast a `regrouped` sessions change so every open browser applies it without a reload. It SHALL answer 400 for a malformed body and 404 when none of the sessions exist. |
| FR-TERMINAL-1060 | WHEN a focus request on desktop targets a terminal in a collapsed dock of the on-screen tab, the system SHALL expand that dock, for a live or a dormant terminal. WHEN a focus request on mobile fires while its sheet is closed, the system SHALL open the shell sheet for a shell session, otherwise the Claude sheet, and SHALL focus the terminal after the sheet loads its sessions. |
| FR-TERMINAL-2020 | WHEN the browser rolls terminal activity up per project, the system SHALL key the counts by workspace slug and project slug, so projects with the same slug in different workspaces each show only their own sessions. |
| FR-TERMINAL-1100 | WHEN the user presses Ctrl+` with focus anywhere, a terminal included, the browser SHALL toggle the terminal sidebar, on a phone layout the terminal overlay, and SHALL NOT send the key to the PTY; WHEN the sidebar collapses, focus SHALL leave the terminal. |
| FR-TERMINAL-1110 | WHEN the user presses Ctrl+Alt+`, the browser SHALL focus the active terminal of the visible rail, or SHALL release focus WHILE a terminal has it. WHILE a terminal has focus, a Ctrl+letter shortcut SHALL go to the terminal and not to the app. |
| FR-TERMINAL-1120 | WHEN a terminal spawns with a `taskId`, a `taskIds` list (bulk implement) or as a worker of a caller that has task links, the system SHALL link each of those tasks to the session in `task_sessions`, keyed by the conversation id (`resumedFrom ?? sessionId`) so every resume of the conversation shares the links. |
| FR-TERMINAL-1130 | WHEN an agent connected at `/mcp/<terminalSessionId>` calls `updateTask` on an existing task, the system SHALL link that task to the caller's conversation id and refresh the link's `lastSeenAt`. Reads (`getTask`, `listTasks`), `createTask`, anonymous `/mcp` callers and UI edits SHALL NOT create a link. |
| FR-TERMINAL-1140 | WHILE a history row's session is linked to a task, the system SHALL exclude it from the 50-row per-workspace prune and from that cap's count. |
| FR-TERMINAL-1150 | The terminal top bar SHALL show every task linked to the session, the task the terminal opened for first and the rest by most recent link, each one opening its task. |
| FR-TERMINAL-1180 | WHEN the daemon spawns a session with a `command`, it SHALL pass the command to the shell as an argument, run it after the shell init (and after `cd` to the working directory in a devcontainer or Coder workspace), then print the agent end marker (FR-TERMINAL-2420), replace it with an interactive shell, and SHALL NOT write the command into the PTY, so a prompt printed by shell init cannot consume part of it. |
| FR-TERMINAL-1210 | WHEN a browser opens `/t/<sessionId>` for a live or dormant session, the system SHALL resolve it with `terminal.resolveLink` and replace the tab's location (no history entry, no `/t/` tab left behind) with `/w/<workspace>/projects/<project>?terminal=<sessionId>` (or `/w/<workspace>?terminal=<sessionId>` when there is no project), adding `wt=<branch>` when the session's `groupKey` names a worktree. The workspace, project and worktree SHALL come from the session's `groupKey`, not from its tracked branch. WHEN another in-app tab already shows that project and worktree, that tab SHALL keep its section, receive the `terminal` param, and the `/t/` tab SHALL close. WHEN a workspace page loads with a `terminal` param, the system SHALL remove the param by replace navigation, reveal the dock that holds the session (the right dock; the bottom dock for a `shell:` group key; the matching sheet on mobile) and dispatch `terminal:focus` once per tab; a dormant session SHALL only be focused, never restored. WHEN no terminal manager of the tab confirms the focus within 10 seconds, the system SHALL show a toast that the view does not list the terminal; a session whose group key is `worktree:<workspace>` (outside Command Center) is never listed by a project dock and gets this toast. |
| FR-TERMINAL-1220 | WHEN `/t/<sessionId>` or a `terminal` param names a session that is not live, the system SHALL look up that exact id in `terminalSessionHistory`. WHEN history has a row, the system SHALL show a toast that the terminal is closed, with a Resume action when a resume entry exists. WHEN no live session and no history row has that id, `terminal.resolveLink` SHALL return `null` and the system SHALL show "No live terminal or saved history for this id."; this includes a closed resumed session, because its history row is keyed by the agent conversation id. A live session with no workspace SHALL get the same result. WHEN the lookup fails or the id cannot be decoded, the system SHALL show a clear error or the same not-found message. |
| FR-TERMINAL-1230 | WHEN a browser input frame with real keystrokes reaches a session's relay (not an xterm focus-in/out, cursor-position/device report, mouse report or OSC reply), the system SHALL stamp `lastHumanInputAt` on the session; WHILE that stamp is under 5 seconds old, delivery of dispatches, settled-notices and live comments to that session SHALL hold, and the system SHALL retry the flush when the hold ends, for dispatches, notices and live comments alike; the same hold SHALL apply for 2 seconds after any server paste (dispatch, notice or comment), so two flushes never paste before the delayed Enter, and until the end of a StopFailure hold. |
| FR-TERMINAL-1240 | WHEN `terminal.setOrchestrator` is called for a live agent terminal, the system SHALL set or clear `orchestrator` on its session meta, persist it, and clear it from every other session of the same workspace and project so at most one terminal per project holds the role; it SHALL refuse unknown, dormant and plain-shell sessions, and no MCP tool SHALL set it. |
| FR-TERMINAL-1250 | WHEN `terminal.listWorkers` is called, the system SHALL return every live agent terminal with `connected`, `orchestrator` and `agentExited`. |
| FR-TERMINAL-1260 | WHEN `terminal.startOrchestrator` is called with a workspace slug, and optionally a project slug, worktree branch and working dir from the current dock, the system SHALL spawn an agent terminal at that project's scope (workspace scope without a project slug), in the given working dir or else the first workspace repo, with an orchestrator brief as its initial prompt, mark it as the orchestrator, and not connect it as a dispatch worker; it SHALL refuse an unknown workspace, an unknown project, an agent type deactivated in the workspace, and a missing daemon. |
| FR-TERMINAL-1270 | WHEN the user clicks the orchestrator button in a terminal dock, and a live agent terminal of the dock's workspace and project holds the orchestrator role, the browser SHALL focus that terminal and SHALL NOT change any role; WHEN no live terminal of that project holds the role, the browser SHALL call `terminal.startOrchestrator` with the dock's scope at once, with no menu, and focus the new terminal. The button SHALL show amber WHILE the active terminal is the orchestrator. |
| FR-TERMINAL-1290 | WHILE a live terminal of a project holds the orchestrator role, the terminal rail SHALL list it first in that project, in the per-project rail: its worktree group SHALL come first, it SHALL lead that group, and it SHALL show outside any user rail group; activity, dock order, new terminals and user groups SHALL NOT move it down, and the Ctrl+Alt numbers (FR-TERMINAL-900) SHALL follow the same order. `GET /api/terminal/sessions` and the `TERMINAL_WORKERS_CHANGE` broadcast SHALL carry `orchestrator`, so a role change reorders the rail at once. |
| FR-TERMINAL-1300 | WHEN a `Notification` sets a session's `needsAttention` (FR-TERMINAL-730) and the mark was not already set, the system SHALL broadcast `TERMINAL_ATTENTION` once with the session id, `sessionWorkspaceSlug`, `projectSlug`, a label (renamed label, else last title, else scope label) and the hook's `message` when present. |
| FR-TERMINAL-1310 | WHEN the browser receives `TERMINAL_ATTENTION`, or a `QUESTION_CHANGE` with action `created`, WHILE browser notifications are turned on, permission is granted and the Engy page is hidden or not focused, the browser SHALL show one OS notification that names the session (or the question's task), tagged per session or task so several Engy tabs replace each other's notification. WHEN the user clicks it, the browser SHALL focus Engy and focus that terminal WHEN it is in the visible dock (collapsed rail groups included), else open `/t/<sessionId>` in a new tab; for a question with a task it SHALL open that task's question dialog, for a question with no task it SHALL open that session's question dialog, and for a question with neither it SHALL only focus Engy. |
| FR-TERMINAL-1320 | The desktop header's "More actions" menu SHALL show an "Agent notifications" checkbox. It SHALL be hidden when the browser has no Notification API, and disabled with a reason WHILE the page is not a secure context or permission is denied. Notifications SHALL be off until the user turns them on with the toggle, even WHEN the origin already has permission. The first click SHALL ask for permission when it is not yet granted; after that the toggle SHALL switch notifications on and off and the choice SHALL persist in the browser. |
| FR-TERMINAL-1330 | WHERE the server sends an `agentToken` in a terminal `spawn` frame (token mode), the system SHALL set `ENGY_MCP_TOKEN` to it in the environment of that terminal session (the PTY env for host sessions, `--remote-env` for devcontainer sessions, `-e` for coder sessions), SHALL NOT pass the daemon's master token (`ENGY_AUTH_TOKEN`) or its daemon secret (`ENGY_DAEMON_SECRET`) to the session, and the agent command the server builds SHALL NOT contain the token. |
| FR-TERMINAL-2320 | WHEN the daemon spawns a terminal session, the system SHALL NOT pass any `ENGY_*` variable or `AUTH_SECRET` from the daemon's own environment to the session, so a prod daemon's login, origin, data-dir and server settings do not reach a `pnpm dev` or other tool run in that terminal; the session SHALL get only its own `ENGY_MCP_TOKEN`, `ENGY_MCP_URL` and `ENGY_HOOK_URL` (FR-TERMINAL-1330, FR-TERMINAL-1970), and every other daemon variable unchanged. |
| FR-TERMINAL-1340 | WHEN the session mod POSTs to the hook URL and `ENGY_MCP_TOKEN` is set, the mod SHALL send it as the `x-engy-token` header. IF a request to `/api/voice/*` or `/api/terminal/*` fails the auth check, or a request to `/hooks/<sessionId>` carries neither the master token nor that session's agent token, THEN the server SHALL answer `401` before it runs the handler. |
| FR-TERMINAL-1350 | IF a terminal spawn or any Coder operation names a Coder workspace that does not start with a letter or digit, or that holds a character other than letters, digits, `.`, `_`, `-` and `/`, THEN the daemon SHALL refuse it before it runs `coder`, because `coder` would read a leading `-` as its own flag. |
| FR-TERMINAL-1360 | WHEN the system pastes text into a terminal (dispatch, reply notice, comment feedback, composed text, or a clipboard paste in the browser), it SHALL first remove every control character except newline and tab (and carriage return for browser text, which it sends as the line break), so that the text cannot end the bracketed paste and arrive as raw keystrokes. |
| FR-TERMINAL-1470 | WHEN an agent command is built with `userSettingsOnly`, the Claude command SHALL carry `--setting-sources user` next to its permission flag. |
| FR-TERMINAL-1970 | WHERE the server sends `mcpUrl` and `hookUrl` in a terminal `spawn` frame, the system SHALL set `ENGY_MCP_URL` and `ENGY_HOOK_URL` to them in the environment of that terminal session (the PTY env for host sessions, `--remote-env` for devcontainer sessions, `-e` for coder sessions), so that a plain shell or a hand-run `claude` in an Engy terminal reaches the session's own `/mcp/<sessionId>` and `/hooks/<sessionId>` with `ENGY_MCP_TOKEN`. |
| FR-TERMINAL-1980 | WHEN the server sends a terminal `spawn` frame (browser spawn, respawn, or server-spawned agent), the system SHALL include `mcpUrl` (`<origin>/mcp/<sessionId>`) and `hookUrl` (`<origin>/hooks/<sessionId>`), taking the origin from the MCP URL in the session command and falling back to `http://localhost:<PORT>` when the command has none (a plain shell). |
| FR-TERMINAL-2000 | WHEN the server loads persisted terminal sessions at start, the system SHALL remove an inline `ENGY_MCP_TOKEN='…'` prefix from each stored command, SHALL replace an inline Codex `mcp_servers.Engy.http_headers…x-engy-token…` override with the `env_http_headers` form that reads `ENGY_MCP_TOKEN`, and SHALL persist the cleaned command. |
| FR-TERMINAL-2010 | WHEN the system pastes text into an agent terminal, it SHALL make the first character of the paste a letter, a digit or `[`: a dispatch puts its `[engy-dispatch <id>]` contract line before the message, and any other text that opens with another character gets the prefix `[engy] `, so a caller cannot start the paste with `!` or `/`. |
| FR-TERMINAL-2030 | The tab strip SHALL show a Command Center tab, labelled `CMD`, first at all times, outside the scrolling tabs, that shows the terminal board at `/terminals` with the page title "Command Center". It SHALL have no close control, and close, close others, close to the right, close all and the close shortcut SHALL NOT remove it. WHEN a navigation inside the Command Center tab targets another path, the system SHALL open that path in a project tab (an open tab of the same project and worktree, else a new one) and keep the Command Center tab on the board; WHEN another tab navigates to `/terminals`, the system SHALL focus the Command Center tab and leave that tab unchanged. The project overview SHALL NOT show a terminal board. |
| FR-TERMINAL-2040 | The terminal board SHALL show one lane per project of every workspace that has a live session, and no lane for a project without one, in workspace order with the default project first, named by the workspace for a default project and `workspace / project` otherwise, with its live session count and the count of sessions that need the user ("N waiting on you") WHEN there are any. Each lane SHALL list its live sessions that have a workspace and project as cards in terminal order (the order of the terminal rail, FR-TERMINAL-900), never by status, so a card does not move WHEN its state changes. Each card SHALL show one status: Needs you WHILE its `activityState` is `waiting` or it needs attention, else Error WHILE it has a `lastFailure` or its last turn ended with `error` (FR-TERMINAL-2160), else Running for `active`, Done for `done`, and Idle otherwise. Dormant sessions and sessions without a project SHALL NOT show. The board SHALL show a legend of the status colors. WHEN the server broadcasts a sessions or activity change, or the events socket reconnects, the board SHALL refresh without a reload |
| FR-TERMINAL-2050 | A terminal board card SHALL show a number badge top left, the session name, the agent title and the branch as in FR-TERMINAL-2200, how long ago its `activityState` last changed (its failure in Error) as relative time ("just now", "5m ago", "2h ago", "3d ago") that refreshes while the board is open, with the full date and time on hover, and a context line: the `attentionMessage` (else "Waiting for input") in Needs you, the failure message (else its type) in Error, otherwise the turn end of FR-TERMINAL-2210. Its hover text SHALL hold all of these lines in full. Its border SHALL take the color of its status, the colors of the rail's terminal icons (Needs you amber, Running blue, Done green, Idle grey, Error red), and the badge SHALL look like that status's rail icon. The badge SHALL show the terminal's rail number (FR-TERMINAL-900) WHILE the dock lists the terminals, else the card's position on the board, and a dot for a terminal the rail hides in a collapsed group. A lane's left edge SHALL carry a color that is fixed per workspace and project. WHEN the user clicks a card, the system SHALL focus that session in the board's side dock (FR-TERMINAL-2090) and SHALL keep the Command Center tab on the board. |
| FR-TERMINAL-2060 | WHEN the user clicks a board row's New terminal button, the system SHALL open one new terminal in the board's side dock (FR-TERMINAL-2090) with that project's scope on its default branch, and SHALL keep the Command Center tab on the board. The button SHALL be disabled until the workspace and project have loaded. A row, and so its button, exists only WHILE its project has a live session (FR-TERMINAL-2040). |
| FR-TERMINAL-2080 | WHEN a session is created or its `activityState` changes, the system SHALL store the time as `activityStateAt`. WHEN a `Notification` of an attention type arrives, the system SHALL store its `message` as `attentionMessage`, also WHILE the mark is already set, and SHALL clear it WHEN `needsAttention` clears. WHEN a `StopFailure` is recorded, the system SHALL broadcast `TERMINAL_ACTIVITY_CHANGE` for the session. `GET /api/terminal/sessions` SHALL carry `activityStateAt`, `attentionMessage` and `lastFailure`. |
| FR-TERMINAL-2090 | The Command Center tab SHALL show a resizable side dock beside the terminal board that holds every live (not dormant) terminal session of every workspace and project, and SHALL start with the dock collapsed. WHEN a card click or a New terminal button needs the dock, the system SHALL expand it and then focus or open the terminal. WHEN any terminal dock is asked to open a terminal before it has restored its sessions, it SHALL open the terminal after the restore. The dock's own add button SHALL be disabled, and an empty dock SHALL point to the board. |
| FR-TERMINAL-2110 | WHEN a hook sets a session's activity state to `idle`, the system SHALL send `{ t: 'ack', sessionId }` to the daemon, so the daemon's activity tracker also settles to idle and the next daemon sync does not bring back `done`. |
| FR-TERMINAL-2120 | The system SHALL leave shell-dock sessions (group key with the `shell:` prefix) out of the per-project activity counts: `GET /api/terminal/activity` SHALL omit them, and each terminal-activity change for one SHALL carry `shell: true`, which the browser's project-activity store SHALL treat as a removal. |
| FR-TERMINAL-2130 | WHILE an output-suppression window is open, the daemon activity tracker SHALL NOT start a burst from output, but SHALL restart the quiet timer of a burst already in progress for each output chunk, so a session that keeps printing through a resize or reconnect does not settle to `done` mid-stream. |
| FR-TERMINAL-2140 | The session mod SHALL POST `{ hook_event_name: 'TurnStart' }` on `turn.start` and `{ hook_event_name: 'TurnComplete', reason }` on `turn.complete` (`reason` = `answer`, `aborted`, `refusal` or `error`) to the hook URL, for the main loop only (no `agentId`). |
| FR-TERMINAL-2150 | The session mod SHALL forward `PostToolUse` and `PostToolUseFailure` with only `hook_event_name` and `agent_id`, never the tool input or result. |
| FR-TERMINAL-2160 | WHEN `TurnStart` arrives, the system SHALL mark the session turn-driven with a running turn and set `active`. WHEN `TurnComplete` arrives, the system SHALL store its reason as `lastTurnEnd`, and end the running turn; it SHALL keep the state for an `answer` WHEN the state is already `done` (from `Stop`) or `idle`; otherwise it SHALL clear the attention mark and set `done` for `refusal` or `error`, and `idle` for `aborted` (the user interrupted it) and for an `answer` with no `Stop` before it (Escape on a permission prompt). A non-subagent `Stop` SHALL also end the running turn. An unknown reason SHALL read as `answer`. |
| FR-TERMINAL-2170 | WHILE a session is turn-driven, the system SHALL ignore relay `{t:'act'}` messages; a daemon sync SHALL change its state only from `active` to a quiet state (a turn end lost while the server was away), and a focus ack SHALL NOT set `idle` while its turn is running. WHEN a new agent process starts (`SessionStart` with source `startup` or `resume`, or a respawn), the system SHALL clear turn-driven, so relay inference applies until the next turn event. |
| FR-TERMINAL-2180 | WHEN a non-subagent `PostToolUse` or `PostToolUseFailure` arrives WHILE the session's turn is running, the system SHALL clear its attention mark and, if its state is `waiting`, set `active`, because a tool that ran means the prompt was answered. |
| FR-TERMINAL-2190 | WHEN `SessionStart` or a non-subagent `UserPromptSubmit` carries `session_title`, the system SHALL store it, cleaned as in FR-TERMINAL-720, as `sessionTitle`; the session list SHALL return `sessionTitle` and `lastTurnEnd`, and each terminal-activity change SHALL carry both, so open tabs update without a reload. |
| FR-TERMINAL-2200 | The rail hover, the "all terminals" dropdown and board cards SHALL show three lines: the name (manual rename, else Claude's session title, else the scope label), then the agent title (`oscTitle`) WHEN it differs from the name, then the branch. The rail button's accessible name SHALL be the name followed by the agent title, and the dock tab's tooltip SHALL show the agent title first. |
| FR-TERMINAL-2210 | WHERE a board card with the Done or Idle status has a `lastTurnEnd` of `aborted` or `refusal`, its context line SHALL be `Interrupted` or `Refused`. WHERE a card has the Error status with a `lastTurnEnd` of `error` and no `lastFailure`, its context line SHALL be `Turn ended with an error`. |
| FR-TERMINAL-2220 | Each lane of the terminal board SHALL collapse to its header row and expand again from it, and the system SHALL remember the collapsed lanes in the browser. |
| FR-TERMINAL-2230 | On mobile, the Command Center tab SHALL open its terminals in a full-width sheet below the identity bar, with a close button and the title "Command Center" in its header, like the terminal sheet of a project page; the board SHALL leave no gap beside it. A card click or New terminal SHALL run after the sheet's terminals have mounted. WHILE another tab is active, the sheet SHALL be hidden and SHALL keep its terminals and the active terminal, so returning to the Command Center tab shows the terminal that was open. |
| FR-TERMINAL-2240 | WHEN the user presses Alt+Left or Alt+Right in a browser terminal with no other modifier, the browser SHALL send the word-motion code to the PTY: `ESC b` / `ESC f` on Apple platforms (macOS, iPhone, iPad), and `ESC[1;5D` / `ESC[1;5C` elsewhere, and SHALL cancel the key event so the browser does not go Back or Forward. WHEN the user presses Alt+Up or Alt+Down off Apple platforms, the browser SHALL send `ESC[1;5A` / `ESC[1;5B`. Shells such as zsh do not bind the `ESC[1;3x` codes that xterm 6 sends for these keys. |
| FR-TERMINAL-2250 | WHEN a skill whose frontmatter sets `gate: true` is expanded for the model (typed, called through the Skill tool or preloaded), the session mod SHALL record the session's current turn count for that skill. The mod SHALL count one turn for each prompt the user sends (origin `composer`, `bridge` or `sdk`), also when it is typed while a turn runs. Gates with the same name without the plugin prefix SHALL share one entry. |
| FR-TERMINAL-2260 | WHILE at least one gate skill has run in the session, the session mod SHALL show one dim row above the Claude Code prompt that lists each gate by its skill name without the plugin prefix, followed by `this turn`, `1 turn ago` or `N turns ago`. WHILE no gate skill has run, or WHILE a survey shows above the prompt, the mod SHALL show no row. |
| FR-TERMINAL-2270 | WHILE a board card's session is the active terminal of the Command Center dock, that card SHALL show as selected (a muted background, a primary-color inner ring and `aria-current`), and no other card SHALL. WHEN the dock's active terminal changes (a card click, a dock tab click, a new terminal), the selection SHALL move with it without a reload. |
| FR-TERMINAL-2280 | WHERE a new-terminal menu's default scope has a project, the menu SHALL offer "New Task"; WHEN the user picks it, the browser SHALL open the New Task dialog for that project in the same in-app tab, on any page of that tab, without navigating away. |
| FR-TERMINAL-2290 | Each project group in the Command Center dock's mobile terminal list, and each project row of the Command Center board, SHALL carry a new-task control beside its new-terminal control; WHEN the user activates it, the browser SHALL open the New Task dialog for that group's or row's own project, also when that project is in another workspace. |
| FR-TERMINAL-2300 | Each terminal board card SHALL carry a close control, shown on hover or keyboard focus on a device that can hover and at all times otherwise, that does not focus the card's session. WHEN the user activates it, the system SHALL ask for the same confirmation as the dock tab's close; WHEN the user confirms, the browser SHALL call `terminal.closeSession`, which SHALL kill the live session through the daemon and tear it down as a user kill does (exit frame to every open socket, `destroyed` broadcast with reason `killed`), so every dock drops its tab and the board drops the card, also WHILE the board's dock is not mounted. `terminal.closeSession` SHALL refuse a dormant session and, WHILE no daemon is connected, SHALL refuse and keep the session; a request for a session that no longer exists SHALL succeed. |
| FR-TERMINAL-2310 | WHEN a session's agent title (`lastTitle`, or `agentTitle` for a Claude session) changes, from the Stop hook or from an OSC title a browser reports, the server SHALL broadcast a `TERMINAL_SESSIONS_CHANGE` with action `retitled`, so the terminal board refreshes the card's agent title without a reload (FR-TERMINAL-2040). |
| FR-TERMINAL-2340 | WHERE a page's terminal dock can be maximized (the workspace pages, `/open` and the Command Center board), the dock header SHALL show a maximize control, and the `toggleTerminalMaximize` shortcut (Ctrl+Shift+\`) SHALL work also while a terminal has focus. WHEN the user activates it, the browser SHALL hide the page column beside the dock, let the dock fill that width, and hide the dock's resize handle; WHEN the user activates it again, the browser SHALL show the page column and restore the dock's stored width. WHEN the user activates it while the dock is collapsed, the browser SHALL expand the dock maximized. WHILE the dock is collapsed, the page column SHALL show. WHILE the dock is maximized, a page's left panel SHALL hide too. WHEN the bottom shell terminal opens (Ctrl+J, its toggle, or a `/t/<id>` link to a shell session), the browser SHALL leave the maximized state so the shell terminal shows. The browser SHALL keep the maximized state in localStorage across reloads. |
| FR-TERMINAL-2350 | WHEN the user drags a terminal dock's resize handle, the browser SHALL let the dock grow up to the layout width minus 320 px (kept for the page column, the terminal rail and the resize handle), with no fixed upper limit, and SHALL keep a stored width above any former limit on reload. |
| FR-TERMINAL-2360 | WHILE a terminal session has unanswered `askQuestion` questions, its expanded terminal rail row, its mobile terminal list row and its CMD board card SHALL show an amber question button with the count, and its collapsed rail dot SHALL show an amber `?` mark; WHEN the user clicks the question button, the system SHALL open the question dialog for that session. |
| FR-TERMINAL-2370 | WHILE any `askQuestion` question is unanswered, the mobile terminal dock SHALL show its terminal list button, even with one terminal open, and the list SHALL show a Questions section at its top that lists each unanswered task or session group; WHEN the user taps an entry, the system SHALL open the question dialog for that group; WHILE no question is unanswered, the section SHALL be hidden. |
| FR-TERMINAL-2400 | WHEN a Bash call in a Claude session reports that it created a PR (`gitOperation.pr` with action `created`, not `changed: false`, and no error), the session mod SHALL POST a `PrCreated` event with only the PR number and URL, and the server SHALL record the PR once for the session, also for a subagent's call. IF the URL is not a `https://github.com/<owner>/<repo>/pull/<n>` URL, or no URL comes and the number is not a positive integer, THEN the server SHALL record nothing. WHEN no URL comes, the server SHALL take the repo from the GitHub origin of the session's tracked directory. |
| FR-TERMINAL-2410 | WHEN a browser connects with `runOnce=1`, the system SHALL spawn the PTY with the given command but SHALL NOT store the command in the session metadata, so a later respawn or restore spawns a plain shell and does not run the command again, and SHALL store the scope label as the session's fixed name, so the shell title does not replace it on the tab. |
| FR-TERMINAL-2420 | WHEN the command of a session ends, the script SHALL print a private marker (OSC 7717 `agent-exit`) before it starts the shell; WHEN the daemon first reads that marker, it SHALL send `{ t: 'agentExit', sessionId }`, and the server SHALL mark the session `agentExited` and persist the mark. |
| FR-TERMINAL-2430 | WHEN a daemon sync carries `agentExited`, the system SHALL set or clear `agentExited` on each live session to match the list; WHEN a session is spawned again, the system SHALL clear the mark. |
| FR-TERMINAL-2440 | WHILE the agent of a session has ended, the daemon SHALL drop input marked `agentOnly` and SHALL still pass other input to the PTY, so that text meant for the agent never reaches the shell. |
| FR-TERMINAL-2450 | WHEN the system spawns or respawns a host Claude terminal whose command carries the hook URL, it SHALL mark the agent as starting. WHILE an agent is starting, the system SHALL hold dispatches, game feedback and live comments for it and SHALL refuse a manual comment send to it, because Claude can show a startup prompt (such as the folder trust question) that a pasted Enter would answer. WHEN the first hook of the session arrives, the system SHALL clear the mark and try the held deliveries again after 3 seconds. IF no hook arrives in 30 seconds after the user pressed Enter in the terminal, THEN the system SHALL treat the agent as started, because without the Engy plugin no hook ever comes. |

## Sources

No prior knowledge found.
