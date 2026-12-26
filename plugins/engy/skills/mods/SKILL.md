---
name: mods
description: "This skill should be used when the user wants a custom page or tool inside Engy, such as 'make a mod', 'add a tab that shows my balance runs', 'make a dashboard for this project', 'make a review page', 'put this small web app in Engy', or 'fix/remove a mod'. It writes a mod folder with mod.json in a repo, in the Engy project dir or in the global mods folder, static or with a server, and checks it with listMods. Also use it before you start any http.server to show files to the user. Not for header buttons that run one command (use engy:actions)."
---

# Engy Mods

A mod is a folder with `mod.json` and a page. Engy shows it as a tab of the project, on desktop and on phone. A static mod needs two files, no build step and no Engy restart.

## Where the folder goes

| Folder | Shown in | Use it when |
|---|---|---|
| `<repo>/.engy/mods/<name>/` | Projects of the workspace that links the repo | The mod belongs to the code. The user commits it. |
| `<project dir>/mods/<name>/` | That project | The repo must stay clean, or the mod is for this project only. |
| `<workspace dir>/mods/<name>/` | All projects of the workspace | Several projects need it. |
| `~/.engy/mods/<name>/` | All projects of all workspaces | The mod is a general tool that belongs to no repo. No `scope` needed. |

Engy does not follow a symlink to a mod folder. Copy the folder.

Engy reads repo mods only from the main checkout listed in `repos`, not from a worktree. Get the project dir from `getProjectDetails` (`paths.projectDir`) and the repos from `getWorkspaceDetails`.

With the same folder name, project dir replaces workspace, and workspace replaces repo. A mod of the open project replaces a global mod.

The **container** of a mod is the repo, workspace dir or project dir that holds it. For a mod in `~/.engy/mods/` it is the mod folder itself.

## mod.json

```json
{ "name": "Balance runs", "icon": "test" }
```

| Field | Meaning |
|---|---|
| `name` | Required. Tab label. |
| `icon` | `play`, `build`, `test`, `debug`, `terminal` or `deploy`. |
| `scope` | `project` (default) or `global`. A global mod shows in every project. |
| `page` | Page to open. Relative file for a static mod (default `index.html`), URL path for a server mod (default `/`). |
| `root` | Folder to serve, relative to the mod folder. Default: the mod folder. |
| `server.command` | Argument array that starts a server. No shell. `${PORT}` is replaced. |
| `server.cwd` | Run folder. Default: the mod folder. |
| `server.keepBasePath` | `true` keeps the `/m/<mod id>` prefix in requests. Default `false`. |
| `server.write` | Folders the server may write, relative to the mod folder. Default none. |
| `server.read` | Extra folders the server may read outside the container. Absolute or `~/...`. Default none. |
| `internet` | Static mods only. `true` lets the page reach `https:` and `wss:`. Default `false`. A server mod with it is refused. |
| `directSubmit` | `true` allows `engy.terminal.send(..., { submit: true })`. Default `false`. |

`root` and `server.cwd` must stay inside the container. Any other field makes the mod invalid.

## Sandbox

Every server mod runs in a sandbox, and there is no off switch. Ask for the least that works.

- The server can read the container and `server.read`. It cannot see the home folder, keys, the Engy data folder or other repos.
- It can write only its `server.write` folders. Engy creates a missing one. Use a subfolder such as `["data"]`. A folder that is or holds `.git`, a `mod.json`, a `mods` folder, the whole mod folder or other mods is refused. The command itself must not be in a write folder. A tool that writes a cache needs a write folder for it.
- It has no network except its own `127.0.0.1`: no internet and no other service on this machine.
- `server.read` refuses `/`, the home folder and folders with credentials such as `~/.ssh` and `~/.config`.
- A mod page can load and call only its own mod path, plus `/engy.js`, `data:` and `blob:`. No CDN, no popups. A static mod with `internet: true` also gets `https:` and `wss:`.
- A program outside `/usr` gets only its own file, or its whole toolchain or venv folder (`node`, Python, Rust). A script that needs files next to it must be inside the container or in `server.read`.
- It needs `bwrap` on the machine. Without it the server fails.

A change of `server`, `internet` or `directSubmit` needs one new click on **Start**. Tell the user what the mod asks for and why.

## Packages

