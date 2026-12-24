---
title: Game feedback
status: planning
---

# Plan: M2 Game feedback

## Overview

A game sends text, a screenshot and game info to `/game-feedback` with a game token. Engy submits it to the last-used agent terminal, queues it, or files a task. godot-kit bakes the address and token into dev builds. Requirements are FR-2.1 to FR-2.24 in `../spec.md`. Boundary: no download page, no replies in the game.

## Codebase Context

- `web/src/server/terminal-dispatch.ts`: `canInjectNow`, `injectPromptToTerminal`, `flushDispatchInbox`, `scheduleHoldRetry`, `dropSessionDispatchState`, `parkTerminalSession`, `destroyTerminalSession`
- `web/src/server/ws/terminal-server.ts`: the `ack` focus frame and `recordHumanInput`
- `web/src/server/ws/terminal-session-store.ts`: saved session fields
- `web/src/server/mcp/index.ts` and its `CLAUDE.md`: MCP tools
- godot-kit: `scripts/publish.py` (`build_info`), `scripts/kit_game.py`, `scripts/bug_inbox.py` (`McpSession`), the bug report addon

## Task Group Sequencing

- **TG1: Engy endpoint** has no dependencies. It can run next to M1 TG1 task 1.
- **TG2: godot-kit** depends on TG1.

## TG1: Engy endpoint

1. **Endpoint, tokens, storage and delivery**
   - Files: `web/src/server/db/schema.ts` and a migration, `web/src/server/game-feedback/*` [NEW], `web/server.ts`, `web/src/server/terminal-dispatch.ts`, `web/src/server/ws/terminal-server.ts`, `web/src/server/ws/terminal-session-store.ts`, `web/src/server/mcp/index.ts`, `web/src/server/trpc/routers/project.ts`
   - FR-2.1 to 2.14, NF-2, NF-6, NF-7, NF-10, NF-11
2. **Token list in project settings** (depends on 1)
   - Files: the project settings component and its test
   - FR-2.14

## TG2: godot-kit

3. **Publish, addon and docs** (depends on 1)
   - Files in the godot-kit repo: `scripts/publish.py`, `scripts/kit_game.py`, a new token helper, the addon, `skills/publish/`, `skills/bug-inbox/`, tests
   - FR-2.15 to 2.24

## Out of Scope

- Cleanup of feedback files, removal of the relay on port 8770
