# Terminal (Daemon Side)

Spawns and manages PTYs locally; relays I/O to the server over `/ws/terminal-relay`. See `../../CLAUDE.md` for daemon-level overview.

## Files

- `manager.ts` — `TerminalManager`: spawns PTYs (`spawnLocal` / `spawnInContainer` / `spawnInCoder`), relays I/O, manages suspend/resume, mirrors each PTY into an `@xterm/headless` terminal for snapshot resync.
- `session-manager.ts` — Typed `Map` wrapper over `PersistentSession`. Has an expire callback the manager wires up.
- `types.ts` — `SessionState = 'active' | 'suspended'`, `PersistentSession` shape (includes the headless `screen` + `serializeAddon`).

## Lifecycle

`active` → `suspended` on WS disconnect → `active` on reconnect (with snapshot resync via `reconnected` message). Sessions expire after the configured idle window — the expire callback sends `{ t: 'exit', sessionId, exitCode: -1 }` so the server can clean up its mirror.

`resize()` drops a resize to the size the mirror already holds. Panes re-assert their size on every activation (a session is shared, so another device may have resized the PTY), and most of those assertions change nothing — passing them on would cost the running program a SIGWINCH redraw each time.

## Compact message protocol

Server expects these literal short keys — **don't expand to verbose keys** (bandwidth-sensitive, schema is in `@engy/common`):

| Outgoing (to server) | Meaning |
|---|---|
| `{ t: 'o', sessionId, d }` | Output chunk |
| `{ t: 'exit', sessionId, exitCode }` | PTY exited / expired / blocked |
| `{ t: 'reconnected', sessionId, snapshot }` | Resume with a serialized terminal snapshot |
| `{ t: 'act', sessionId, state }` | Activity transition (`idle`/`active`/`waiting`/`done`) — for per-project badges; emitted even while suspended |
| `{ t: 'agentExit', sessionId }` | The agent command ended and the PTY is a plain shell now |

On connect the daemon also sends `{ t: 'sync', sessionIds, activity, agentExited }`.

**Agent-only input**: a shell runs after the agent ends (`runThenShell`), so text the server writes for an agent must never reach it. `runThenShell` prints a private OSC when the command ends, the screen parser sets `agentExited`, and input with `agentOnly: true` (`{ t: 'i' }`) is then dropped. Send server text that did not come from a keyboard with `agentOnly`. An agent the user starts by hand in that shell stays marked.

Use `this.sendToServer?.(JSON.stringify({...}))` — no helper today, but if you add one, keep the wire shape identical.

## Spawn modes

