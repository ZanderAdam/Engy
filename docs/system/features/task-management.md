---
description: Task and task-group lifecycle, dependency graph, Eisenhower fields, bulk operations, and MCP surface.
order: 4
---

# Task Management

Tasks are the atomic unit of work in Engy. Each task belongs to an optional project, and may be further grouped by milestone reference (a free-text key matching a plan file on disk) and by a task group (a named container that may sit inside a milestone or stand alone). The full hierarchy is: Workspace → Project → Milestone → TaskGroup → Task, with the milestone level optional for both tasks and groups.

## Key source files

- `web/src/server/trpc/routers/task.ts` — tRPC procedures: `create`, `list`, `get`, `update`, `listBySpecId`, `delete`, `bulkUpdate`, `bulkDelete`
- `web/src/server/trpc/routers/task-group.ts` — tRPC procedures: `create`, `list`, `get`, `update`, `delete`
- `web/src/server/tasks/validation.ts` — `validateDependencies()` (dedup, existence check, iterative-DFS cycle detection) and `attachBlockedBy()` (hydrates the `blockedBy` array from the `task_dependencies` join table)
- `web/src/server/tasks/task-group-numbering.ts` — `nextNumInMilestone()` (sequential counter per `(projectId, milestoneRef)` bucket)
- `web/src/server/mcp/index.ts` — MCP tools: `createTask`, `updateTask`, `listTasks`, `getTask`, `deleteTask`, `bulkUpdateTasks`, `bulkDeleteTasks`, `createTaskGroup`, `listTaskGroups`, `getTaskGroup`, `updateTaskGroup`, `deleteTaskGroup`
- `web/src/server/db/schema.ts` — `tasks`, `taskGroups`, `taskDependencies` tables
- `web/src/server/plan/service.ts` — `readTaskPlan()` used by `getTask` MCP tool to attach `.plan.md` content

## Tasks

A task row (`tasks` table) carries: `title`, `description`, `status` (`backlog`/`todo`/`in_progress`/`review`/`done`/`wont_do`), `type` (`ai`/`human`), `importance` (`important`/`not_important`), `urgency` (`urgent`/`not_urgent`), `needsPlan`, `specId`, `subStatus` (`planning`/`implementing`/`blocked`/`failed`/`plan_review`), `sessionId`, `feedback`, and foreign keys to project and task group.

`done` and `wont_do` are both closed statuses; `isClosedTaskStatus()` in `web/src/lib/task-status.ts` is the single check used for project, spec and milestone completion, progress counts, and hiding closed tasks. The kanban board has no separate Won't Do lane: `kanbanLaneOf()` puts `wont_do` tasks in the Done lane, where they keep a red X icon instead of the green check.

On creation, defaults are: `status='todo'`, `type='human'`, `needsPlan=true`, `importance='not_important'`, `urgency='not_urgent'`. The `blockedBy` relationship is stored in the separate `task_dependencies` join table (cascade-deleted when either task is deleted) and hydrated onto query results by `attachBlockedBy()`.

Both the tRPC and MCP surfaces share `validateDependencies` and `attachBlockedBy` from `web/src/server/tasks/validation.ts`, and `bulkUpdateTasks` and `bulkDeleteTasks` from `web/src/server/tasks/bulk.ts`. `task.create`, `task.update`, `task.bulkUpdate`, and `task.bulkDelete` all run inside a `db.transaction()`; single `task.delete` does not — it issues a bare `db.delete` followed by a broadcast. Every state-changing mutation fires `broadcastTaskChange` from `web/src/server/ws/broadcast.ts` so connected browsers receive real-time updates.

## Task groups

A task group (`task_groups` table) is a named container within a `(projectId, milestoneRef)` bucket. `milestoneRef` is nullable: a group created without one is standalone, and is numbered in the `(projectId, NULL)` bucket alongside other standalone groups of the same project. Its `numInMilestone` counter is assigned by `nextNumInMilestone()` which queries `MAX(numInMilestone)` for the bucket and returns `max + 1` (starts at 1 for empty buckets). Deletion leaves gaps — survivors are never renumbered. Task groups have a `status` enum (`planned`/`active`/`review`/`complete`) and an optional `repos` JSON array.

