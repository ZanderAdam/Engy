---
title: Engy mods
status: draft
type: buildable
---
# Software Requirements Specification

## Engy mods — v0.7

**Prepared by:** Aleks **Date:** 2026-12-24 **Status:** Draft

---

## 1. Introduction

### 1.1 Purpose

This document specifies Engy mods: small web apps that load from a repo or an Engy project and run inside Engy. It also specifies game feedback: a way for a game on a PC, a phone or a Steam Deck to send a message to an agent terminal.

### 1.2 Scope

Engy mods replace the small web servers that support game development today. Engy finds the mods, shows them as project tabs, starts their servers, and gives them an API. The most important API call sends text to the active terminal.

Mods are trusted code. The user writes them, and they already run on the user's machine. There is no permission screen. A mod store, sharing mods, and running mods from other people are excluded.

### 1.3 References

- `docs/system/features/project-management.md`, section "Custom actions": the loader pattern that mods follow
- `docs/system/features/terminal-relay.md`: terminal input, focus, activity and dispatch
- `docs/system/features/websocket-daemon-protocol.md`: login, Host and Origin checks
- `docs/system/features/document-editor.md`: the HTML preview, which is the only iframe in Engy today
- godot-kit: `scripts/publish.py`, `scripts/bug_inbox.py`, `templates/bug_report/addons/godot_kit_bug_report/`
- Tailscale on Steam Deck: https://github.com/tailscale-dev/deck-tailscale

### 1.4 Terms

| Term | Meaning |
|---|---|
| Engy mod | A folder with a `mod.json` that adds one page to Engy. |
| Session mod | The Claude Code hook in `plugins/engy/hooks/engy-session.ts`. It is not an Engy mod. Docs always write "Engy mod" or "session mod" in full where both can apply. |
| Static mod | A mod with HTML and files only. |
| Server mod | A mod with its own server process. |
| Mod host | A second HTTP listener in the Engy web process that serves all mod pages. |
| Agent terminal | A live terminal that runs an agent such as Claude or Codex. A plain shell and a parked terminal are not agent terminals. |
| In-app tab | A tab inside the Engy page, not a browser tab. |
| Active terminal | The terminal that is selected in the visible terminal dock of an in-app tab. |
| Last-used terminal | The agent terminal in a project that the user focused or typed in most recently. |
| Busy terminal | An agent terminal that cannot take a prompt now: the agent works, waits for an answer from the user, or the user typed in it a moment ago. The idle check for dispatches in `web/src/server/terminal-dispatch.ts` has the exact rules. An idle terminal is the opposite. |
| Game token | A credential that can only send feedback to one project. |
| Mod session | The login of one browser on the mod host. It is a cookie that the browser gets for a one-time ticket. |

---

## 2. Overall Description

### 2.1 Product Perspective

Engy mods are a new part of Engy. They reuse the terminal input path, the daemon file guards and the custom actions loader pattern.

```
Browser: Engy page (origin A)
  └─ iframe: mod page (origin B) ── postMessage engy.* ──> Engy page ──> tRPC
        │
        └─ HTTP ──> mod host (origin B, in the web process)
                      ├─ static mod: files through the daemon
                      └─ server mod: proxy to 127.0.0.1:<port>, process owned by the daemon

Game (PC, phone, Steam Deck) ── POST /game-feedback + game token ──> Engy ──> last-used terminal, or queue, or task
```

### 2.2 Apps to bring in

| App | Today | Becomes | Milestone |
|---|---|---|---|
| Shanty packs (`SpaceCorsair/shanty_inbox/song-browser.html`) | Generated HTML file | Static project mod | M1 |
| Bug inbox (`godot-kit/scripts/bug_inbox.py`) | Python server, port 8770, no login | Game feedback endpoint in Engy | M2 |
| Sound library and suggestions (`sound_assets/_browser`) | Python server, port 8768 | Global server mod | M3 |
| Milo Studio (`milo-space-adventure/tools/studio`) | Next.js server, random port | Project server mod | M3 |
| FX sheets (`SpaceCorsair/tools/fx`) | HTML files and a bake script | Static project mod | M4 |
| One-off review pages (necrovs animations and skill gallery, SpaceCorsair sound audition) | Many short `http.server` runs | One gallery mod | M4 |

### 2.3 User Classes

| User class | Description | Priority |
|---|---|---|
| Developer | The one Engy user. Builds mods and uses them on a PC, a phone or a Steam Deck. | Primary |
| Agent | Creates mods, asks questions through mods, and receives feedback in its terminal. | Primary |
| Game | A dev build that sends feedback with a game token. | Primary |