- Local shell: `spawnLocal` via `node-pty`.
- Every mode passes the spawn `command` to the shell as an argument (`runThenShell`). Never write it into the PTY: a shell startup prompt (oh-my-zsh's update `[Y/n]`) reads the typed bytes and the command loses its first character.
- The `command` is either an agent CLI command the web app builds or a custom action command the user wrote. Both run verbatim; the daemon does not parse or quote them. A custom action terminal is run-once: the server does not store its command, so a respawn gives a plain shell.
- Devcontainer: `spawnInContainer` shells out via `devcontainer exec --workspace-folder <folder> --config <devcontainerConfigPath(folder)>`, the same config path `ContainerManager.up()` used.
- Coder workspace: `spawnInCoder` uses `coder ssh --no-wait` with optional reverse port (`-R`) for server callback.

Every mode sets `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1` (PTY env locally, `--remote-env`/`-e` for devcontainer/coder) so CLAUDE.md, rules, and skills from `--add-dir` dirs — notably the project docs dir — load into agent context. Mirrored in the runner's `agent-spawner.ts`.

In token mode the server sends a per-session `agentToken` in the `spawn` frame (also on respawn), and every mode sets `ENGY_MCP_TOKEN` to it the same way. It is not the master token: it opens only that session's `/mcp/<id>` and `/hooks/<id>`. The daemon's own `/ws` and `/ws/terminal-relay` sockets use the daemon secret handshake, not a token. The daemon strips every `ENGY_*` variable and `AUTH_SECRET` of its own env from the session env (`hostEnv()`), so the master token, the daemon secret and the prod server config do not reach the session; the session's own `ENGY_MCP_*`/`ENGY_HOOK_URL` come from `sessionEnv()`. Stripping does not scope host sessions: a host shell runs as the same user and can read `ENGY_DIR/auth-token`. Only container and coder sessions are limited to the agent token. The Engy plugin's `.mcp.json`, its hook mod and Codex's `env_http_headers` read `ENGY_MCP_TOKEN`. Never put the token in the spawn `command`: the server stores the command with the session and `manager.ts` logs it. For devcontainer and coder the token is still in the local `devcontainer`/`coder` argv.

The `spawn` frame also carries `mcpUrl` and `hookUrl` (the session's own `/mcp/<id>` and `/hooks/<id>`). Every mode sets them as `ENGY_MCP_URL` and `ENGY_HOOK_URL`, so a plain shell or a hand-run `claude` in an Engy terminal connects to its session; without them the plugin's `.mcp.json` falls back to plain `/mcp`, which needs the master token.

`spawn()` refuses a `coderWorkspace` that `assertCoderWorkspaceName` (`../container/coder-manager.ts`) rejects, because `coder` reads a value that starts with `-` as its own flag (`--header-command=<cmd>` runs a command on the host).

**Security**: the permission-bypass guard (`DANGEROUS_FLAG_RE`) runs at the top of `spawn()` for **every** mode, gated on `!isIsolated` where `isIsolated = !!containerWorkspaceFolder || !!opts.coderWorkspace`. It blocks Claude Code's `--dangerously-skip-permissions` and Codex's `--dangerously-bypass-approvals-and-sandbox` on host; devcontainer and coder are considered isolated and pass. Any new spawn mode must either set one of those isolation flags or stay blocked; any new agent CLI's bypass flag must be added to the regex. The regex is not a complete policy: it does not catch `--permission-mode bypassPermissions`, Codex `--sandbox danger-full-access` / `--ask-for-approval never`, or `--yolo`, and the UI offers the first two on host as agent modes.

## Screen mirror (replay source)

- Each session owns an `@xterm/headless` terminal (`screen`, 10,000-line scrollback matching the browser xterm, resized alongside the PTY) fed every raw output chunk. On reconnect the daemon resizes the PTY and mirror to the `cols`/`rows` the server sends (the session's last known size — a mirror left at the spawn default serializes frames addressed to a geometry the pane does not have), flushes its write queue (`screen.write('', cb)`), and sends the `@xterm/addon-serialize` snapshot — never raw chunk history, whose cursor-relative TUI frames tear when replayed against a reset screen. Every session serializes `{ scrollback: SNAPSHOT_SCROLLBACK_LINES }` (5,000 of the mirror's 10,000 lines) — a resync after a refresh restores several browsers at once, so the depth is capped there. Do not key this on whether the session was spawned with a command: a full-screen program draws its frames on the alternate screen, which the serializer appends separately, so the normal buffer holds history either way.
- `@xterm/headless` is a UMD bundle: under Node ESM, `Terminal` is only reachable via the default import (`import headless from '@xterm/headless'`), not as a named export.
- Activity detection (`activity-parse.ts`) stays wired to the raw PTY stream, not the headless terminal's rendered state — that duplication with `web/` is intentional (common/ is types-only).

## Tests

- `agent-exit.test.ts` uses a real PTY and bash. Elsewhere `node-pty` is **mocked** in tests. Don't require a real PTY for unit tests — assert on the mock's spawn args and the sequence of `sendToServer` calls.
- Session-state transitions (`active` ↔ `suspended`, expiry) and buffer replay are the core invariants to cover.
- Coverage threshold is 90/85/90/90 across `client/src/**` except `src/index.ts`.
