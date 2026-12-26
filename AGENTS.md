# AGENTS.md

This file provides guidance to coding agents — Claude Code, Codex and the rest — when working with code in this repository. Claude Code reads it only while no root `CLAUDE.md` exists; the nested `CLAUDE.md` files below keep loading as they are.

## Project Overview

Engy is a single-user, AI-assisted engineering workspace manager for spec-driven development. It provides a permanent home for ongoing concerns (workspaces) and ephemeral scopes for bounded work (projects).

## Monorepo Structure

pnpm monorepo with Turborepo orchestration. Three packages:

- **`web/`** — Next.js 16 (App Router) + custom Node.js HTTP server. Contains both frontend UI and all backend services (tRPC API, WebSocket server, MCP server) on a single port.
- **`client/`** — Node.js daemon that runs locally on the developer's machine. Connects to `web/` via WebSocket. Handles path validation, file watching, and git operations.
- **`common/`** — Shared TypeScript types only (WebSocket protocol discriminated union). Zero runtime code.

Subdirectory `CLAUDE.md` files codify patterns at the point of use (auto-loaded when an agent works in that subtree):
- `web/CLAUDE.md`, `client/CLAUDE.md`, `common/CLAUDE.md` — package overviews
- `web/src/server/db/CLAUDE.md` — Drizzle schema & migration rules
- `web/src/server/trpc/routers/CLAUDE.md` — router authoring, compensating actions, broadcasts
- `web/src/server/mcp/CLAUDE.md` — MCP↔tRPC parity rules
- `web/src/server/ws/CLAUDE.md` — four endpoints, pending-map dispatch, broadcasts
- `web/src/components/CLAUDE.md` + `web/src/components/ui/CLAUDE.md` — component conventions & shadcn discipline
- `client/src/terminal/CLAUDE.md` — session lifecycle, compact wire keys, security guard
- `client/src/container/CLAUDE.md` — devcontainer + coder lifecycle, config generation
- `client/src/runner/CLAUDE.md` — agent process spawning across host/container/coder/remote modes

**If you spot drift between this file or any nested `CLAUDE.md` and the actual code — wrong file path, renamed helper, stale claim, missing rule — raise it to the user instead of silently working around it.** These files are the project's authoritative onboarding contract; correcting them is higher leverage than completing one task with a workaround.

## Commands

```bash
pnpm dev          # Dev: web + client with hot reload (tsx watch)
pnpm test:changed # Commit gate: only tests that uncommitted changes can reach
pnpm blt          # Push gate: build + lint + test + knip + jscpd
pnpm jscpd:report # Full clone inventory at 10-line granularity.
                  #   blt and lint fail only on clones of 30 lines or more.
                  #   Run this command to find smaller duplication.
                  #   It also enforces the 3% total budget in .jscpd.json.

# Production (PM2-managed, see ecosystem.config.js). Requires a prior `pnpm build`.
pnpm start        # Start web + client as two PM2 processes (engy-web, engy-client)
pnpm cycle-web    # Rebuild + restart ONLY engy-web with the web settings from .env; the daemon keeps running and
                  #   reconnects over WS (preserves live terminal/agent sessions)
pnpm stop         # Stop + remove both PM2 processes

# Single test file
cd web && pnpm vitest run src/server/trpc/routers/workspace.test.ts
cd client && pnpm vitest run src/ws/client.test.ts

# After schema changes
cd web && pnpm drizzle-kit generate
```

## Architecture

CRITICAL: The server never touches user repos directly. Any file system or git operation goes through the client daemon via WebSocket. This allows the server to run remotely while user repos stay local.


### WebSocket Protocol

Typed discriminated union in `@engy/common` (~40 message types spanning registration, file system, git, containers, agent execution, and terminal relay). Only one daemon expected; second connection replaces first. See `common/CLAUDE.md` for the protocol catalog and `web/src/server/ws/CLAUDE.md` for the request/response dispatch pattern.

## Environment Variables