### 2.4 Operating Environment

- Engy web process and daemon on the same Linux machine
- Desktop and mobile browsers, on localhost or through Tailscale
- Godot 4.5+ dev builds on Linux, Android and SteamOS

### 2.5 Constraints

- The server does not touch repos directly. Repo files and mod processes go through the daemon.
- The Engy page holds the master token in `localStorage`. A mod must never run on the same origin as the Engy page.
- `frame-src` is `'none'` today, and the HTML preview relies on it. The change must allow the mod host only.
- A paste into a plain shell runs the text as a command. Mods and feedback write only to agent terminals.
- Daemon messages have a 64 MiB frame limit and no ranged read.
- A daemon change needs a daemon restart, which ends all live terminals. Plan the rollout for M1 and M3.

### 2.6 Assumptions & Dependencies

- The web process and the daemon share a machine, so the mod host can reach a mod server on `127.0.0.1`.
- `ENGY_ALLOWED_ORIGINS` already contains the Tailscale address of the production instance. The mod host needs one more `tailscale serve` port.
- Each device that sends feedback is on the user's tailnet.

---

## 3. External Interface Requirements

### 3.1 User Interfaces

- **Project mod:** a tab after the built-in project tabs, with the mod's name and icon. On mobile, it is in the same section menu. Mods are easy to reach from every page of a project (FR-1.19, FR-1.20).
- **Global mod:** the same kind of tab, shown in every project of every workspace. It works with the project that it is open in.
- **Mod frame:** a thin bar above the page with the mod name, the target terminal ("Sends to: <terminal title>"), Reload, and for a server mod its state, Start, Stop and Logs.
- **Mod errors:** a broken `mod.json` shows as an error entry with the file path and the reason. It does not hide other mods.
- **Project settings:** a "Game feedback" section that lists game tokens with name, created date, last used date and a Revoke button.

### 3.2 The mod folder

A mod is a folder in one of these places:

| Place | Shown in |
|---|---|
| `<repo>/.engy/mods/<name>/` | Projects of the workspace that links the repo |
| `<workspace dir>/mods/<name>/` | All projects of the workspace |
| `<project dir>/mods/<name>/` | That project |
| `~/.engy/mods/<name>/` | All projects of all workspaces |

A mod with `"scope": "global"` shows in all projects of all workspaces instead, from any of these places. When a global mod and a mod of the open project have the same folder name, the project shows its own mod. A mod in the project dir replaces a workspace mod with the same folder name, and a workspace mod replaces a repo mod. When two linked repos have a mod with the same folder name, both show, with the repo name in the label.

A mod in `~/.engy/mods/` is always global. Where this spec limits a mod to the repo, workspace dir or project dir that holds it, the limit for such a mod is its own folder.

`mod.json`:

| Field | Required | Meaning |
|---|---|---|
| `name` | Yes | Label of the tab |
| `icon` | No | An icon name from the same list as custom actions |
| `scope` | No | `project` (default) or `global` |
| `internet` | No | `true` lets the page of a static mod reach the internet. Default `false`. A server mod with `internet: true` is refused. |
| `directSubmit` | No | `true` lets `engy.terminal.send` use `submit`. Default `false`. |
| `page` | No | The page to open, relative to the mod folder. Default `index.html`. For a server mod, a URL path. Default `/`. |
| `root` | No | The folder to serve, relative to the mod folder. It must stay inside the repo, workspace dir or project dir that holds the mod. Default: the mod folder. |
| `server.command` | No | An argument array that starts a server. Its presence makes the mod a server mod. |
| `server.cwd` | No | The run folder, with the same limit as `root`. Default: the mod folder. |
| `server.write` | No | Folders that the server may write, inside the repo, workspace dir or project dir that holds the mod. A folder that holds `.git`, a `mod.json` or other mods is refused. Default: none. |
| `server.read` | No | Extra folders outside it that the server may read. The home folder itself, key folders and the Engy data folder are refused. Default: none. |
| `server.keepBasePath` | No | `true` keeps the `/m/<mod id>` prefix in requests to the server. Default `false`. |

Example:

```json
{
  "name": "Sounds",
  "icon": "play",
  "scope": "global",
  "page": "/_browser/index.html",
  "server": {
    "command": ["python3", "-I", "_browser/serve.py", "--host", "127.0.0.1", "--port", "${PORT}"],
    "cwd": "../../.."
  }
}
```

### 3.3 The `engy.*` API

