# Engy

**AI-assisted engineering workspace for spec-driven development.**

## What is Engy

Engy is a personal dev workspace for the **Specify → Plan → Execute → Complete** loop. Write specs, plan milestones, run AI agents against tasks, review diffs, send inline feedback to Claude Code, and keep the durable knowledge each project produces — all without leaving the app.

Everything is accessible to AI agents via a built-in MCP server, so the Claude Code CLI running in your terminal (or right inside Engy's own terminal) can read and write Engy data directly.

## Features

### Project Planning & Management

Plan your projects and break them into milestones and task groups. Start implementing a whole milestone, a single task group, or one task with a single click while you keep working on something else. Switch between git worktrees from the project header dropdown, and run a persistent Claude Code session in the side terminal that stays alive as you move around the app.

![Project overview with milestones and Claude Code running in the terminal rail](docs/screenshots/project-overview.png)

### Spec & Document Editor

Rich text editor for writing and reviewing specs, plans, and any markdown doc. Supports headings, tables, lists, code blocks, mermaid diagrams, @ file mentions, a live table-of-contents outline, and inline image previews. Non-markdown files render too. Open multiple documents side-by-side in dockable tabs.

![Spec editor with the rich text document view](docs/screenshots/docs-editor.png)

Leave comment threads anchored to any passage and send them straight to a running Claude Code terminal session — your agent gets the feedback without you leaving the editor.

![Inline comment thread anchored to a passage, ready to send to Claude Code](docs/screenshots/docs-comments.png)

### Mermaid Visual Editor

Mermaid diagrams are a first-class block: they render inline (with pan, zoom, and fullscreen) and open in a **visual flowchart editor** where you add, connect, rename, reshape, and delete nodes and edges without writing diagram syntax. Source and canvas stay in sync, and the markdown round-trips losslessly as a fenced ` ```mermaid ` block.

![Mermaid visual flowchart editor with source and canvas side by side](docs/screenshots/mermaid-visual-editor.png)

### Task Management

Three views for managing tasks:
- **Kanban** — Backlog / Todo / In Progress / Review / Done columns
- **Eisenhower Matrix** — prioritize by urgency and importance
- **Dependency Graph** — visualize task dependencies across layers

Tasks have IDs (T-1, T-2…), types (`human` / `ai`), status badges, and a planning sub-status. AI tasks can auto-implement when created or updated.

![Task kanban board with realistic tasks and Claude Code running](docs/screenshots/task-kanban.png)

### Diff Review & Inline Comments

Review uncommitted changes, commit history, and branch diffs with line-level commenting. Pick which repo and worktree to review from the header, leave inline comments on specific lines, and send the feedback directly to a running Claude Code session.

![Diffs tab with an inline comment on a specific diff line](docs/screenshots/diffs-review.png)

### Code Editor

A full-featured Monaco code editor over a unified file tree that spans your repositories. Syntax highlighting, minimap, `Cmd+P` "Go to File" quick-open, and a repo picker — browse and edit source right next to your specs and tasks.

![Monaco code editor with the repo file tree](docs/screenshots/code-editor.png)

### Knowledge & Memory

A durable knowledge layer that grows with each project. **Fleeting memories** are quick captures (`Cmd+Shift+M`, or written by AI agents) held as review candidates; **permanent memories** are curated notes — decisions, patterns, facts, conventions, insights — persisted as versioned markdown alongside the code that motivated them. Engy auto-links related memories, proposes promotion fields with the embedded LLM, and keeps each note browsable with subtype, confidence, tags, themes, and keywords.

![Memory browser with a permanent memory open in detail](docs/screenshots/memory-browser.png)

### Global Search

Press `Cmd+K` anywhere for a unified command-palette search across system docs, project docs, memory, and tasks. Hybrid ranking (BM25 + vector) with query-shape boosting — "why" queries surface decisions, `UPPER_SNAKE_CASE` finds canonical definitions — plus structured frontmatter filters.

### Claude Plans

Review AI-generated plans and send structured feedback to a running Claude Code session. Plan review is also embedded inline in the task dialog's Plan tab.

![Claude Plans page rendering a generated plan](docs/screenshots/claude-plans.png)

### Built-in Terminal

A persistent, multiplexed terminal lives in a side rail so you can keep Claude Code running while you navigate the app. Sessions survive browser disconnects and daemon reconnects (with output replay), multiple browser tabs can attach to the same session, and the rail shows per-session activity badges (idle / active / waiting / done). Tab titles update dynamically from the shell's OSC title, and you can rename, reuse, or close sessions from the rail.

![Built-in terminal rail running Claude Code](docs/screenshots/terminal.png)

### Mobile Support

Use Engy from your phone. The Kanban and Eisenhower views collapse into accordion lanes, diffs use a compact viewer, and the terminal exposes on-screen buttons for keys your soft keyboard hides — Tab, Esc, Ctrl, arrows, and a Mode button for Shift+Tab.

To install Engy as an app, open it in Chrome and pick **Install app** from the menu. Chrome offers this only over HTTPS or on `localhost`, so a plain `http://<tailscale-ip>:<port>` URL gets a home-screen shortcut instead. Use `tailscale serve` to get an HTTPS URL (see [Recommended: Tailscale](#recommended-tailscale)).

### DevContainers & Remote Agents

Engy ships a pre-configured DevContainer setup. Enable it from Workspace settings and the daemon generates the config (`devcontainer.json`, `Dockerfile`, and a firewall init script that locks outbound traffic to an allowlist) in `{ENGY_DIR}/.devcontainers/`, outside the container's mounts, so an agent in the container cannot change what runs on the host. Engy rewrites it on every start. Agents can also run in remote [Coder](https://coder.com) cloud workspaces. Build progress streams as terminal output.

Claude terminals get the Engy MCP server and session hooks from the `engy` plugin, so the plugin must be installed where Claude runs. A DevContainer uses the host's installed plugins through a read-only mount of `~/.claude/plugins`. A container started from an older `<docs dir>/.devcontainer/` config keeps running on that config: stop it and start it again so it picks up the generated one. In a Coder workspace, install the `engy` plugin (Claude Code 2.1.287 or later) and keep it at the same Engy version as the server. Without the plugin, a remote Claude terminal has no Engy tools and no session hooks.

### MCP Server

Built-in Model Context Protocol server at `/mcp` so AI agents (Claude Code CLI) can read specs, create and update tasks, manage project state, capture memories, run unified search, and trace requirements coverage with the `trace` tool — directly.

### Workspaces

Permanent homes for ongoing concerns, tied to one or more repositories where Claude Code runs implementations. Additional repos attach as extra directories. Organize projects, tasks, docs, and memory under one roof — and run project completion to archive a finished project (surfacing any unpromoted memories for review first).

### Notifications

Get notified when a plan is ready for review or other events need your attention.

## Skills

Engy ships as a Claude Code plugin (`engy`) with skills that drive the full development loop from your terminal.

Install the marketplace:
```bash
/plugin marketplace add <cloned repo path>
```

Install the `engy` plugin, then run skills like:

| Skill | What it does |
|---|---|
| `/engy:write-spec` | Create or validate an SRS from source documents |
| `/engy:milestone-plan` | Break a spec into milestones, task groups, tasks, and dependencies |
| `/engy:plan` | Write a validated plan for a single task |
| `/engy:validate-plan` | Check a plan against its parent spec for alignment and gaps |
| `/engy:implement` | Implement a single task |
| `/engy:implement-milestone` | Orchestrate an entire milestone across task groups in parallel |
| `/engy:review` | Code review with auto-detected scope and severity-tagged findings |
| `/engy:investigate` | Explore a codebase concern and capture it as a tracked task |
| `/engy:workspace-assistant` | Quick task tracking — log bugs, create one-off work items |
| `/engy:good-morning` | Summarize work in progress across all workspaces, with a link to each session |
| `/engy:ingest` | Capture a URL, article, or transcript into the knowledge layer |
| `/engy:knowledge-research` | Search prior decisions, patterns, and conventions |
| `/engy:review-memories` | Triage and promote fleeting memories to permanent notes |
| `/engy:session-distill` | Extract durable learnings from the current session |
| `/engy:validate` | Check knowledge integrity (broken links, stale memories) |
| `/engy:reindex` | Rebuild the search index |
| `/engy:write-sysdocs` | Author and maintain system docs |
| `/engy:feature-docs` | Author feature-area requirement docs (EARS baseline) |
| `/engy:complete-project` | Wrap up and archive a finished project |
| `/engy:mods` | Make a custom page or tool that shows as a tab in Engy |

## Getting Started

> **Work in progress — active development**
> Expect rough edges, missing features, and things that break.

**Prerequisites:** Node.js 20+, pnpm 10+

### Development

```bash
pnpm install

# Start both the web server and client daemon (auto-selects a free port)
pnpm dev
```

Read the running URL from the startup log line: `[dev] web + client running on http://localhost:<port>`.

### Production

Production is managed by PM2 (two processes: `engy-web`, `engy-client`).

```bash
pnpm install
pnpm build

# Optionally set up environment
cp .env.example .env

pnpm start        # start web + client under PM2
pnpm cycle-web    # rebuild web, reload its .env settings, restart only web (the daemon reconnects)
pnpm stop         # stop + remove both processes
```

Open [http://localhost:3000](http://localhost:3000) (or whichever port you configured).

The `web/` server runs on the configured port. The `client/` daemon connects to it over WebSocket — it handles local filesystem access and git operations on your machine.

> **Note:** the client daemon runs shell commands, git, and file operations on your machine. Treat network access to Engy as equivalent to shell access — hence the auth gate below whenever it isn't loopback-only.

**Environment variables** (see `.env.example`):

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | Web server port |
| `ENGY_DIR` | `~/.engy/` | Data directory (SQLite DB + workspace dirs). Dev default: `.dev-engy/` |
| `ENGY_MODS_PORT` | `PORT` + 1 | Port of the mod host, which serves Engy mod pages. `pnpm dev` picks a free port |
| `ENGY_MODS_URL` | — | Public origin of the mod host. Needed when you open Engy through a proxy or a DNS name, such as `tailscale serve` |
| `ENGY_SERVER_URL` | `http://localhost:3000` | Server URL for the client daemon |
| `ENGY_BIND_HOST` | `127.0.0.1` | Interface to bind. Any non-loopback value (LAN IP, Tailscale IP, `0.0.0.0`) **requires** auth |
| `ENGY_AUTH_MODE` | `token` | `token` (shared secret required) or `none` (no auth; loopback bind only, explicit opt-in) |
| `ENGY_DAEMON_SECRET` | auto-generated | Secret the daemon and server use to prove each other on the daemon sockets; auto-written to `{ENGY_DIR}/daemon-secret` (mode 0600). Set the same value on a remote server and its daemon |
| `ENGY_AUTH_TOKEN` | auto-generated | Shared secret; auto-written to `{ENGY_DIR}/auth-token` (mode 0600) in token mode, or set to pin it |
| `ENGY_ALLOWED_ORIGINS` | — | Comma-separated extra browser origins (only needed for `0.0.0.0` or a reverse proxy) |
| `ENGY_DAEMON_REMOTE` | — | Set to `1` only when the daemon runs on a different machine than the server. Without it, only same-machine peers can open the daemon sockets |
| `ENGY_LOGIN_MODE` | `none` | `none` or `password` — require a sign-in before the web UI renders |
| `ENGY_LOGIN_PASSWORD` | — | Recovery hatch / headless bootstrap. Resets the account password from the environment on start |
| `ENGY_LOGIN_USER` | `engy` | Username paired with `ENGY_LOGIN_PASSWORD` |
| `AUTH_SECRET` | auto-generated | Signs the session cookie; auto-written to `{ENGY_DIR}/session-secret` (mode 0600) |

See **[Network access & security](#network-access--security)** below before exposing Engy beyond your own machine.

## Network access & security

By default Engy binds to **loopback only (`127.0.0.1`) and requires a token**. The client daemon executes shell commands and file/git operations on your machine, so reaching Engy is effectively shell access, and on loopback that includes other local users, Docker Desktop containers and SSH reverse tunnels. On start the server prints `Open once to sign in: http://<host>:<port>/?token=<token>`. Open that link once per browser; Engy stores the token and strips it from the URL. Set `ENGY_AUTH_MODE=none` to turn the gate off on a loopback bind (not recommended).

Agent terminals do not get this master token. The daemon sets `ENGY_MCP_TOKEN` in each terminal to a per-session token that the server derives from the master token. It opens only that session's `/mcp/<sessionId>` and `/hooks/<sessionId>` endpoints.

### Exposing over LAN or Tailscale

Set a non-loopback bind host (in `.env`, or the environment). Token auth is already the default:

```bash
ENGY_BIND_HOST=100.x.y.z   # your Tailscale IP, a LAN IP, or 0.0.0.0 for all interfaces
```

- **Get the token.** A random secret is generated at `{ENGY_DIR}/auth-token` (mode `0600`) on first run — read it from there, or pin your own with `ENGY_AUTH_TOKEN`.
- **Enroll a browser once.** Open `http://<host>:<port>/?token=<token>`. Engy stores the token in `localStorage` and strips it from the URL; you won't need it again on that device.
- **Keep it out of URLs.** After enrolment the browser sends the token as a header; the only place you ever type it in a URL is that one-time `?token=` link, which Engy strips. Configure MCP clients with a header too (see below) so it stays out of access and proxy logs.
- **Revoking it.** There is no rotation UI. Delete `{ENGY_DIR}/auth-token` and restart — a fresh secret is generated — then re-enroll each browser with `/?token=<new token>`. Do this if the token may have leaked (it is bookmarkable, so it can end up in shared history or a screenshot).

**Safety interlock:** the server **refuses to start** if bound beyond loopback while `ENGY_AUTH_MODE=none`, so you can't accidentally expose it unauthenticated.

### Optional: a login screen for the UI

The token gates the API, but the app shell itself is still served to anyone who loads the page. Turn on a sign-in screen so a stray scan of your LAN/tailnet URL sees a password prompt instead:

```bash
ENGY_AUTH_MODE=token       # required — see the interlock below
ENGY_LOGIN_MODE=password
```

- **Create the account on first visit — with the token.** Open `http://<host>:<port>/login?token=<token>`; until an account exists Engy shows "create account" instead of sign-in. Pick any username and password (min 8 chars). Setup is refused without the token, so turning login on for an instance others can already reach can't let a stranger claim the account before you do.
- **Where the credential lives.** In the database, as a hash — not in your `.env`. Change it any time; delete the row (or the whole database) to return to first-run setup.
- **Forgot it?** Set `ENGY_LOGIN_PASSWORD` (min 8 chars) and restart — it resets the account, logs a warning, and you can unset it again once you're back in (then run `pnpm stop && pnpm start`, because `pnpm cycle-web` keeps a removed setting). The reset also invalidates any existing session, so a stale browser can't stay signed in, and it rotates the auth token (unless `ENGY_AUTH_TOKEN` pins it, then it logs a warning). Running agent terminals lose MCP and hooks until you restart them, because their tokens derive from the master token.
- **Repeated failures lock sign-in.** Ten consecutive wrong passwords lock it for a minute, and the lockout doubles each time it repeats (capped at an hour) until a successful sign-in resets it. Only sign-in is affected — an established session and the token-gated surfaces keep working. If you find yourself locked out, wait it out or use the recovery hatch above.
- **Sessions are signed with `AUTH_SECRET`**, auto-generated into `{ENGY_DIR}/session-secret`. Wiping the data directory (or setting a new value) signs every device out; pin `AUTH_SECRET` explicitly if you want sessions to survive that.

**Second interlock:** the server **refuses to start** with `ENGY_LOGIN_MODE=password` while `ENGY_AUTH_MODE=none`. The login screen only gates the UI — it does nothing for the API, so on its own it would hide the app while leaving everything else open.

This bites hardest **behind a reverse proxy** (`tailscale serve`, Caddy, cloudflared), where the bind stays `127.0.0.1` even though every caller is remote. **Never set `ENGY_AUTH_MODE=none` for a proxied deployment.**

### Recommended: Tailscale

Keep Engy on loopback and put `tailscale serve` in front of it. You get an HTTPS URL with a real certificate that only your tailnet can reach. Traffic is WireGuard-encrypted, and when your phone and machine are on the same LAN, Tailscale connects them directly at LAN speed. HTTPS also lets Chrome install Engy as an app and lets the microphone work.

```bash
tailscale serve --bg 3000   # serves https://<machine>.<tailnet>.ts.net
```

```bash
# .env
ENGY_ALLOWED_ORIGINS=https://<machine>.<tailnet>.ts.net
```

**Engy mods** come from a second port, so a mod page cannot read the Engy login. Add a second Serve entry for it:

```bash
tailscale serve --bg --https=8443 3001
```

```bash
# .env
ENGY_MODS_URL=https://<machine>.<tailnet>.ts.net:8443
```

After you change `.env`, run `pnpm cycle-web`. It loads new and changed web settings and keeps your terminals open. Run `pnpm stop && pnpm start` when you remove or blank a setting, or change `PORT`, `ENGY_DIR`, `ENGY_BIND_HOST` or a daemon setting (`ENGY_SERVER_URL`, `ENGY_DAEMON_SECRET`). That closes your terminals. After a change of `ENGY_AUTH_TOKEN` or `ENGY_AUTH_MODE`, open agents lose Engy MCP access until you start them again. Turn the entry off with `tailscale serve --https=8443 off`.

- **First run.** If Serve is off for your tailnet, the command prints a link to turn it on. Accept HTTPS certificates when it asks.
- **Enroll each device** with `https://<machine>.<tailnet>.ts.net/?token=<token>`.
- **Keep token mode on.** The bind is loopback, but every tailnet peer is remote (see the warning above).
- **Tailnet only.** Do not use `tailscale funnel`: it puts Engy on the public internet. The certificate puts the machine's ts.net name in public certificate logs, but only your tailnet can connect.
- **Stop it** with `tailscale serve --https=443 off`.

Binding straight to your Tailscale IP (`ENGY_BIND_HOST=100.x.y.z`) also works, but it is plain HTTP, so you cannot install the app or use the microphone.

Raw LAN / `0.0.0.0` is **plaintext HTTP** — keystrokes and terminal output are sniffable on the segment. If you must use it, terminate **TLS** in front (a reverse proxy, or a local CA such as `mkcert`) and set `ENGY_ALLOWED_ORIGINS` to your access URL.

### Connecting an agent CLI in token mode

Terminals that Engy spawns get the token automatically: the daemon sets `ENGY_MCP_TOKEN` in each terminal's environment, and the Engy plugin and Codex send it as a header. It is never part of the agent command, which Engy stores and logs. Hand-configured MCP clients need the token themselves — always as a **header**, never in the URL, so it stays out of access and proxy logs.

**Claude Code** — in `.mcp.json`:

```json
{
  "mcpServers": {
    "engy": {
      "type": "http",
      "url": "http://<host>:<port>/mcp",
      "headers": { "x-engy-token": "<token>" }
    }
  }
}
```

**Codex** — in `~/.codex/config.toml`, or as `-c` overrides on the command line:

```toml
[mcp_servers.Engy]
url = "http://<host>:<port>/mcp"
http_headers = { "x-engy-token" = "<token>" }
```

Codex applies MCP configuration fresh on every launch, including `codex resume` — it is not restored from the session's history.

### Running `claude` or `codex` by hand outside Engy

A terminal that Engy did not start has no `ENGY_MCP_TOKEN`. Set it to the master token before you start the agent:

```bash
ENGY_MCP_TOKEN=$(cat ~/.engy/auth-token) claude
```

Use `{ENGY_DIR}/auth-token` if you changed `ENGY_DIR`. Inside an Engy terminal this is not needed: the daemon sets `ENGY_MCP_URL`, `ENGY_HOOK_URL` and a per-session `ENGY_MCP_TOKEN`, so a plain `claude` there connects to its own session.

### Upgrading from a version without default auth

- Auth is now on by default. Open the sign-in link that the server prints at start (`http://localhost:<port>/?token=<token>`) once in each browser. An old URL without a token shows a "no valid Engy token" notice.
- Restart agent terminals that were started before the upgrade. Their stored commands are cleaned of the old inline token on start, but a running agent keeps the old config.

### What the daemon is allowed to touch

File and git operations run in the client daemon, and both it and the server refuse paths outside a fixed set of roots: `{ENGY_DIR}`, each workspace's configured repository paths and docs directory, and `~/.claude/plans` (the plan files the Claude Code CLI writes, which the Claude Plans tab reads). The server compares paths as text. The daemon also resolves symlinks before it compares, so a symlink inside a repo that points outside the roots is refused. The daemon also refuses to write, rename, delete or create anything inside a `.git` directory.

If a surface reports **"Path is outside allowed workspace roots"**, the fix is to add that directory to the workspace's repository paths rather than to loosen the guard. The roots are pushed to the daemon when it connects and whenever a workspace is created, updated, or deleted — deleting a workspace revokes access to its repos immediately.

### Keeping it secure

- Keep token mode on. To reach Engy from other devices, use `tailscale serve`.
- Never use `ENGY_AUTH_MODE=none` behind a reverse proxy or on a shared machine.
- Keep `{ENGY_DIR}` private. If the token leaks, delete `auth-token` (or change `ENGY_AUTH_TOKEN` if you set it), restart, and enroll each browser again.
- Run agents in a devcontainer when you want bypass modes. Engy refuses them on the host.
- To run the daemon on another machine, give both sides the same `ENGY_DAEMON_SECRET`, set `ENGY_DAEMON_REMOTE=1` on the server, and use an `https://` `ENGY_SERVER_URL`.

## Usage

### Create a Workspace

From the home page, click **+ New Workspace** and give it a name and slug. This is where Engy stores documents as git-trackable markdown. Workspaces also have their own **Tasks**, **Docs**, and **Memory** tabs for work that lives outside any specific project. Workspaces can have one or more repositories — the first is Claude Code's working directory, the rest are passed as additional directories.

### Create a Project

Inside a workspace, click **+ New Project**. A project is an ephemeral container for a specific initiative with its own spec, milestones, tasks, and memory.

### Write Specs

Navigate to your project's **Docs** tab. Select or create a `spec.md` file to open the rich text editor. Collaborate with Claude and the `/engy:write-spec` skill to write your spec. Use **@ mentions** to reference files from the attached repositories. You can create a `spec.template.md` in the root of the workspace to use a custom template for new specs.

### Plan Milestones

Once the spec is ready, use the `/engy:milestone-plan` skill to break it down into milestones, task groups, and tasks. Plan and implement one milestone at a time, or plan the whole project upfront. Think of task groups as a single pull request's worth of work. On the **Overview** tab, click the implement icon on a milestone or task group to start implementing all its tasks.

### Manage Tasks

Use the project **Tasks** tab to create and organize tasks. Switch between Kanban, Eisenhower, and Graph views. All new tasks need a plan by default — click the plan icon to draft one (plans land in the `plans` directory and open in the **Docs** tab for editing and comments). Once a plan is ready, click the implement icon to run it with Claude Code.

### Connect Claude Code (MCP)

Engy exposes an MCP server at `/mcp` on the same port. The `engy` plugin connects Claude Code to it, so there is nothing else to register. By default it uses `http://localhost:3000/mcp`. For another port or host, export `ENGY_MCP_URL` in your shell profile. Do not put it in the `env` block of `~/.claude/settings.json`: that value overrides the per-session endpoint that Engy-spawned terminals set, so their tool calls lose the terminal identity.

If you registered Engy by hand before (`claude mcp add … Engy`), remove that server with `claude mcp remove Engy`. If you keep it, Claude Code hides the plugin server in normal sessions (same URL), so plugin agents that call `mcp__plugin_engy_Engy__*` tools lose them, and Engy-spawned sessions show two Engy servers.

Claude Code can then read specs, create tasks, update milestones, capture memories, search, and trace requirements. The tools are named `mcp__plugin_engy_Engy__*`.

If you've enabled token auth (see [Network access & security](#network-access--security)), add an `x-engy-token` header to the MCP config.

## Architecture

pnpm monorepo with three packages:

```
web/      Next.js 16 + custom Node.js HTTP server
          ├── Frontend (App Router, React 19)
          ├── tRPC API (browser UI)
          ├── MCP server (AI agent access via Claude Code CLI)
          ├── WebSocket server (private channel to client daemon)
          └── Search index (qmd: SQLite-backed hybrid search)

client/   Node.js daemon — runs on your machine
          ├── Filesystem access (path validation, file watching)
          ├── Git operations (status, log, diffs, worktrees)
          └── Terminal & agent process relay

common/   Shared TypeScript types only (WebSocket protocol)
```

The server never touches user repos directly — every filesystem and git operation is relayed to the local client daemon over WebSocket, so the server can run remotely while your repositories stay local.