| Variable | Package | Default | Description |
|---|---|---|---|
| `ENGY_DIR` | web | `~/.engy/` | Data directory (SQLite DB + workspace dirs) |
| `PORT` | web | `3000` | HTTP server port |
| `ENGY_MODS_PORT` | web | `PORT` + 1 | Port of the mod host (Engy mod pages). `pnpm dev` picks a free port |
| `ENGY_MODS_URL` | web | — | Public origin of the mod host, for access through a proxy such as a second `tailscale serve` entry |
| `ENGY_SERVER_URL` | client | `http://localhost:3000` | Server URL for daemon |
| `ENGY_DAEMON_SECRET` | web, client | `{ENGY_DIR}/daemon-secret` | Secret the daemon and server use to prove each other on `/ws` and `/ws/terminal-relay`. The server creates the file (0600). Set the same value on both sides when the server runs remotely |
| `ENGY_AUTH_MODE` | web | `token` | `token` or `none`. Token mode is the default on every bind host; `none` is an explicit opt-in for loopback only |

The bind host, login, origin and remote-daemon settings are in the README table and in `.env.example`.

Dev overrides go in `.dev.env` (gitignored, optional). `pnpm dev` takes the server config (`ENGY_DIR`, `ENGY_SERVER_URL`, `ENGY_BIND_HOST`, `ENGY_AUTH_*`, `ENGY_ALLOWED_ORIGINS`, `ENGY_MODS_URL`, `ENGY_LOGIN_*`, `AUTH_SECRET`) only from `.dev.env` and ignores it in the shell, so the prod config in an Engy agent terminal does not reach dev (`scripts/dev-env.mjs`). For other variables a shell value wins over `.dev.env`. `pnpm dev` (`scripts/dev.mjs`) sets `ENGY_DIR` to the absolute `web/.dev-engy/` for both web and client, or resolves a relative `ENGY_DIR` from `.dev.env` against `web/`, so dev never falls back to the prod `~/.engy`. `pnpm dev` always picks a free port — no need to edit `.dev.env` for worktrees. Read the running URL from the startup log line: `[dev] web + client running on http://localhost:<port>`.

The server generates `$ENGY_DIR/auth-token` on first start and logs `> Open once to sign in: http://<host>:<port>/?token=<token>`. Open that link once per browser (and per fresh `.dev-engy/`). The daemon does not use it: it reads `$ENGY_DIR/daemon-secret` on every connect attempt. `ENGY_MCP_TOKEN` in an agent terminal is a per-session token derived from it, not the master token. Playwright runs open `/?token=<token>` the same way.

**To run the app, always use `pnpm dev` and read its port from that log line.** Do NOT start `web`/`client` manually with inline `PORT=...`/`ENGY_DIR=...` prefixes.

**One dev instance per checkout, and every checkout can have its own.** Each worktree is a separate checkout, so a `pnpm dev` there takes its own free port, its own `.dev-engy/` (its own SQLite DB), its own `web/.next/dev/lock`, and its own daemon pidfile (`$ENGY_DIR/daemon.pid`, see `client/src/index.ts`) — it never collides with the main checkout's dev instance or with prod. What does collide is a **second** instance for the **same** checkout: the `.next` dev lock and the daemon pidfile are already held, so it fails. If a dev server is already running for this checkout, reuse it (find its port via its `[dev]` log line or the connected daemon's `ENGY_SERVER_URL`); Next hot-reloads code edits into it.

A worktree's `.dev-engy/` starts empty, so its app has no workspaces. Seed it by copying the main checkout's `.dev-engy/` before starting, or create one in the fresh instance (`workspace.create` over tRPC is quicker than clicking through the UI). Never run a dev server against the prod `~/.engy` (a port-3000 instance with no `ENGY_DIR` override is prod — leave it alone).


## Security

Anyone who can reach Engy can run commands on the host through the daemon. Treat every change to a request surface, a daemon handler or an agent spawn as security work. The operator guide is the README section "Network access & security".