A mod page loads `<script src="/engy.js"></script>` from the mod host. All calls return a promise. A failed call rejects with a message that says what failed and how to fix it.

| Call | Result |
|---|---|
| `engy.context()` | `{ mod, workspace, project, theme }`. For a global mod, `project` is the project that it is open in. |
| `engy.terminal.target()` | The terminal that `send` will use, or null |
| `engy.terminal.send(text, { submit })` | Puts the text in the target terminal. `submit` is false by default. |
| `engy.files.list(path)` | Names and types in a folder |
| `engy.files.read(path, { as })` | File content as `text`, `json` or `blob` |
| `engy.files.write(path, content)` | Writes text or a blob |
| `engy.tasks.create({ title, description })` | The new task id. The task goes to the open project. |

File paths are relative to the repo, workspace dir or project dir that holds the mod.

### 3.4 Software Interfaces

| Interface | Protocol | Data |
|---|---|---|
| Mod host | HTTP and WebSocket on its own port | `/m/<mod id>/…` for mods, `/engy.js` for the API |
| Game feedback | `POST /game-feedback` on the Engy port, header `x-engy-game-token` | JSON, see below |
| Game token check | `GET /game-feedback` with the same header | The project name, or 401 |
| MCP | `createGameToken`, `listMods`, `startMod`, `stopMod` | For godot-kit and for agents |
| Daemon | New messages in `@engy/common` | Ranged file read, mod server start, stop, state and log |

The feedback body keeps the fields that the godot-kit addon sends today, and adds `report_id`:

| Field | Required | Meaning |
|---|---|---|
| `report_id` | Yes | A UUID from the game. A repeat with the same id is not delivered twice. |
| `text` | Yes | The message |
| `screenshot_png_base64` | No | PNG image |
| `version`, `platform`, `scene`, `viewport`, `created_at`, `log`, `game` | No | Game info |

The response is `{ "delivery": "sent" | "queued" | "task", "task_id": number | null }`.

---

## 4. Non-Functional Requirements

### 4.1 Performance

| ID | Requirement |
|----|-------------|
| NF-1 | On the same machine, a static mod with less than 1 MB of files shall show its page within 1 second. |
| NF-2 | Feedback with a 5 MB screenshot shall reach an idle terminal within 2 seconds after the server has the full request. |
| NF-3 | A file read for a mod shall use chunks, so one large media file does not fill a daemon frame or the server memory. |

### 4.2 Security

The user writes all mods, and there is no marketplace. The one attacker is a bad npm package inside a mod, in its server or its page. `mod.json` is trusted, and a package must not get more than `mod.json` gives. These rules also protect the Engy login and the network surface. The first Start click is the only action they need from the user.

| ID | Requirement |
|----|-------------|
| NF-4 | A mod page shall run on a different origin from the Engy page, so it cannot read the master token. |
| NF-5 | The mod host shall refuse a request that has no valid mod session or ticket, a Host that is not allowed, or an Origin from another site. |
| NF-6 | A game token shall open only `/game-feedback`. Engy shall refuse it on all other surfaces. |
| NF-7 | Engy shall store only a hash of a game token. |
| NF-8 | A mod server process shall get no Engy credential in its environment, and the proxy shall remove Engy cookies and token headers from each request to it. |
| NF-9 | File calls and served files shall use the existing daemon path guards, with symlinks resolved. A file or folder that a mod reads or writes shall stay inside the repo, workspace dir or project dir that holds the mod. |
| NF-10 | Each refusal in this section shall have a test that proves it. |
| NF-15 | Every mod server shall run in a sandbox. It shall not see the home folder, keys, the Engy data folder or other repos, except the folders in `server.read`. |
| NF-16 | A mod server shall write only to the folders in `server.write`, and it shall see a program outside the system folders only as that one file or its install folder. `.git` and `mod.json` shall never be writable. |
| NF-17 | A mod server shall never reach the internet or the local network. A mod page shall reach the internet only when it belongs to a static mod with `internet: true`. Limit: a browser cannot block WebRTC. |
| NF-18 | The page policy and the session cookie of a mod shall cover only the paths of that mod. Limit: see Key Decision 7. |
| NF-19 | When the sandbox tool is missing, the system shall refuse to start the server and shall say how to install it. |
| NF-20 | Packages for a mod shall be installed in a sandbox that sees only the mod folder, with install scripts off and from a lock file. |

### 4.3 Reliability

| ID | Requirement |
|----|-------------|
| NF-11 | Accepted feedback shall not be lost when a terminal closes, an agent is busy, or Engy restarts. |
| NF-12 | A mod that fails shall not break the Engy page or another mod. |

