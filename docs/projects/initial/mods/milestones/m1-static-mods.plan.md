---
title: Static mods and the engy API
status: planning
---

# Plan: M1 Static mods and the engy API

## Overview

Engy finds mods, serves them from a second port, shows them as project tabs, and gives them the `engy.*` API. Requirements are FR-1.1 to FR-1.20 in `../spec.md`. Boundary: no server mods, no game feedback, no skill.

## Codebase Context

- `web/src/server/project/custom-actions.ts`: loader pattern (daemon read for repos, `readFileSync` for the project dir, strict Zod, per-file errors)
- `web/src/server/ws/server.ts`: `dispatchDaemonOp`, `dispatchDirList`, `dispatchFileRead`, `dispatchFileWrite`
- `client/src/ws/client.ts`, `client/src/ws/path-guard.ts`: daemon handlers and `assertDaemonRootAllowed`
- `web/src/server/lib/network-config.ts`, `host-gate.ts`: Host, Origin and token checks
- `web/src/lib/csp.ts`, `web/src/proxy.ts`: page policy
- `web/src/components/layout/header/sections.ts`, `web/src/components/tabs/tab-content.tsx`, the project `layout.tsx`: project tabs
- `web/src/components/terminal/use-send-to-terminal.ts`: `insertToTerminal`, `resolveTargetSession`
- `web/src/server/comment-delivery.ts`: send by session id through the server

## Shared contracts

- **Mod id:** the first 8 hex characters of the SHA-256 of the absolute mod folder path, then `-`, then the folder name as a URL-safe slug.
- **`listMods(state, { workspaceId, projectId })`** in `web/src/server/mods/loader.ts` returns `{ mods: ModInfo[], errors: { sourcePath, message }[] }`.
- **`ModInfo`:** `{ id, name, label, icon, scope: 'project' | 'global', kind: 'static' | 'server', page, dir, containerDir, rootDir, source: 'repo' | 'workspace' | 'project', server?: { command, cwd, keepBasePath } }`. `containerDir` is the repo, workspace dir or project dir. File calls are relative to it.
- **`getModById(state, id)`** finds a mod in all workspaces.
- **tRPC router `mod`:** `list`, `openTicket`, `fileList`, `fileRead`, `fileWrite`, `sendToTerminal`.
- **Mod host settings:** `ENGY_MODS_PORT` (default `PORT` + 1) and `ENGY_MODS_URL` (optional public origin). `resolveModsOrigin(requestHost, protocol)` gives the same host name with the mods port for a loopback or bind host, else `ENGY_MODS_URL`.
- **Session:** `openTicket` returns `{ url }` with a one-time ticket that lives for 60 seconds. `GET /_open?ticket=…&to=/m/<id>/…` on the mod host sets the cookie `engy_mods` (HttpOnly, SameSite=Strict) and redirects. `to` must be a path under `/m/`. The session records the Engy origin, which the mod host uses for `frame-ancestors`.
- **Bridge messages:** page to Engy `{ engy: 1, id, method, params }`, Engy to page `{ engy: 1, id, ok, result | error }`, event `{ engy: 1, event: 'target', data }`.

## Task Group Sequencing

- **TG1: Backend** has no dependencies.
- **TG2: UI** depends on TG1.
- **TG3: First mod** depends on TG2.

## TG1: Backend

1. **Mod loader, ranged daemon read and `mod` router**
   - Files: `common/src/ws/protocol.ts`, `client/src/ws/client.ts`, `web/src/server/ws/server.ts`, `web/src/server/mods/loader.ts` [NEW], `web/src/server/trpc/routers/mod.ts` [NEW], the tRPC root router
   - FR-1.1, 1.2, 1.3, 1.14, 1.16, 1.17, NF-3, NF-9
   - Add `FILE_READ_RANGE_REQUEST` and response: `{ size, mtimeMs, base64 }` for `offset` and `length`, at most 4 MiB a call, with the same root and symlink guards as the other reads.
2. **Mod host** (depends on 1)
   - Files: `web/src/server/mods/host.ts` [NEW], `web/src/server/mods/session.ts` [NEW], `web/src/server/mods/engy-js.ts` [NEW], `web/server.ts`, `web/src/lib/csp.ts`, `web/src/proxy.ts`, `web/src/server/lib/network-config.ts`, `scripts/dev.mjs`, `scripts/dev-env.mjs`, `turbo.json`, `ecosystem.config.js`, `.env.example`, README
   - FR-1.5 to 1.10, 1.18, NF-4, NF-5, NF-10

## TG2: UI

3. **Mod tabs, frame and bridge** (depends on 2)
   - Files: `web/src/components/mods/*` [NEW], header sections, project layout, mobile header, tab content, tab state
   - FR-1.4, 1.11, 1.12, 1.13, 1.15, 1.18, 1.19, 1.20

## TG3: First mod

4. **Shanty packs in SpaceCorsair** (depends on 3)
   - Files in the SpaceCorsair repo: `.engy/mods/shanties/`, `tools/shanties/song_browser.py`
   - Add "Send to terminal" next to the copy button.

## Out of Scope

- Server mods (M3), game feedback (M2), the skill and the gallery (M4)
