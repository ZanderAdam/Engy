---
title: Server mods
status: planning
---

# Plan: M3 Server mods

## Overview

The daemon starts and stops the server of a mod, and the mod host proxies to it. The sound library and Milo Studio move to Engy. Requirements are FR-3.1 to FR-3.10 in `../spec.md`. Boundary: no idle stop, no server on a different machine.

## Codebase Context

- M1 gives the loader, the mod host, the frame and the contracts in `m1-static-mods.plan.md`
- `client/src/runner/`, `client/src/terminal/manager.ts`: process start, and the environment that must not hold Engy secrets

## Shared contracts

- **Daemon messages:** `MOD_SERVER_START_REQUEST`, `MOD_SERVER_STOP_REQUEST`, `MOD_SERVER_STATUS_REQUEST` with responses, and the event `MOD_SERVER_STATE`.
- **State:** `{ modId, status: 'stopped' | 'starting' | 'running' | 'failed', port, exitCode, error, log: string[] }`.
- **Trust:** table `mod_trust` with the mod id and a SHA-256 of `server.command` and `server.cwd`.
- **tRPC:** `mod.start`, `mod.stop`, `mod.state`. **MCP:** `listMods`, `startMod`, `stopMod`.

## Task Group Sequencing

- **TG1: Process and proxy** depends on M1 and on M2 TG1 (both change the schema and the MCP index).
- **TG2: Frame controls** depends on TG1.
- **TG3: App moves** depends on TG2.

## TG1: Process and proxy

1. **Daemon manager, trust, proxy and MCP tools**
   - Files: `client/src/mods/*` [NEW], `client/src/ws/client.ts`, `client/src/index.ts`, `common/src/ws/protocol.ts`, `web/src/server/ws/server.ts`, `web/src/server/mods/*`, `web/src/server/db/schema.ts` and a migration, `web/src/server/trpc/routers/mod.ts`, `web/src/server/mcp/mod-tools.ts` [NEW]
   - FR-3.1 to 3.10, NF-8

## TG2: Frame controls

2. **Start, Stop, state and log in the frame**
   - Files: `web/src/components/mods/*`
   - FR-3.3, 3.6, 3.8

## TG3: App moves

3. **Sound library** in `sound_assets` and its `suggest-sounds` skill
4. **Milo Studio** in `milo-space-adventure`

## Out of Scope

- Stop of unused servers (D-1), mods from worktrees (D-3)