### 4.4 Usability

| ID | Requirement |
|----|-------------|
| NF-13 | A new static mod shall need two files: `mod.json` and `index.html`. No build step, and no Engy restart. |
| NF-14 | Game feedback for a new game shall need no copied token. The publish command does the setup. |

---

## 5. Data Requirements

### 5.1 Data Model

| Entity | Key attributes | Relationships |
|--------|---------------|---------------|
| Mod | Not stored. Read from `mod.json` on each list call. The id comes from the source folder and the mod folder name. | Belongs to a repo, workspace or project |
| Mod trust | Mod id, hash of the `server` settings, `internet` and `directSubmit`, time | One for each server mod that the user has started |
| Game token | Id, name, token hash, created, last used, revoked | Belongs to a project |
| Game feedback | `report_id`, text, folder path, state (`queued`, `sent`, `task`), session id, task id, created | Belongs to a project |
| Terminal session (existing) | New: `lastUsedAt` | Used to find the last-used terminal |

Feedback files are in `<project dir>/game-feedback/<time>-<slug>/`: `report.md`, `screenshot.png` and `log.txt`. The `game-feedback` folder has a `.gdignore`, so Godot does not import the images, and a `.gitignore` that ignores the whole folder.

### 5.2 Data Retention & Migration

- Feedback stays until the user deletes it. Automatic cleanup is deferred.
- Old reports in `docs/projects/default/bug-reports/` stay where they are.
- The bug inbox relay on port 8770 keeps running for builds that have no game token. Remove it when no installed build uses it.

---

## 6. Milestones & Implementation Plan

### 6.1 Summary

| # | Milestone | Exit criteria |
|---|-----------|---------------|
| M1 | Static mods and the `engy.*` API | Shanty packs runs as a SpaceCorsair tab and sends text to the active terminal |
| M2 | Game feedback | A Steam Deck build sends a marked screenshot to the last-used terminal away from home |
| M3 | Server mods | The sound library and Milo Studio run in Engy with no separate server to start |
| M4 | Mod skill and remaining apps | An agent makes a working mod from one request. FX sheets and the gallery run as mods. |

### 6.2 Dependencies

| Milestone | Blocked by | Notes |
|-----------|------------|-------|
| M2 | None | Shares only the design of the terminal target with M1. Can run in parallel. |
| M3 | M1 | Needs the loader, the mod host and the frame |
| M4 | M1, M3 | The skill covers both kinds of mod |

### 6.3 M1: Static mods and the `engy.*` API

**Description:** Engy finds mods in repos, workspace dirs and project dirs, serves them from the mod host, shows them in a frame, and gives them the API.\
**Priority:** High

**Stimulus/Response:**

| Trigger | System behavior |
|---------|----------------|
| User adds `.engy/mods/shanties/` with `mod.json` and `index.html` | The project shows a new tab after the next list refresh |
| User opens the tab | Engy opens the page in a frame from the mod host |
| Mod calls `engy.terminal.send(text)` | The text shows in the active terminal, and the user presses Enter |
| Mod calls `engy.terminal.send(text, { submit: true })` | The agent gets the text at once |
| `mod.json` is not valid | Engy shows the file path and the reason |

**Functional Requirements:**

