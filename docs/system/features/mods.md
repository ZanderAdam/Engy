---
description: Engy mods — small apps in project tabs, the mod host, the engy.* browser API, the sandbox for mod servers, and the MCP tools.
order: 21
---

# Engy Mods

A mod is a folder with a `mod.json` and a page. Engy shows it in a project, next to the built-in sections. A static mod is a set of files. A server mod also starts a server on the machine of the daemon. The guide for agents that write mods is `plugins/engy/skills/mods/SKILL.md`.

**Threat model.** The user writes the mods, and the attacker is a bad npm package inside one. One open mod can reach another open mod: all mods share one origin, so this is an accepted limit.

## Parts

| Part | Files |
|---|---|
| Find mods, read `mod.json` | `web/src/server/mods/loader.ts` |
| Mod host: tickets, cookies, page policy, static files, bundling, proxy | `web/src/server/mods/{host,session,page-policy,static-files,bundle,server-proxy}.ts` |
| Browser API `/engy.js` and its Engy side | `web/src/server/mods/engy-js.ts`, `web/src/components/mods/{bridge,use-mod-bridge,target}.ts` |
| Byte ranges and cache validators, shared with the media view | `web/src/server/lib/serve-range.ts` |
| Tabs, menus, mod page | `web/src/components/mods/`, `web/src/components/layout/` |
| Trust and server state | `web/src/server/mods/{servers,server-state}.ts`, table `modTrust` |
| Run and sandbox mod servers | `client/src/mods/{manager,sandbox,sandbox-bridge}` |
| Guards for mod file access | `client/src/mods/{confine,write-guard}.ts`, `client/src/ws/{client,path-guard}.ts` |
| tRPC and MCP | `web/src/server/trpc/routers/mod.ts`, `web/src/server/mcp/mod-tools.ts` |

## Where mods come from

Engy reads `<repo>/.engy/mods/<name>/`, `<workspace dir>/mods/<name>/`, `<project dir>/mods/<name>/` and the global folder `{ENGY_DIR}/mods/<name>/`. The server reads repo mods through the daemon, so only from the repo paths of the workspace. The repo, workspace dir or project dir that holds a mod is its **container**. The container of a mod in the global folder is its own mod folder. The container is the limit for what the mod can read and write.

## The mod host

The mod host is a second HTTP listener (`ENGY_MODS_PORT`, default `PORT` + 1). A mod page runs in an iframe of that origin, so it cannot read the Engy token or the Engy page. It takes no Engy token. Engy asks tRPC `mod.openTicket` for a one-time link, and the link sets a session cookie for that one mod.

Mods are optional. A busy mod port writes an error and Engy keeps running.

## engy.* and the terminal

`/engy.js` gives a mod page `engy.context`, `engy.terminal`, `engy.files`, `engy.tasks` and `engy.onTarget`. Each call is a `postMessage` to the Engy page, which checks the sender and does the work with the rights of the user. So the page needs no token.

## Requirements