## MCP surface

The MCP `updateTask` tool accepts an optional `memories[]` array; each entry is inserted as a `fleetingMemory` row scoped to the task's workspace (resolved via `project.workspaceId`). If the task has no `projectId` the memories passthrough is silently skipped.

`listTasks` defaults to compact mode (`compact: true`), which returns only `id`, `title`, `status` and `blockedBy` per task, so large lists stay small in agent context. Passing `compact: false` returns the full rows with `description` and `specPath`. `getTask` is the full-detail call: it returns the task row, `blockedBy`, `specPath`, and `planContent` — the contents of the task's `.plan.md` file, read by `readTaskPlan()` from `web/src/server/plan/service.ts`. It omits every field whose value is `null` (including `planContent` when no plan file exists) and always omits `sessionId`. The tRPC `task.list` and `task.get` procedures are not shaped this way, because the UI reads full rows.

## AI task auto-start

When `task.create` is called with `type:'ai'`, a `todo` status (the default; a caller that starts the task itself passes `in_progress`) and neither `taskGroupId` nor `milestoneRef` is set, `triggerAutoStart` is called fire-and-forget after the transaction commits. The same trigger fires on `task.update` when `type` changes from a non-`ai` value to `ai` under the same conditions. The execution mechanics live in the execution-engine area; task management only initiates the trigger.

## Eisenhower fields

`importance` and `urgency` are independent two-value enums stored verbatim on the task row. They are accepted on both create and update and persisted without any derived computation. The UI (`web/src/app/w/[workspace]/tasks/page.tsx`) renders these as an Eisenhower matrix, but the server imposes no matrix-placement logic.

## Requirements