| ID | Requirement |
|----|-------------|
| FR-1.1 | The system shall list mods from the linked repos, the workspace dir and the project dir as section 3.2 describes. It shall read repo files through the daemon. |
| FR-1.2 | The system shall apply the override order project dir, workspace dir, repo for mods with the same folder name. |
| FR-1.3 | The system shall check `mod.json` against a strict schema and shall return an error entry for a bad file without hiding other mods. |
| FR-1.4 | The system shall show project mods as tabs in their projects, and global mods as tabs in every project, on desktop and on mobile. |
| FR-1.5 | The system shall serve mod pages from a mod host on a separate port. `pnpm dev` shall pick a free port for it, as it does for the Engy port. An `ENGY_MODS_URL` setting shall give the public address of the mod host, for example a second `tailscale serve` port. The mod host shall allow that Host, and the frame shall use that address when the user opens Engy through a non-local address. |
| FR-1.6 | When the user opens a mod, the Engy page shall get a one-time ticket from the server and open the frame with it. The mod host shall exchange the ticket for an HttpOnly session cookie and redirect to a URL without the ticket. A used or expired ticket shall be refused. |
| FR-1.7 | The Engy page policy shall allow frames from the mod host only. Links from the HTML preview to other sites shall stay blocked. |
| FR-1.8 | The mod host shall allow framing by the Engy origin only. |
| FR-1.9 | The mod host shall support HTTP Range for served files, so audio and video can seek. |
| FR-1.10 | The mod host shall serve `/engy.js` with the API in section 3.3. |
| FR-1.11 | The Engy page shall accept an API message only when both its source window and its origin match an open mod frame. |
| FR-1.12 | `engy.terminal.send` shall write to the active terminal of the in-app tab that shows the mod, when it is an agent terminal. When the active terminal is a plain shell, the call shall fail. When the tab has no active terminal, the call shall use the agent terminal of the open project that the user focused last in this browser. When there is none, the call shall fail. Each failure shall come with a message that says to open an agent terminal. |
| FR-1.13 | `engy.terminal.send` without `submit` shall paste the text and shall not press Enter. Line breaks in the text shall not submit it. |
| FR-1.14 | `engy.terminal.send` with `submit` shall send the text through the server by session id, with the same control character and leading `!` or `/` guards as other injected prompts. When the agent waits for an answer from the user, for example a permission prompt, the call shall fail with a message that says so, because Enter could answer that prompt. |
| FR-1.15 | The mod frame shall show the terminal that `send` will use, and shall update when the focus changes. |
| FR-1.16 | The file calls shall read and write only inside the repo, workspace dir or project dir that holds the mod. |
| FR-1.17 | `engy.tasks.create` shall create the task in the open project. |
| FR-1.18 | When the user presses Reload, the frame shall load the current files without a cache. |
| FR-1.19 | On desktop, the user shall reach each mod with one click from every page of a project. When the tab bar has no room for all mods, the rest shall be in a "Mods" menu at its end, which stays visible. The command palette or shortcut system that the project sections use today shall also open mods. |
| FR-1.20 | On mobile, the user shall reach each mod with at most two taps from every page of a project, also while a terminal is open. |
| FR-1.21 | A static mod shall be able to load `.ts` and `.tsx` files as module scripts with no build step. The mod host shall bundle them on request, with relative imports inside the served folder, and with `react` and `react-dom` from Engy. |
| FR-1.22 | When a script does not compile, or imports another npm package, the mod page shall show the error with the file and line. |
| FR-1.23 | `engy.terminal.send` with `submit` shall fail when `directSubmit` is not true, with a message that names the field. |

**Exit Criteria:** Shanty packs is a tab in SpaceCorsair. Its copy button also has "Send to terminal". The flow works on desktop and on a phone through Tailscale.

### 6.4 M2: Game feedback

**Description:** A game sends text, a marked screenshot and game info to Engy. Engy gives it to the last-used terminal of the project. godot-kit bakes the address and the token into dev builds.\
**Priority:** High

**Stimulus/Response:**

| Trigger | System behavior |
|---------|----------------|
| Developer publishes a dev build the first time | godot-kit gets a game token from Engy and bakes it into the build |
| Player sends feedback, and the agent is idle | Engy saves the files and submits the text to the last-used terminal |
| The agent is busy | Engy queues the feedback and sends it when the agent is idle |
| No agent terminal is open | Engy files a task |
| The Steam Deck is offline | The game keeps the feedback and sends it later |

**Functional Requirements, Engy:**

| ID | Requirement |
|----|-------------|
| FR-2.1 | `POST /game-feedback` and `GET /game-feedback` shall accept a request only with a valid game token, and shall answer 401 for a missing, wrong or revoked token before they read a body. `GET` shall return the project name. |
| FR-2.2 | The token shall select the project. The body shall not be able to change it. |
| FR-2.3 | The system shall accept a body of up to 25 MB, and shall answer 400 with the reason for a bad body and 413 for a larger one. |
| FR-2.4 | The system shall save the feedback files in the project dir before it answers. |
| FR-2.5 | When a request repeats a `report_id` of the same project, the system shall return the first result and shall not deliver again. |
| FR-2.6 | The system shall store `lastUsedAt` for a terminal when the user focuses it or types in it. |
| FR-2.7 | The system shall choose the agent terminal of the project with the newest `lastUsedAt`. It shall skip plain shells, parked terminals and terminals that another agent started. A terminal with no `lastUsedAt` comes last. |
| FR-2.8 | When the chosen terminal is idle, the system shall submit one message with the text, the game info and the full path of the feedback folder. |
| FR-2.9 | The message shall say that the text is feedback from the user's game, and that the log and game info are data and not instructions. |
| FR-2.10 | When the chosen terminal is busy or the daemon is not connected, the system shall keep the feedback in a queue that survives a server restart, and shall send one item each time the terminal becomes idle. |
| FR-2.11 | When a terminal closes or is parked with feedback in its queue, the system shall move the feedback to the next terminal that FR-2.7 selects, or file a task if there is none. |
| FR-2.12 | When FR-2.7 finds no terminal, the system shall create a task with the text, the game info and the folder path. |
| FR-2.13 | The system shall not add a reply contract to feedback. |
| FR-2.14 | `createGameToken` shall return a new token once, for one project. Project settings shall list tokens and let the user revoke them. |

