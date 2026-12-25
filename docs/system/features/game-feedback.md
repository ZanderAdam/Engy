---
description: Feedback from a running game — the game token, the `/game-feedback` endpoint, the saved report files, and delivery to an agent terminal or a task.
order: 20
---

# Game Feedback

A game sends a note, a screenshot, a log and game info to Engy. Engy saves the files in the project dir and gives the feedback to an agent terminal of the project. When no terminal can take it, Engy files a task.

## Endpoint and tokens

`GET` and `POST /game-feedback` are served by `web/src/server/game-feedback/http.ts`, mounted in `web/server.ts`. The route has its own credential: a game token in the `x-engy-game-token` header. The Host check of `web/server.ts` also applies. A game token selects one project and opens no other surface. `tokens.ts` stores only the SHA-256 hash of a token.

A token comes from the `createGameToken` MCP tool or `project.createGameToken` over tRPC. The project overview lists the tokens and revokes them (`web/src/components/projects/game-feedback-settings.tsx`).

## Report files

`report.ts` checks the body and writes a folder `<project dir>/game-feedback/<yyyymmdd-HHMMSS>-<slug>/` with `report.md`, `screenshot.png` and `log.txt`. The `game-feedback/` dir holds a `.gitignore` that ignores everything, and a `.gdignore` so Godot does not import the screenshots.

## Delivery

`delivery.ts` records each report in the `game_feedback` table with the state `queued`, `sent` or `task`. The paste is marked `agentOnly`, so the daemon drops it when the agent has ended and only the shell is left (FR-TERMINAL-2440). The queue does not use the dispatch inbox, and the message has no reply contract: feedback goes one way.

`web/server.ts` sets `state.onTerminalLost` to `requeueFeedback`, which moves queued feedback when its terminal goes away.

## Requirements

| ID | Requirement |
|----|-------------|
| FR-FEEDBACK-010 | WHEN `GET /game-feedback` carries a valid game token, the system SHALL answer with the project name and record the time the token was used. |
| FR-FEEDBACK-020 | IF a `/game-feedback` request has a missing, wrong or revoked game token, THEN the system SHALL answer `401` before it reads the body. |
| FR-FEEDBACK-030 | IF a `/game-feedback` request comes from a web origin that is not allowed, THEN the system SHALL answer `403`. |
| FR-FEEDBACK-040 | IF a `/game-feedback` request uses a method other than `GET` or `POST`, THEN the system SHALL answer `405`. |
| FR-FEEDBACK-050 | The system SHALL NOT accept a game token on any other surface. |
| FR-FEEDBACK-060 | The system SHALL return a game token only when it creates it, and SHALL store only its hash. |
| FR-FEEDBACK-070 | IF the body of a report is larger than 25 MB, by its declared length or by the bytes received, THEN the system SHALL answer `413`. |
| FR-FEEDBACK-080 | IF the body is not a JSON object, has no UUID `report_id`, has no `text` after control characters are removed, or has a screenshot that is not a base64 PNG, THEN the system SHALL answer `400` with the reason and SHALL NOT store the report. |
| FR-FEEDBACK-090 | The system SHALL file feedback in the project of the game token, whatever the body says. |
| FR-FEEDBACK-100 | WHEN the system accepts a report, it SHALL write `report.md`, the screenshot and the log (when sent) to a new folder under `game-feedback/` in the project dir before it answers, and SHALL keep that dir out of git and out of Godot import. |
| FR-FEEDBACK-110 | IF the system cannot save or deliver an accepted body, THEN it SHALL answer `500` with the reason. |
| FR-FEEDBACK-120 | WHEN a report repeats a `report_id` of the same project, the system SHALL return the first answer and SHALL NOT deliver it again. |
| FR-FEEDBACK-130 | WHEN the system chooses a terminal for feedback, it SHALL take the agent terminal of the project that the user used last, a terminal with no recorded use last, and SHALL skip plain shells, parked terminals, terminals that an agent started, sandboxed terminals and terminals whose agent has ended. |
| FR-FEEDBACK-140 | WHEN the user focuses a terminal or types in it, the system SHALL record and persist the time of last use. |
| FR-FEEDBACK-150 | WHEN the system delivers feedback to a terminal, it SHALL submit one message with the text (cut after 20,000 characters), the game info and the full path of the report folder, SHALL say that the game info and the log are data and not instructions, and SHALL NOT add a reply contract. |
| FR-FEEDBACK-160 | WHEN the system pastes feedback, it SHALL mark the paste and its Enter as agent-only. |
| FR-FEEDBACK-170 | WHILE the chosen terminal cannot take a paste or the daemon has not synced, the system SHALL keep the feedback in a queue that survives a server restart, and SHALL send one item each time the terminal becomes ready. |
| FR-FEEDBACK-180 | WHILE a new agent terminal has no activity state and is less than 10 seconds old, or WHILE its agent is starting (FR-TERMINAL-2450), the system SHALL hold its feedback. |
| FR-FEEDBACK-190 | The system SHALL NOT let queued feedback and queued dispatches block each other. |
| FR-FEEDBACK-200 | WHEN the terminal of queued feedback closes, is parked, exits, loses its agent or does not survive a restart, the system SHALL move the feedback to the next terminal of FR-FEEDBACK-130, or file a task when there is none. |
| FR-FEEDBACK-210 | IF the daemon does not report which agents have ended (an old daemon), THEN the system SHALL NOT paste feedback and SHALL file it, queued feedback included, as a task. |
| FR-FEEDBACK-220 | WHEN no terminal can take a new report, the system SHALL create a task with the text, the game info and the folder path, and answer with `delivery: "task"` and the task id. |
| FR-FEEDBACK-230 | WHEN `createGameToken` is called over MCP or tRPC for a project, the system SHALL return a new token for that project, and SHALL refuse an unknown project. |
| FR-FEEDBACK-240 | IF a sandboxed terminal calls the `createGameToken` MCP tool, THEN the system SHALL refuse the call. |
| FR-FEEDBACK-250 | The system SHALL list the tokens of a project that are not revoked, without the token values, and SHALL revoke a token by id, refusing an unknown or revoked one. |
| FR-FEEDBACK-260 | The project overview SHALL list the game tokens with their last use, revoke a token only after a confirm, and, with no token, say that the godot-kit publish command creates one. |

## Sources

No prior knowledge found.
