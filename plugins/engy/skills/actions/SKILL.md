---
name: actions
description: "This skill should be used when the user wants a one-click Engy button that runs a shell command for the project, such as 'add a button that runs my Godot game', 'add a run button to the project header', 'add a quick action', 'make a button to start the dev server', 'add a run button but don't commit anything', or 'edit/remove an Engy action'. It writes .engy/actions.json in a repo or actions.json in the Engy project dir. Not for buttons in the user's own app UI or for GitHub Actions."
---

# Custom Action Buttons

A custom action is a button in the Engy project header. One click opens a plain terminal and runs one shell command, for example `godot --path .` to start a game. The terminal stays open as a shell after the command ends. The command runs only on a click, never by itself.

## Where actions live

Actions live in JSON files. Edit them with Read, Edit and Write. There is no MCP tool for actions.

| File | Use it when | Runs in |
|---|---|---|
| `<repo>/.engy/actions.json` | The button should be shared with everyone who uses the repo. The user commits the file. | That repo, or its worktree when the header shows a worktree. A repo file may not set `repo`. |
| `<project dir>/actions.json` | The repo must stay clean: a work repo, "don't commit", "just for me". | The linked repo named by `repo`, or the first linked repo. |

Engy reads the repo file only from the main checkout listed in `repos`, never from a worktree. Write it under the path from `repos`. If you work in a worktree and write it there, the button shows only after the branch merges. For a button now, use the project file.

Both files use one format:

```json
{
  "actions": [
    { "label": "Run game", "command": "godot --path .", "icon": "play" },
    { "label": "Export", "command": "godot --headless --export-release Linux build/game.x86_64", "icon": "build" }
  ]
}
```

- `label` (required): button text. Short, 1 to 3 words.
- `command` (required): the shell command, as the user would type it in the repo dir. Multi-step commands use `&&`.
- `icon` (optional): one of `play`, `build`, `test`, `debug`, `terminal`, `deploy`. Default `play`.
- `repo` (project file only, optional): the absolute path of a linked repo, exactly as `getWorkspaceDetails` lists it in `repos`.

Any other field makes the whole file invalid. When both files have the same label for the same repo, the project action replaces the repo action.

## MCP Tools

- `getProjectDetails(projectId)` — use `paths.projectDir` (absolute). The top-level `projectDir` is only a slug. Also returns `workspaceId`.
- `getWorkspaceDetails(workspaceId)` — the linked `repos`.
- `listProjects(workspaceId)` — find the project when its id is not known.

## Workflow

1. **Find the project.** Take the project id from the session context. If it is not known, use `listProjects` or ask. Call `getProjectDetails`, then `getWorkspaceDetails` for `repos`. If the workspace has several repos and the request does not name one, ask which repo.
2. **Pick the file.** Use the repo file when the user wants the button shared. Use the project file when they say the repo must stay clean, or when you can only write in a worktree and they want the button now. If neither is clear, ask once: "Share the button through git (repo file), or keep it only in Engy (project file)?"
3. **Pick the command.** If the user gave one, use it as written. Otherwise look in the repo and suggest one:

   | Repo has | Suggested command |
   |---|---|
   | `project.godot` (find it; it is often in a subfolder) | `godot --path <dir of project.godot, relative to the repo>`. If `godot` is not on `PATH`, try `godot4`, and ask. |
   | `package.json` | `pnpm <script>` / `npm run <script>` for the script the user means (`dev`, `start`, `test`), by the lock file present |
   | `Makefile` | `make <target>` |
   | `Cargo.toml` | `cargo run` |
   | `pyproject.toml` / `manage.py` | the run command its scripts define, else ask |

   Add only the actions the user asked for. Confirm a suggested command before you write it.
4. **Write the file.** Read the file if it exists, and keep every other action. Replace an action with the same label. Create `.engy/` if needed. Write valid JSON with 2-space indent.
5. **Check it.** Read the file back and check: valid JSON, only the fields above, non-empty `label` and `command`, a known `icon`, and in the project file a `repo` that is in `repos`.
6. **Report.** Tell the user:
   - the file path and the button label;
   - where the button shows: the project header. A project file change shows at once. A repo file change shows after the browser window gets focus again (click outside the browser and back) or a page reload;
   - for a repo file, to commit it;
   - if the new project action has the same label and repo as a repo action, that it now replaces that repo button.

## Rules

- If the label or command is missing, ask for it. Never write an action with an empty one.
- Do not put secrets or tokens in a command. The file is plain text, and a repo file is shared.
- To remove an action, delete its entry. Delete the file only when its `actions` list is empty and the user agrees.
- Do not run the command yourself to test it unless the user asks.
- A file error shows as a warning icon in the header, with the file path and the field.

## Flow Position

Utility skill. Use it any time.