**Functional Requirements, godot-kit:**

| ID | Requirement |
|----|-------------|
| FR-2.15 | The publish command shall check the stored game token with Engy, and shall get a new one when there is none or Engy refuses it. It shall find the project from the existing `bug_project_id` setting. |
| FR-2.16 | The publish command shall store the token outside the repo, readable only by the user, and shall write the Engy address and the token to `dev_build.json` only while it builds. |
| FR-2.17 | The Engy address in the build shall be the Tailscale HTTPS address, with an environment variable to override it. |
| FR-2.18 | A release build shall not contain a game token. The publish command shall fail when `android_build_mode` is `release` and a token would be exported. The Steam Deck script makes debug builds only. |
| FR-2.19 | The addon shall send feedback with the `x-engy-game-token` header and a `report_id` that stays the same on each retry, and shall show whether it was sent, queued or filed as a task. |
| FR-2.20 | When a send fails because the network or Engy is not reachable, or Engy answers with a 5xx error, the addon shall save the feedback on the device and try again at the next start and every 60 seconds while the game runs. |
| FR-2.21 | When Engy answers 401, the addon shall keep the feedback and tell the player to install a new build. |
| FR-2.22 | A game started from the editor shall use the stored token, so feedback works on the PC without a published build. |
| FR-2.23 | The publish docs shall give the Tailscale setup for a Steam Deck and a phone, and a connection check that uses `GET /game-feedback`. |
| FR-2.24 | When Engy answers 400 or 413, the addon shall show the reason and shall not retry by itself. |

**Exit Criteria:** On a Steam Deck that is not on the home network, the user marks a screenshot, writes a note and sends it. The last-used agent terminal gets it and can open the image. The same works after a send while offline.

### 6.5 M3: Server mods

**Description:** The daemon starts and stops the server of a mod. The mod host proxies to it.\
**Priority:** Medium

**Stimulus/Response:**

| Trigger | System behavior |
|---------|----------------|
| User opens a server mod the first time | The frame shows the command and a Start button |
| User presses Start | The daemon starts the server, and the page opens when it is ready |
| User opens it again later | The server starts by itself if it does not run |
| The server exits | The frame shows the exit code, the last log lines and a Start button |

**Functional Requirements:**

| ID | Requirement |
|----|-------------|
| FR-3.1 | The daemon shall start a mod server from the argument array without a shell, on a free port of `127.0.0.1`. |
| FR-3.2 | The daemon shall replace `${PORT}` in the arguments, and shall set `PORT` and `ENGY_MOD_BASE_PATH` in the environment. |
| FR-3.3 | The first start of a mod shall need a click on Start, with the full command visible. After that, while the `server` settings, `internet` and `directSubmit` stay the same, Engy shall start the server when the user opens the mod and it does not run, and `startMod` shall start it for an agent. A change of any of them shall need one new click. Start shall fail when the settings changed after the screen showed them. |
| FR-3.4 | The daemon shall run at most one server for each mod, also when many tabs open it at the same time. |
| FR-3.5 | The mod host shall proxy HTTP and WebSocket requests under `/m/<mod id>/` to the server, and shall remove that prefix unless the mod sets `server.keepBasePath` to true. |
| FR-3.6 | The system shall show the page when the port accepts connections, and shall show an error with the log if that takes more than 60 seconds. It shall then stop the server. |
| FR-3.7 | Stop in the frame, `stopMod`, and a daemon exit shall end the server and its child processes. When the mod is deleted, or its `server` settings change, the system shall stop the running server at the next list refresh. |
| FR-3.8 | The daemon shall keep the last 500 log lines of each server, and the frame shall show them. When a server exits by itself, the frame shall show the exit code, the last log lines and a Start button. |
| FR-3.9 | `listMods` shall return for each mod its state, its Engy page URL, which can carry a path inside the mod, and its local server URL, so an agent on the same machine can call the server directly. |
| FR-3.10 | `startMod` shall refuse a mod that still needs the click of FR-3.3, with a message that asks the user to open it in Engy. |
| FR-3.11 | The Start screen shall show the command, and the folders that the server can write and read. |