| ID | Requirement |
|----|-------------|
| FR-MODS-010 | WHEN the system lists the mods of a project, it SHALL read `mod.json` from each mod folder in the repos of the workspace (through the daemon), in the workspace dir, in the project dir and in the global folder `{ENGY_DIR}/mods/`, and SHALL skip a folder without `mod.json`. |
| FR-MODS-020 | The system SHALL require `name` in `mod.json`, default `scope` to `project`, `page` to `index.html` (static) or `/` (server), `internet` and `directSubmit` to `false`, and SHALL treat a mod with `server` as a server mod. |
| FR-MODS-030 | IF a `mod.json` is not valid JSON, has an unknown field or a bad value, has a `root` or `server.cwd` outside the container, or cannot be read, THEN the system SHALL report the path and the reason and SHALL still list the other mods. |
| FR-MODS-040 | IF `server.write` is outside the container, is inside `.git`, or holds the mod folder, `.engy` or the container, or `server.read` is not absolute, overlaps a credential folder or the Engy data folder, or holds the home folder, or a server mod sets `internet`, THEN the system SHALL refuse the mod with the reason. |
| FR-MODS-050 | IF a global, workspace or project `mod.json` is a symlink that leaves its container, or its mod folder is a symlink, THEN the system SHALL refuse the mod with the reason. |
| FR-MODS-060 | WHEN mods of the open project have the same folder name, the system SHALL show the project dir mod over the workspace mod, and the workspace mod over the repo mod. |
| FR-MODS-070 | The system SHALL show a mod with `scope: "global"` in the projects of all workspaces, SHALL NOT show other mods of another project or workspace, and SHALL prefer a mod of the open project over a global mod with the same folder name. |
| FR-MODS-080 | WHEN two listed mods have the same folder name, the system SHALL add the container name (`global` for the global folder) to their labels, and SHALL list one mod folder only once. |
| FR-MODS-090 | WHEN a mod is requested by id, the system SHALL use a mod list that is at most 2 seconds old. |
| FR-MODS-100 | The project view SHALL show a tab for each mod and a `Mods` menu with all mods and the load errors, and the `goMods` shortcut SHALL open that menu. |
| FR-MODS-110 | On mobile, the section menu and the header menu SHALL list the mods and the load errors. |
| FR-MODS-120 | WHEN a mod page is open, the route `.../mods/<mod id>` SHALL give the tab and the document the mod label as title, and project links SHALL NOT carry the `path` parameter into or out of a mod. |
| FR-MODS-130 | WHEN the list cannot read the folder of an open mod, the system SHALL keep the mod page open, and SHALL close it when a list that read the folder does not have the mod. |
| FR-MODS-140 | The Engy page CSP SHALL allow frames only from the mod host origin for that request, and no frames when mods have no address for it. |
| FR-MODS-150 | The mod host SHALL use `ENGY_MODS_PORT`, or `PORT` + 1, and SHALL give a local address its own host name with that port and any other address the origin of `ENGY_MODS_URL`; IF either variable is not valid, THEN the system SHALL refuse it with the reason. |
| FR-MODS-160 | WHEN the Engy page opens a mod, the system SHALL make a ticket that works once, for 60 seconds, only for a page under `/m/<mod id>/`, and SHALL refuse a request with no Origin, an unknown mod or a path that leaves the mod. |
| FR-MODS-170 | WHEN the mod host gets a valid ticket, it SHALL set an `HttpOnly`, `SameSite=Strict` cookie for the paths of that mod and `/engy.js` (`Secure` on https) and redirect to the page without the ticket. |
| FR-MODS-180 | IF a mod request has no session for that mod, THEN the mod host SHALL answer `401`, and it SHALL drop all tickets and sessions when the Engy token changes. |
| FR-MODS-190 | IF a request or upgrade has a Host that is not allowed, or comes from another site or origin, THEN the mod host SHALL answer `403`. |
| FR-MODS-200 | The mod host SHALL send on every answer under `/m/<mod id>/`, refusals included, a policy that limits each source to that mod path, `/engy.js`, `data:` and `blob:`, allows frames of the page only from Engy, and adds `https:` and `wss:` only for a static mod with `internet: true`. |
| FR-MODS-210 | The mod host SHALL serve the files of a static mod for `GET` and `HEAD` only (else `405`), with byte ranges, cache validators, the index page of a folder and `404` for a missing file. |
| FR-MODS-220 | IF a static file path has `..`, a dot file or a hidden separator, or resolves through a symlink outside the container or into `.git`, THEN the mod host SHALL answer `403`. |
| FR-MODS-230 | WHEN a static mod asks for a `.ts` or `.tsx` file, the mod host SHALL answer one JavaScript bundle of it with its relative imports (also CSS and JSON) and `react`. |
| FR-MODS-240 | IF a bundle imports another package or a file that leaves the served folder, THEN the system SHALL NOT read it, and SHALL answer a script that shows the build error with its file and line. |
| FR-MODS-250 | The system SHALL serve `/engy.js` with the Engy origin of the session, and its calls SHALL go only to that origin, accept answers only from it, and fail outside an Engy frame or after 30 seconds (120 for files) without an answer. |
| FR-MODS-260 | The Engy page SHALL answer only `engy` calls that come from the frame of the mod and the mod host origin, SHALL refuse an unknown method or bad parameters, and SHALL send context and target events to that origin only. |
| FR-MODS-270 | The system SHALL give a mod page the context (mod, workspace, project, theme) and `tasks.create` in the open project. |
| FR-MODS-280 | The mod target SHALL be the selected agent terminal of a visible dock of the tab, else the agent terminal of the project that the user focused last and that the docks of the tab can open; IF the selected terminal is a plain shell, its agent has ended or there is none, THEN the system SHALL refuse with the reason. |
| FR-MODS-290 | WHEN a mod sends text, the system SHALL show a hidden target dock first and paste the text without Enter; IF the terminal does not connect in 10 seconds, THEN the send SHALL fail. |
| FR-MODS-300 | IF a mod sends with `submit` and its `mod.json` has no `directSubmit: true`, THEN the system SHALL refuse and name the field. |
| FR-MODS-310 | WHEN a mod with `directSubmit` submits, the server SHALL paste the text and Enter as agent-only input, and SHALL refuse a plain shell, a parked terminal, an ended agent, an agent that is starting (FR-TERMINAL-2450), an agent that waits for an answer and a missing daemon. |
| FR-MODS-320 | The system SHALL resolve mod file paths from the container, and IF a path is absolute or leaves it, THEN SHALL refuse it before any daemon call. |
| FR-MODS-330 | WHEN the daemon lists or reads for a mod, it SHALL refuse a real path that is outside the allowed roots or the container, is inside `.git` or the Engy data folder, and a container that holds Engy secrets; a container inside the Engy data folder can use its own files. |
| FR-MODS-340 | WHEN a mod page reads a file, the system SHALL read it in chunks of at most 4 MiB and refuse a file above 32 MiB; a write above 32 MiB SHALL be refused too. |
| FR-MODS-350 | WHEN a mod page writes a file, the daemon SHALL also refuse a `mod.json` and a path under `.engy` outside the mod folder, on real paths. |
| FR-MODS-360 | WHEN a page of a server mod writes, the daemon SHALL allow only paths inside its `server.write` folders. |
| FR-MODS-370 | The system SHALL start a server mod with no click only when its `server`, `internet` and `directSubmit` settings match the last click on Start; a click on settings that changed after the page showed them SHALL be refused. |
| FR-MODS-380 | The Start screen SHALL show the command, the write and read folders, a warning for `directSubmit` and a note when the settings changed. |
| FR-MODS-390 | WHEN a trusted and stopped server mod opens, the page SHALL start it once, and SHALL NOT restart a server that stopped or failed while the mod is open. |
| FR-MODS-400 | WHEN a mod is gone or its trusted settings changed, the system SHALL stop its server at the next mod list. |
| FR-MODS-410 | WHEN a mod server starts, the daemon SHALL run its command with no shell in a `bwrap` sandbox, replace `${PORT}`, set `PORT` and `ENGY_MOD_BASE_PATH`, and reach it through a port on `127.0.0.1` for HTTP and WebSocket. |
| FR-MODS-420 | The sandbox SHALL let the server read only the system folders, its program, the container and `server.read`, write only `server.write`, and SHALL hide the home folder, the Engy data folder, the host network and the variables of the daemon. |
| FR-MODS-430 | IF a path of a start request is outside the allowed roots, THEN the daemon SHALL refuse the start. |
| FR-MODS-440 | IF a cwd, mod folder or write folder leaves the container, a write folder holds `.git`, a `mod.json`, a `mods` folder, `.engy`, the mod folder or another mod, a read folder can expose credentials or host sockets, the container holds the home folder or secrets, or the command is in a write folder, THEN the daemon SHALL refuse the start. |
| FR-MODS-450 | IF `bwrap` is missing or the sandbox does not start, THEN the daemon SHALL NOT run the server, and SHALL report how to install it. |
| FR-MODS-460 | IF the command is not found, the port does not open in 60 seconds or the server exits, THEN the system SHALL report the status `failed` with the reason and the exit code, and SHALL end the processes that are left. |
| FR-MODS-470 | The daemon SHALL run one server for each mod and keep its last 500 log lines, each at most 2000 characters. |
| FR-MODS-480 | WHEN a mod server is stopped or the daemon shuts down, the daemon SHALL send SIGTERM, send SIGKILL after 5 seconds, and leave no process and no socket folder. |
| FR-MODS-490 | The system SHALL keep the server state that the daemon sends, clear it when the daemon disconnects, and ask again for trusted mods when a daemon registers. |
| FR-MODS-500 | The proxy SHALL send requests and upgrades to the mod server without the `/m/<mod id>` prefix (unless `keepBasePath`), without Engy cookies and `x-engy-*` headers, with `x-forwarded-host`, `-proto` and `-prefix`, and with the body framing kept. |
| FR-MODS-510 | The proxy SHALL replace the policy headers of the mod server with the page policy, drop its host-wide headers and Engy cookies, put the prefix back on a root redirect and drop a redirect to another path of the mod host. |
| FR-MODS-520 | IF the mod server does not run, does not answer or answers with bad HTTP, THEN the mod host SHALL answer `502` and keep running. |
| FR-MODS-530 | WHEN the MCP tool `listMods` is called, the system SHALL return the mods and load errors of the project of the caller, or of `projectId`, with status, trust, page URL and the local URL of a running server. |
| FR-MODS-540 | WHEN `startMod` is called, the system SHALL start only a mod that the user trusted and wait at most 60 seconds for its state; `stopMod` SHALL stop the server of a mod. |
| FR-MODS-550 | WHEN `install-packages.sh` runs, it SHALL install with scripts off in a sandbox that writes only the mod folder and has no home, and SHALL refuse the home folder, a credential folder and a mod with no lock file unless `--update` is set. |
| FR-MODS-560 | The system SHALL show each mod in `{ENGY_DIR}/mods/` as a global mod, whatever its `scope`, and SHALL show the load errors of that folder in every project. |
| FR-MODS-570 | The container of a mod in `{ENGY_DIR}/mods/` SHALL be its own mod folder, so it cannot use the files of another global mod or other files of the Engy data folder. |

## Sources

No prior knowledge found.