| ID | Requirement (EARS) |
|----|--------------------|
| FR-TASK-010 | WHEN `task.create` is called, the system SHALL insert a task row with `status='todo'`, `type='human'`, `needsPlan=true`, and `blockedBy=[]` as defaults, and broadcast a `created` task-change event. |
| FR-TASK-020 | WHEN `task.create` or `task.update` is called with a `blockedBy` array, the system SHALL deduplicate the entries and validate that every referenced task id exists, rejecting unknown ids with a `BAD_REQUEST` / MCP error identifying the missing id. |
| FR-TASK-030 | IF `task.update` is called with a `blockedBy` array that contains the task's own id, THEN the system SHALL reject the request with the error "A task cannot block itself". |
| FR-TASK-040 | IF updating a task's `blockedBy` array would create a cycle in the dependency graph, THEN the system SHALL reject the request with the error "Circular dependency detected" using an iterative depth-first search. |
| FR-TASK-050 | WHEN `task.update` is called with a `blockedBy` array, the system SHALL atomically replace all existing dependency rows for that task with the new set, clearing all blockers when the array is empty. |
| FR-TASK-060 | WHEN a blocker task is deleted, the system SHALL remove its corresponding `task_dependencies` rows via `onDelete: cascade`, so the formerly-blocked task resolves to an empty `blockedBy` array. |
| FR-TASK-070 | WHEN `task.create` or `task.update` is called with `importance` or `urgency` values, the system SHALL persist them verbatim (`important`/`not_important` and `urgent`/`not_urgent`) without computing any derived field. |
| FR-TASK-080 | WHEN `task.create` or `task.update` is called with `subStatus`, `sessionId`, or `feedback`, the system SHALL persist the supplied values; each field is independently nullable and can be cleared by passing `null`. |
| FR-TASK-090 | WHEN `task.bulkUpdate` or the MCP `bulkUpdateTasks` tool is called with an `ids` array and a `status`, `milestoneRef`, or `taskGroupId` value, the system SHALL update all matched tasks atomically in a single transaction, fire an `updated` broadcast per task, skip any ids that do not exist, and return `{updated: 0}` for an empty `ids` input. |
| FR-TASK-100 | WHEN `task.bulkDelete` or the MCP `bulkDeleteTasks` tool is called with an `ids` array, the system SHALL delete all found tasks atomically, fire a `deleted` broadcast per task, skip ids that do not exist, and return `{deleted: 0}` for an empty `ids` input. |
| FR-TASK-110 | WHEN `task.list` or the MCP `listTasks` tool is called with any combination of `projectId`, `milestoneRef`, `taskGroupId`, and `status` filters, the system SHALL apply them with AND logic, hydrating each result's `blockedBy` array from `task_dependencies`. |
| FR-TASK-140 | WHEN the MCP `updateTask` tool is called with a `memories` array and the task has a `projectId`, the system SHALL insert each entry as a `fleetingMemory` row scoped to the task's workspace, having first dropped entries with empty content; IF the task has no `projectId`, THEN the memories SHALL be silently skipped. |
| FR-TASK-150 | WHEN `taskGroup.create` or the MCP `createTaskGroup` tool is called, the system SHALL assign `numInMilestone` as `MAX(numInMilestone) + 1` within the `(projectId, milestoneRef)` bucket, starting at 1 for an empty bucket, with gaps left by deletions never refilled. |
| FR-TASK-160 | WHEN `taskGroup.get` / `getTaskGroup` or `taskGroup.update` / `updateTaskGroup` is called with an id that does not exist, the system SHALL return `NOT_FOUND` / MCP error. |
| FR-TASK-170 | WHEN `task.create` is called with `type:'ai'` and `status:'todo'` and neither `taskGroupId` nor `milestoneRef` is set, the system SHALL invoke `triggerAutoStart` fire-and-forget after the transaction commits; the same trigger SHALL fire on `task.update` when `type` transitions to `'ai'` under the same conditions. |
| FR-TASK-180 | WHEN `taskGroup.create` or the MCP `createTaskGroup` tool is called without a `milestoneRef`, the system SHALL create a standalone group with a NULL `milestone_ref`, numbered within the `(projectId, NULL)` bucket by the same `MAX + 1` rule. |
| FR-TASK-190 | WHEN `taskGroup.list` or the MCP `listTaskGroups` tool is called with `milestoneRef` set to `null`, the system SHALL return only groups whose `milestone_ref` IS NULL; omitting the filter SHALL return groups regardless of milestone. |
| FR-TASK-200 | WHEN the MCP `listTasks` tool is called with `compact` omitted or `true`, the system SHALL return only `id`, `title`, `status`, and `blockedBy` for each task; passing `compact: false` SHALL return the full task rows with `description` and `specPath`. |
| FR-TASK-210 | WHEN the MCP `getTask` tool is called, the system SHALL return the task row, its `blockedBy` array, its `specPath`, and a `planContent` field with the task's `.plan.md` file content, omitting every field whose value is `null` and always omitting `sessionId`. |
| FR-TASK-220 | WHEN the user picks a milestone in the task dialog, the system SHALL list only that milestone's task groups and keep the chosen group only if it belongs to that milestone; WHEN the user picks a task group, the system SHALL set the task's milestone to the group's milestone. |
| FR-TASK-230 | The system SHALL label milestones and task groups in the task dialog and the task filter with their ids (`M3 Search`, `M3 TG2 Indexer`, `TG1 Chores` for a standalone group) so a search by id or name finds them. |
| FR-TASK-240 | The system SHALL treat tasks with status `done` or `wont_do` as closed when it checks project and spec readiness and when it builds milestone and task-group filter options. |
| FR-TASK-250 | The system SHALL show tasks with status `wont_do` in the Done kanban lane and SHALL NOT render a separate Won't Do lane; dropping a card on the Done lane SHALL set `done`, except that a `wont_do` card dropped inside the Done lane SHALL keep `wont_do`. |
| FR-TASK-260 | IF a task is created or updated (tRPC `task.create`/`task.update`, MCP `createTask`/`updateTask`) with a title that is empty or only whitespace, THEN the system SHALL reject the request; accepted titles SHALL be stored trimmed. |
| FR-TASK-280 | WHEN the user turns on Select mode on the project overview, the browser SHALL let the user select milestone, group and ungrouped tasks and SHALL show the same bulk-action bar as the task pages; "Select All" SHALL cover only tasks the overview can show, including tasks in collapsed rows. |
| FR-TASK-290 | WHEN the user clicks "Copy IDs" in the bulk-action bar, the browser SHALL copy the selected visible tasks as comma-separated `<workspace-slug>-T<id>` slugs and SHALL confirm the copy. |
| FR-TASK-300 | WHEN the user clicks "Implement in terminal" in the bulk-action bar, the browser SHALL open one terminal whose prompt names every selected visible task that is not closed, with plan paths for tasks that need a plan, and SHALL move backlog and todo tasks to `in_progress`. |
| FR-TASK-310 | IF a selected visible task that is not closed needs a plan and has none, THEN the browser SHALL disable "Implement in terminal" and SHALL name the tasks that block it. |
| FR-TASK-320 | WHEN the user picks a status from the "Status" menu in the bulk-action bar, the browser SHALL set that status on every selected visible task and SHALL leave Select mode. |
| FR-TASK-330 | WHEN a client asks for a task's sessions (`task.listSessions` / MCP `listTaskSessions`), the system SHALL return, newest first, every linked or spawned-for terminal from any worktree with its state (`live`, `parked` or `ended`), and every background execution of the task or linked to it. |
| FR-TASK-340 | WHILE a task has sessions, the task dialog SHALL show a Sessions tab. WHEN the user picks Open on a live or parked terminal, the browser SHALL focus it, or switch to its project and worktree first; WHEN the user picks Resume on an ended Claude terminal, the browser SHALL open `claude --resume <conversation id>` in its original directory and container mode, bound to the task. Ended Codex terminals and executions SHALL show no action. |
| FR-TASK-350 | The task card SHALL give every icon-only control (drag handle, done checkbox, copy id, plan or implement action, more-actions menu, type toggle, status menu, terminal button) an accessible name that says what it does, and SHALL show that name as a tooltip on hover. |
| FR-TASK-360 | WHEN `task.create` or the MCP `createTask` tool is called with a `status`, the system SHALL store that status instead of the `todo` default; a task created with any status other than `todo` SHALL NOT trigger AI task auto-start. |
| FR-TASK-370 | WHEN the user picks "Create and start" in the New Task dialog, the browser SHALL create the task with status `in_progress` and SHALL open one claude terminal bound to it, which runs the plan skill on the host when the task needs a plan, or else the implement skill (in the container when the workspace enables containers), with the same prompt as the task card's plan or implement action. WHILE the dialog's project is still loading or has no project directory or workspace repo, "Create and start" SHALL be disabled; a dialog opened without a project SHALL NOT show it. The New Task dialog SHALL name the workspace and project it creates the task in, by their display names. |
| FR-TASK-380 | WHEN a client asks for a task's sessions (`task.listSessions` / MCP `listTaskSessions`), the system SHALL return with each session the GitHub PRs recorded for it (repo, number, URL), oldest first, and SHALL add a PR's title WHILE the PR poller lists that PR as open. |
| FR-TASK-390 | WHEN the PR poller first sees an open PR whose head branch and repo match a background execution (FR-PRMON-040), the system SHALL record that PR for the execution session, so the PR shows on the execution's tasks. |
| FR-TASK-400 | WHILE any session of a task has a recorded PR, the task dialog SHALL show each PR once under the title, as a link to GitHub with its `owner/repo#number` and, when known, its title. |
| FR-TASK-410 | WHILE a task has recorded PRs (FR-TASK-380), its task card SHALL show a PR control in the top row. WHEN the task has one PR, the control SHALL show `#<number>` and open the PR on GitHub in a new tab; WHEN it has more, the control SHALL show the count and open a menu with one GitHub link per PR. Activating the control SHALL NOT open the task dialog. |

## Sources

No prior knowledge found.