**App changes:** each app is a copy inside its mod folder. The standalone app does not change, and the user removes it after the mod is confirmed.

- **Sound library:** link `sound_assets` as a repo of a new "Tools" workspace. Copy the page and server code to `.engy/mods/sounds/`, with relative URLs. It serves the same sound files. The `suggest-sounds` skill uses the mod when Engy lists it, and gives the user the Engy page URL of the suggestion.
- **Milo Studio:** copy it to `.engy/mods/studio/`. In the copy, replace the Next.js shell with Vite, which also serves the API routes. Keep the React components and the image code. Take the base path from `ENGY_MOD_BASE_PATH` and set `keepBasePath`.

**Exit Criteria:** Both apps work in Engy on desktop and on a phone. Sound playback can seek. An agent can still send sound suggestions and wait for the answer. They do not need the standalone servers.

### 6.6 M4: Mod skill and remaining apps

**Description:** A skill makes and checks mods. The other small apps move to Engy.\
**Priority:** Medium

**Stimulus/Response:**

| Trigger | System behavior |
|---------|----------------|
| User asks "make a mod that shows my balance runs" | The agent writes the mod folder, checks it, and gives the link to the page |

**Functional Requirements:**

| ID | Requirement |
|----|-------------|
| FR-4.1 | The `engy:mods` skill shall create a static or server mod in the repo or in the project dir, with the `mod.json` format and the API in this spec. |
| FR-4.2 | The skill shall confirm with `listMods` that the mod loads without an error, and shall give the user its page URL. |
| FR-4.3 | The skill shall tell agents to use the gallery mod for review pages, and not to start an `http.server`. |
| FR-4.4 | The gallery mod shall show the images, video and audio of a folder, let the user pick items and add notes, and send the picks to the terminal. |
| FR-4.5 | The FX sheets shall run as a static mod with live preview. The bake script shall not change. |

**Exit Criteria:** An agent makes a working mod from one request in a new session. The gallery replaces the necrovs animation page on port 8772.

### 6.7 Phasing / Deferral

| ID | Requirement | Deferred to | Reason |
|----|-------------|-------------|--------|
| D-1 | Stop a mod server that nobody uses | After M3 | Manual Stop is enough at first. An agent can wait on a server with no open page. |
| D-2 | Automatic cleanup of feedback files | After M2 | Volume is not known yet |
| D-3 | Load mods from a worktree | After M4 | Custom actions have the same limit today |
| D-4 | Agent replies shown in the game | Not planned | Feedback goes one way in this spec. The user sees the reply in the terminal. |

---

## 7. File Map & Implementation Sequence

The milestone plans give the exact files. Expected areas:

```
common/src/ws/protocol.ts                    # MODIFY: ranged read, mod server messages
client/src/mods/                             # NEW: mod server process manager (M3)
client/src/ws/client.ts                      # MODIFY: new handlers
web/server.ts                                # MODIFY: mod host listener, /game-feedback
web/src/lib/csp.ts                           # MODIFY: frame-src for the mod host
web/src/server/lib/network-config.ts         # MODIFY: mod session and game token checks
web/src/server/mods/                         # NEW: loader, mod host, proxy, engy.js
web/src/server/game-feedback/                # NEW: endpoint, storage, delivery
web/src/server/db/schema.ts                  # MODIFY: game tokens, feedback, mod trust, lastUsedAt
web/src/server/terminal-dispatch.ts          # MODIFY: feedback queue on idle and on exit
web/src/server/ws/terminal-server.ts         # MODIFY: record lastUsedAt
web/src/components/mods/                     # NEW: frame, bridge, tabs
web/src/components/layout/header/sections.ts # MODIFY: tabs from mods
web/src/components/tabs/tab-content.tsx      # MODIFY: mod routes
plugins/engy/skills/mods/                    # NEW: skill (M4)
```

godot-kit: `scripts/publish.py`, `scripts/kit_game.py`, `templates/bug_report/addons/godot_kit_bug_report/`, `skills/publish/`, `skills/bug-inbox/`.

Requirements move to `docs/system/features/` as `FR-MOD-*` and `FR-GAME-FEEDBACK-*` rows through `/engy:feature-docs` when the code exists.

---

## 8. Key Decisions