- **Gate every new surface.** tRPC and MCP are gated for you. A Next route handler under `web/src/app/api/` must call `isFetchRequestAuthorized` itself; only the sign-in routes (`auth`, `session-token`) do not. A raw route in `web/server.ts` is gated only when `isRawEndpointDenied` in `web/src/server/lib/network-config.ts` covers its path, so add its prefix to `RAW_GATED_PREFIXES`. The one exception is `/game-feedback`: it checks its own game token in `web/src/server/game-feedback/http.ts`, and that token opens nothing else. `/api/media/` (`web/src/server/media/http.ts`) also checks its own requests, because `<img>` and `<video>` cannot send the token header: its cookie is an HMAC of the Engy token and only reads media files. A new WebSocket path must go through the `isRequestAuthorized` check in the upgrade handler. The mod host (`web/src/server/mods/host.ts`) is a second listener that takes no Engy token: each request and upgrade passes its Host and Origin checks, then needs the `engy_mods` session cookie, which only a one-time ticket from tRPC can set. Keep every new route there behind the same checks.
- **Keep the Host check on.** Only `/mcp` and `/hooks` skip `rejectDisallowedHttpHost`, because they run their own Host check, which also admits `host.docker.internal` in token mode. Do not add skips.
- **Tokens travel in headers only.** Use the `x-engy-token` header, or the `engy-token.<t>` subprotocol for a browser WebSocket. Never put a token in a URL, an agent command line or a log. The one exception is the one-time `?token=` sign-in link, which the app strips.
- **Agents get the session token only.** An agent terminal gets `ENGY_MCP_TOKEN`, which opens only its own `/mcp/<id>` and `/hooks/<id>`. Never pass the master token or the daemon secret to an agent. `client/src/terminal/manager.ts` gives the terminal no `ENGY_*` variable and no `AUTH_SECRET` from the daemon env, only the session's own `ENGY_MCP_TOKEN`, `ENGY_MCP_URL` and `ENGY_HOOK_URL`.
- **Contain every path.** Each daemon file, git and watcher handler checks its path with `assertDaemonRootAllowed` in `client/src/ws/client.ts`, and writes through the helpers in `client/src/ws/path-guard.ts`. The server checks with `assertWithinAllowedRoots` in `web/src/server/lib/path-security.ts`. Add the check to each new handler. Do not loosen a root to fix an "outside allowed workspace roots" error.
- **No shell strings.** Spawn processes with an argument array. An agent terminal command is a shell string, so quote every value in it. Refuse a user value that starts with `-` where it becomes a CLI argument (git refs, names, agent flags), or put it after `--`. The one other shell string is a custom action command (`.engy/actions.json` or the project `actions.json`, see `docs/system/features/project-management.md`). It runs as written, only when the user clicks its button, in the same terminal socket as a typed shell. Never run it without a click, and keep the full command visible in the button tooltip.
- **No bypass modes on the host.** `--dangerously-skip-permissions` and `--dangerously-bypass-approvals-and-sandbox` run only inside a devcontainer or Coder workspace, and never for an agent-started session.
- **Keep the CSP strict.** No inline script without the nonce, no `eval`, and no new script origins (`web/src/lib/csp.ts`). Load new assets from the app itself. `frame-src` allows only the mod host origin of the request. Mod pages get their own policy from `web/src/server/mods/page-policy.ts`: each source carries the mod's own `/m/<mod id>` path, the mod server cannot replace it, and each session cookie belongs to one mod. Keep all three. A mod server is untrusted: every answer and upgrade reply of it goes through the header filter in `web/src/server/mods/server-proxy.ts`. The one exception is the HTML and MDX doc preview (`web/src/components/editor/live-page-view.tsx`): it adds the nonce to the doc's scripts, so the doc can read and leak the page nonce, and it must keep its iframe `sandbox` without `allow-same-origin`.
- **Prove each refusal with a test.** A new gate or guard needs a test that the bad request is refused, plus the FR row in its area doc.

## Subagents
When spawning implementation subagents, pass `model: 'sonnet'` (Opus reserved for orchestration).

## Testing

Trophy testing pattern with BDD style — maximize vertical-slice integration tests, fill gaps with focused unit tests. No mocks for the database. BDD-style: `describe('feature') > describe('operation') > it('should ...')`. Tests colocated with modules (`foo.ts` → `foo.test.ts`). See package CLAUDE.md files for setup details and coverage thresholds.