Always install the packages of a mod with [scripts/install-packages.sh](scripts/install-packages.sh). **Never run a plain `npm`, `pnpm` or `yarn` install in a mod.**

```bash
scripts/install-packages.sh <mod folder>            # frozen lock file
scripts/install-packages.sh <mod folder> --update   # may change the lock file; needed the first time
```

It runs in a sandbox that sees only the mod folder and has no home, with install scripts off. To add a package, add it to `package.json` and run with `--update`. Commit the lock file.

## Pick the kind

Take the first that works:

1. **Static page** with plain JavaScript or TypeScript. Start from [references/template](references/template).
2. **Small `node server.ts`** when the mod must read outside its repo (`server.read`) or run programs.
3. **Vite app** as a server mod, only for a large UI that needs npm packages.

Never make a Next app.

### TypeScript and React in a static mod

The page loads `<script type="module" src="./main.tsx"></script>` and Engy bundles it on request. `.ts` works the same way. Relative imports (also CSS), `react` and `react-dom/client` work. Other npm packages need a server mod.

```tsx
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';

function App() {
  const [runs, setRuns] = useState<{ seed: number; wins: number }[]>([]);
  useEffect(() => {
    engy.files.read('data/runs.json', { as: 'json' }).then(setRuns);
  }, []);
  return (
    <ul>
      {runs.map((run) => (
        <li key={run.seed}>
          {run.seed}: {run.wins}
        </li>
      ))}
    </ul>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
```

Keep `<script src="/engy.js"></script>` before the module script.

### Server mod

```json
{ "name": "Sounds", "server": { "command": ["node", "server.ts"] } }
```

- `node server.ts` runs on the installed Node, which strips the types. Do not use `enum`, and give relative imports the `.ts` extension.
- Listen on `127.0.0.1` and on the `PORT` variable, or pass `${PORT}` in the command.
- Use relative URLs in the page. With `keepBasePath`, take the prefix from `ENGY_MOD_BASE_PATH`.
- The environment holds only `PATH`, `HOME` (empty), `LANG`, `TERM`, `PORT` and `ENGY_MOD_BASE_PATH`.
- Programs under `/usr`, and the command and `node` themselves, are available.

## The engy.* API

The page loads `<script src="/engy.js"></script>`. All calls return a promise, and a failed call rejects with a message that says how to fix it. Show that message on the page.

```js
const { mod, workspace, project, theme } = await engy.context();

const target = await engy.terminal.target(); // null when no agent terminal is open
await engy.terminal.send('Look at run 42', { submit: false });

const entries = await engy.files.list('data');
const text = await engy.files.read('notes.md', { as: 'text' }); // or 'json', 'blob'
await engy.files.write('data/picks.json', JSON.stringify(picks));

const taskId = await engy.tasks.create({ title: 'Fix run 42', description: '...' });
```

File paths are relative to the container, not to the mod folder. `send` only pastes the text. `submit: true` needs `"directSubmit": true` in mod.json; use it only when a click on the page clearly means "run this".

## Check it

1. Call the MCP tool `listMods`. The mod must be in the list, and the errors must not name its `mod.json`.
2. Give the user the page URL from `listMods`.
3. For a server mod, call `startMod`. It refuses a mod that the user has not started once, and a mod whose `server`, `internet` or `directSubmit` changed. Ask the user to open the page URL and press **Start**, which shows the command. Do not work around it by starting the server yourself. `stopMod` ends the server.

`listMods` also gives the local server URL, to call a running server yourself.

## Review pages

To let the user look at images or video and comment on them, use the built-in gallery. Do not make a mod for it. **Never start an `http.server`** or another one-off web server for a review page.

1. Put the files in one folder inside a repo of the workspace or in the Engy project dir. Subfolders become groups.
2. Give the user the folder path and this link, on the address where they open Engy: `/w/<workspace slug>/projects/<project slug>/media?dir=<URL-encoded absolute folder>`. Add `&file=<URL-encoded path in the folder>` to open one file.

The user can also pick "View as gallery" in the menu of the folder in Docs or Code. It opens as a document tab there. They zoom, pin comments, draw, select files and press Send. You get the paths, the comments and a picture with the marks in your terminal. Reply to a comment with `replyToComment`.

For audio, or for a page with more than images and video, make a static mod and load the files with `engy.files.read(path, { as: 'blob' })`.