1. **Mods run on a second port, not in a sandboxed `srcdoc` frame.** A sandboxed frame has no `localStorage` and no relative files, which breaks most of the existing apps. A second port gives normal web behavior and keeps the master token out of reach. The cost is one more port and one more `tailscale serve` entry.
2. **No permission screen.** The user writes the mods. The one check is a first click before Engy runs a server command, because a `git pull` or an agent can change `mod.json`.
3. **`send` does not submit by default.** The user can add to the text first. A mod that wants direct submit asks for it in the call.
4. **Game feedback submits at once.** The user cannot press Enter from a Steam Deck.
5. **Game feedback has its own queue.** The existing notice queue drops its items when a terminal closes and joins many items into one message.
6. **The addon in godot-kit stays the game UI.** It already has a report screen with drawing, notes, log and scene info. Only the address, the header and the offline storage change.
7. **All mods share one origin.** They can read each other's `localStorage`. While two mods are open at the same time, the page of one can also script the page of the other and use its `engy` API. A mod page never reaches the Engy page or the master token. This is acceptable for mods that the user writes and keeps the Tailscale setup to one entry. One origin for each mod would close it, and needs one address for each mod.
8. **A global mod is a tab in every project, not a separate page.** The terminals of the project are next to it, so the target is clear, and all mods use one layout and one set of rules.
9. **Mod servers run in a bubblewrap sandbox.** The user trusts the mods, but not every npm package in them. There is no off switch. Linux is the only supported system for server mods.

---

## 9. Out of Scope

| Feature | Reason |
|---------|--------|
| Game download page (port 8766) | A new device must reach it before it has any login. It stays in godot-kit. |
| Blues, Crouton, Lineage Zero, Thinkytown | They are full apps or games, not development tools |
| Mod store, sharing, mods from other people | Needs a permission model |
| Feedback without Tailscale | Would need a public address |
| Web and daemon on different machines | The proxy needs both on one machine. Static mods and feedback do not have this limit. |

---

## 10. Dependencies

| Package | Target | Purpose |
|---------|--------|---------|
| esbuild | web | Bundles TypeScript for static mods. It is a dev dependency today and becomes a runtime dependency. |
| No others planned | web, client | Node HTTP and the existing `ws` package cover the mod host and the proxy. The M3 plan confirms this. |
| Tailscale | Steam Deck, phone | Network path to Engy |

---

## 11. Verification

1. `pnpm blt` passes
2. A mod page cannot read the Engy page's `localStorage`, and a page on another site cannot load a mod
3. A mod sends text to the active terminal when it runs an agent, and gets an error when only a plain shell is open
4. A video in a static mod can seek
5. A game token gets 401 on tRPC, MCP, hooks and the mod host
6. Feedback reaches an idle terminal, waits for a busy one, moves when a terminal closes, and becomes a task when none is open
7. Feedback in the queue is still there after a server restart
8. A release build contains no game token
9. Feedback sent offline on the Steam Deck arrives after it connects
10. Tailscale on the Steam Deck still works in Game Mode and after a SteamOS update
11. A mod server and its child processes end on Stop and on daemon exit
12. `/ui-test` passes on desktop and mobile

---

## 12. Open Questions

| # | Question | Owner | Status |
|---|----------|-------|--------|
| 1 | Does the Tailscale install script for the Steam Deck survive a SteamOS update? Its docs do not say. Plan: test in M2, and document the re-install if it does not. | Engineering | Open |
| 2 | Which workspace links `sound_assets`? A new workspace "Tools" for shared tools. | Aleks | Closed |

---

## 13. Revision History

| Date | Author | Changes | Version |
|------|--------|---------|---------|
| 2026-12-24 | Aleks | Initial draft | 0.1 |
| 2026-12-24 | SRS review | Added terms, `server.keepBasePath` and FR-2.24. Made the terminal target, busy, park, auto start and server exit rules exact. Added `ENGY_MODS_URL`, and the rules for permission prompts, equal mod names and changed server settings. | 0.2 |
| 2026-12-24 | Aleks | Global mods are tabs in every project instead of entries in a header menu. | 0.3 |
| 2026-12-24 | Aleks | Added quick access to mods from every project page on desktop and mobile. | 0.4 |
| 2026-12-24 | Aleks | Static mods support TypeScript. Milo Studio moves from Next.js to Vite. Apps are copied into mod folders, and the standalone apps stay until the user confirms the mods. | 0.5 |
| 2026-12-24 | Aleks | Server mods run in a sandbox. Internet access, writable folders and direct submit are settings in `mod.json`. | 0.6 |
| 2026-12-24 | Aleks | The threat model is a bad npm package in a mod that the user wrote. Corrected what one open mod can do to another. | 0.7 |