## Feature Requirements (EARS FR baseline)

`docs/system/features/<area>.md` holds one doc per feature area. Each carries a `## Requirements` table of EARS functional requirements (`FR-<AREA>-<NNN>`) that is the **single source of truth** for that area's contracted behaviour; each FR id is tagged into its verifying test's title — `it('[FR-AREA-NNN] …')` — so `trace` / `engy:validate` report coverage. Conventions: `plugins/engy/skills/implement/references/ears-bdd.md`. Authoring/maintaining these docs is owned by the feature-writing skills — `/engy:feature-docs` (bootstraps or extends an area's baseline; sole owner of `system/features/*.md`) delegating to the `engy:feature-author` agent — never hand-author a new area doc.

**FRs ↔ tests are the fast index from feature to code.** Each FR id is a greppable literal living in both the requirements table and its verifying test's title, so you can jump between "what a feature guarantees" and "the code that implements it" without reading a whole area. To locate a feature: find its FRs (`trace({ workspaceId, sessionId })` coverage summary, or `search`), then `trace({ workspaceId, fr, sessionId })` for that FR's tagged tests + colocated source — the precise blast radius to start from. The reverse holds too: `trace({ workspaceId, file, sessionId })` lists the FRs a file already carries. Prefer this over blind grep whenever you need to find where a behaviour lives.

**Changing behaviour in an area means updating its FRs + test tags in the same change, not later:**
- **Find / read the area's FRs first** — they state the existing guarantees, already linked to tests/source. Discover them with `trace({ workspaceId, sessionId })` (coverage summary), `search({ filters: { scenarioIds: [...] } })`, or `/engy:knowledge-research`; then `trace({ workspaceId, fr, sessionId })` to reach a specific FR's tests/source instead of blind grep.
- **Contract unchanged** (reword/clarify) → edit the row in place, keep the id.
- **New or changed behaviour** → when implementing via `/engy:implement` (EARS-BDD mode) it allocates/updates the FR (through `engy:feature-author`) and tags the failing test for you; doing it by hand, allocate the next free `FR-<AREA>-<NNN>` (gap; never renumber or reuse) and tag the test that proves it.
- **Retired behaviour** → delete the row and its test tags (git is the audit trail).
- **A whole new area** → author it via `/engy:feature-docs` (sole owner of `system/features/*.md`), not by hand.
- Verify every path/symbol the doc cites; after editing any `system/features/*.md` run `engy:reindex` (collection `system`). A stale FR is drift — fix it like a stale CLAUDE.md.

## CRITICAL Quality Gates
These are non-negotiable:
1. Run `/engy:review` when done with changes
2. A commit by an agent runs `pnpm test:changed` through `.claude/hooks/pre-commit-blt.sh`. A push to main runs `pnpm blt` through `.githooks/pre-push`, and refuses a tree with uncommitted changes outside `docs/`. `pnpm install` sets `core.hooksPath`.
3. If UI changes, run `/ui-test` (`.claude/skills/ui-test`). It tests the change with `pnpm exec playwright-cli` on a fresh dev instance and checks UX and DX.
4. If you changed behaviour in a feature area, update its `docs/system/features/<area>.md` FRs and the `[FR-AREA-NNN]` test tags to match (see Feature Requirements above).

### Validation Setup
Just run `pnpm blt` — `verifyDepsBeforeRun` in `pnpm-workspace.yaml` installs any missing dependencies first, so no manual `pnpm install` is needed. Tests use in-memory SQLite directly — no server or port needed.

## Formatting

Prettier: semicolons, single quotes, trailing commas, 100 char width, 2-space indent.

## Commit Guidelines
- All commits must follow the Conventional Commits specification:
  ```
    <type>(<scope>): <subject>
    <BLANK LINE>
    <body>
    <BLANK LINE>
    <footer>
  ```
- type: feat, fix, docs, style, refac, chore
- Subject line should be concise (50 characters max)
- Body should explain the "why" behind the changes, not just the "what"
- DO NOT USE milestone or task IDs in commit messages. These are for project management only, not commit history.
