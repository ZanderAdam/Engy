---
description: Git status, log, diff, and commit inspection on user repos, plus worktree lifecycle management across multi-repo workspaces.
order: 9
---

# Git & Worktree

Engy surfaces git operations on user-owned repositories through the daemon
bridge. The server never calls git directly — every operation dispatches over
the `/ws` control channel to the local client daemon, which runs git in the
user's filesystem. This keeps the server safe to host remotely while repos stay
local.

Two tRPC routers handle this area:

- `web/src/server/trpc/routers/diff.ts` — read-only git introspection
  (`getStatus`, `getLog`, `getCommitDiff`, `getBranchDiff`, `getDefaultBase`),
  the `fetchBase` mutation, and the `getWorktrees` query for listing git
  worktrees by repo.
- `web/src/server/trpc/routers/worktree.ts` — worktree lifecycle mutations
  (`listGrouped`, `create`, `sync`, `remove`).

The client-side implementation lives in `client/src/git/index.ts`, which
executes `git` via `execFile` and parses `--porcelain` output directly. All
dispatcher functions in `web/src/server/ws/server.ts`
(`dispatchGitStatus`, `dispatchGitLog`, `dispatchGitShow`,
`dispatchGitBranchFiles`, `dispatchGitDefaultBase`, `dispatchGitFetch`,
`dispatchGitWorktreeList`)
follow the pending-map
request/response pattern with a 15-second timeout (`GIT_TIMEOUT_MS = 15_000`).
`dispatchWorktreeAdd` and `dispatchWorktreeRemove` use a 60-second timeout
(`WORKTREE_MERGE_TIMEOUT_MS = 60_000`) to accommodate branch creation and merge
operations that take longer than a plain read.

## Effective directory selection

Every read procedure (`getStatus`, `getLog`, `getCommitDiff`, `getBranchDiff`)
accepts an optional `worktreePath` alongside `repoDir`. When `worktreePath` is
supplied it is used as the effective directory dispatched to the daemon,
allowing the same tRPC call to target either the main checkout or any linked
worktree.

## Commit diff strategy

`getShow` in the client (`client/src/git/index.ts`) uses `git diff-tree -r -M
--name-status`. It probes for a first parent (`rev-parse --verify --quiet
<hash>^1`) before constructing the ref arguments: root commits use `--root
<hash>`; ordinary commits use `<hash>^1 <hash>`. Merge commits diff against
their first parent only, matching GitHub's behaviour.

## Branch diff strategy

`getBranchFiles` diffs against the **merge base** of the supplied base ref and
`HEAD`, not the base ref itself. A plain `git diff <base>` compares the base
branch's current tip to the working tree, so every commit the base gained after
the branch forked is reported as an inverted change — a fully merged branch can
show hundreds of phantom deletions. Resolving `git merge-base <base> HEAD` first
restricts the result to what the branch itself changed, while still including
uncommitted work (which the three-dot `<base>...HEAD` form would drop).

`git merge-base` fails in two distinct cases and both fall back to the raw base
ref. A ref that does not resolve makes the subsequent `git diff` throw, which
surfaces as a bad-ref error. A ref that resolves but shares no ancestor with
`HEAD` (unrelated histories) degrades to a plain base-tip diff — there is no
fork point to diff from, so that is the only computable answer, and the result
may include base-side changes as inverted entries.

The resolved merge base is returned alongside the file list so callers can read
"before" file contents at the same commit the list was computed from — the diff
viewer and the file list would otherwise disagree once the base advanced.
`-M` is passed for parity with `getShow`, so branch diffs report renames rather
than add/delete pairs.

`git diff` only reports tracked paths, so a second pass adds untracked files via
`git ls-files --others --exclude-standard --full-name -z`, marked `added`. This
matches `Latest Changes` (which lists them through porcelain status) and keeps
brand-new files visible in a branch review. `--exclude-standard` applies the
repository's ignore rules, so build output and dependency directories stay out;
`--full-name` yields repo-root-relative paths matching the diff output. The two
lists overlap after `git rm --cached`, which un-tracks a file but leaves it on
disk: the diff calls it deleted while `ls-files --others` calls it untracked. The
diff's entry wins, since losing tracking is the change relative to the base.

## File content identity

`getStatusDetailed` and `getBranchFiles` attach a `contentId` to every listed
path that exists on disk: an opaque `size:mtimeMs` string from `lstat`. This
exists so the diff UI can expire a per-file "viewed" mark when the file changes
again — the mark is recorded against the id, not just the path.

`git hash-object` was rejected for this. It dereferences symlinks, so a link's
id would track its target's content rather than the link itself; it aborts an
entire batch on directories and submodule gitlinks; and it costs a process spawn
per listing. `lstat` describes the path itself, covers every entry type, and
needs no subprocess.

Paths with no id are those with nothing to identify: deleted files, the `dir/`
entry porcelain emits for an untracked directory, and submodule gitlinks (both
report as directories). A file touched without its bytes changing gets a new id
and loses its viewed mark — deliberately the safe direction, since re-reviewing
an unchanged file costs a click whereas a mark that fails to expire hides real
changes.

Known gap: `getBranchFiles` parses `git diff --name-status` without `-z`, so a
path containing a tab or newline (or any non-ASCII path under the default
`core.quotePath`) arrives C-quoted and will not match a file on disk. Such a
path is displayed quoted and carries no `contentId`, so its viewed mark cannot
expire. `getStatusDetailed` uses `-z` and is unaffected.

## Comparing against the working tree or HEAD

`getBranchFiles` takes a `compareTo` target. `worktree` (the default) diffs the
merge base against the working tree and adds untracked files, so uncommitted
work stays reviewable. `head` diffs the merge base against `HEAD` and skips the
untracked pass, reproducing exactly what a GitHub pull request shows — the same
set as `git diff <base>...HEAD`. The UI exposes both, defaulting to the working
tree and offering a "PR" toggle for parity checks.

## Fetching the base

Engy performs no git network operations on its own, so a remote-tracking ref only
moves when the user fetches. A stale `origin/main` silently shifts the fork point
away from what the remote would compute, so `fetchBase` runs `git fetch --prune`
for the remote implied by the base ref (`origin/main` → `origin`), on demand from
a button beside the base input. Remote names are matched against the repository's
configured remotes and validated as `[A-Za-z0-9._-]+`, so a base ref cannot smuggle
an option such as `--upload-pack=…` into the fetch. A base that names no remote
(a plain local branch) resolves to no remote and fetches nothing. The dispatcher
uses the 60-second worktree-class timeout, since fetching reaches the network.

## Default base detection

`resolveDefaultBase` determines a repo's default branch without network access,
in order: the recorded `refs/remotes/origin/HEAD` symbolic ref; then probing
`origin/main`, `origin/master`, `origin/develop`, `main`, `master`; then the
current branch. The probe step matters because git only writes `origin/HEAD` at
clone time, so repos created with `git init` or migrated between remotes never
have it. `git remote show origin` is deliberately not used — it requires network
round-trips and credentials.

## Porcelain status parsing

`parsePorcelainStatus` in `client/src/git/index.ts` tokenises the NUL-separated
output of `git status --porcelain=v1 -b -z`. The branch header covers three
cases: normal (`## <branch>...`), detached HEAD (`## HEAD (no branch)` →
`branch='HEAD'`), and brand-new repos with no commits (`## No commits yet on
<branch>` → real branch name). Rename entries (`R`/`C` XY code) consume two
NUL tokens; the second (original-path) token is discarded. `getStatusDetailed`
wraps the parser and maps each entry's `XY` code pair to a typed `GitFileStatus`
+ `staged` boolean via `mapStatusCode`.

## Worktree lifecycle

`worktree.create` (`web/src/server/trpc/routers/worktree.ts`) serialises branch
creation: repo[0] runs first with `createBranch: true` so the branch exists
before any other repo checks it out. Remaining repos then run in parallel with
`createBranch: false`. On any failure in the parallel step, all repos that
already succeeded are rolled back via `WORKTREE_REMOVE_REQUEST force: true`;
orphaned paths (rollback also failed) are named in the error message.
`worktree.sync` is the additive twin — it materialises an existing branch in
selected repos in parallel, returns per-repo results, and never rolls back.
`worktree.remove` returns a per-repo result list; a repo with uncommitted changes
fails with code `DIRTY` unless `force: true` is passed through. It resolves each
target by enumerating `git worktree list` and matching the branch — operating on
the worktree's *actual* path rather than recomputing a canonical one — so it can
remove any worktree `listGrouped` surfaces, including externally-created trees
that do not live at the path `getProjectWorktreeDir` would produce. This costs one
extra `GIT_WORKTREE_LIST_REQUEST` per repo per `remove` invocation — including the
follow-up forced re-call, which re-resolves the path. A forced remove targets the
"worktree is gone" end state, so an already-absent worktree resolves to success.

All lifecycle mutations validate that every supplied repo path is a member of
`workspace.repos`, and that the branch name matches `[A-Za-z0-9._/-]+`.

## CLI-created worktrees

A `claude --worktree` run, or a subagent spawned with `isolation: worktree`,
creates a git worktree Engy's own lifecycle above never touches — it is not
one of the paths `worktree.create`/`worktree.sync`/`worktree.remove` manage,
and the runner owns cleanup of only the worktrees it created itself.

Engy deliberately registers no `WorktreeCreate`/`WorktreeRemove` hooks. They
are not notifications — they *replace* git worktree creation so other VCS can
be driven from Claude Code, and a registered `WorktreeCreate` that returns no
`hookSpecificOutput.worktreePath` fails creation outright with no fallback to
git. Registering them match-all therefore broke `--worktree`, worktree
isolation, and background sessions in every Engy-spawned terminal. A worktree
the CLI enters is observed through `cwd` on ordinary hook events instead (see
the terminal-relay area), which is what keeps the session's branch current.

## Multi-repo grouping

`worktree.listGrouped` queries all repos in `workspace.repos` in parallel using
`Promise.allSettled`, groups non-main worktrees by branch name, and returns
sorted groups alongside a per-repo `errors` list for any repo whose enumeration
failed — partial success is the contract, not all-or-nothing.

## Review scope of a diff comment

A comment thread on a diff is stored at `diff://<repoDir>#<branch>/<filePath>`, built by `diffDocPath` in `web/src/lib/diff-doc-path.ts` — the one place that spells the format, shared by the browser (`use-diff-comments.ts`), the agent tools (`server/mcp/diff-review-tools.ts`) and the GitHub import (`server/pr/review-sync.ts`). The branch is percent-encoded so a branch containing `/` still splits back out of the path. The review summary sits at the prefix itself, with no file part.

The branch comes from the checkout under review, read through `diff.getBranch` / `GIT_BRANCH_REQUEST` — a request that resolves `HEAD` alone. `getStatus` also carries the branch, but it walks the working tree and is only enabled in one view mode; sharing its query key would have forced that walk in every mode. The agent tools read the branch the same way at write time rather than trusting a tool argument, and the GitHub import uses the pull request's head branch instead. A detached `HEAD` reports `HEAD`, so every detached review shares one scope.

Migration `0033_drop_unscoped_diff_comments.sql` deletes the branch-less threads written before this format. GitHub threads return on the next poll; local and agent threads are not recoverable, which is the accepted cost of not carrying two path formats.

## Reaching a review from a terminal

A terminal panel's top bar links to the branch review of the repo the session works in: `resolveDiffTarget` (`web/src/components/terminal/terminal-diff-target.ts`) maps the session's working directory — `agentCwd` once the agent has moved, else the spawn directory — to a repo — through `worktree.listGrouped` for a worktree, otherwise to the innermost `workspace.repos` entry containing it — and `branchDiffHref` builds `/w/<ws>/projects/<project>/diffs?diffView=branch&diffRepo=<repoDir>` plus `wt=<branch>` for a worktree. The Diffs page seeds its repo and view mode from those params, and re-reads them when an already-open tab is retargeted.

## File glob for test discovery

`globTestFiles` in `client/src/git/index.ts` uses `git ls-files --cached
--others --exclude-standard` as its primary path, returning absolute paths for
both tracked and untracked (non-ignored) files whose names match the supplied
pattern suffixes. For non-git directories it falls back to recursive `readdir`
up to depth 10, skipping `.git`, `node_modules`, `dist`, `build`, `.next`,
`__pycache__`, and dot-prefixed directories.

## Requirements

Functional requirements in EARS notation. These are the single source of truth
for the git-and-worktree feature's behaviour. Tag the verifying tests with the
FR id in their title string, e.g. `it('[FR-GIT-010] ...', ...)`, and run
`trace` (or `engy:validate`) to check coverage.

| ID | Requirement (EARS) |
|----|--------------------|
| FR-GIT-010 | WHEN `worktreePath` is supplied alongside `repoDir`, the system SHALL use `worktreePath` as the effective directory dispatched to the daemon for all git read operations. |
| FR-GIT-020 | IF no daemon is connected, THEN the system SHALL reject any git read or worktree dispatch with an error containing "No daemon connected". |
| FR-GIT-030 | WHEN `getLog` is called with a `maxCount` value between 1 and 200 inclusive, the system SHALL pass that value to the daemon and return at most that many commits. |
| FR-GIT-040 | WHEN `getShow` is called for a root commit (no first parent), the system SHALL diff using `--root <hash>`; for all other commits it SHALL diff `<hash>^1` against `<hash>`, diffing merge commits against their first parent only. |
| FR-GIT-050 | WHEN a file was renamed in a commit, the system SHALL include `oldPath` in that file's result entry from `getShow`. |
| FR-GIT-060 | IF `getBranchDiff` receives a base ref that the daemon cannot resolve, THEN the system SHALL throw a `BAD_REQUEST` TRPCError whose message quotes the unresolvable ref. |
| FR-GIT-070 | WHEN `getStatusDetailed` is called on a repo in detached HEAD state, the system SHALL return `branch: 'HEAD'`; on a repo with no commits yet it SHALL return the real branch name, not a parser artefact. |
| FR-GIT-080 | WHEN `getStatusDetailed` is called, the system SHALL classify each returned entry by the porcelain column that reported it — `staged: true` for the index column, `staged: false` for the working-tree column — including for status codes it has no named mapping for. A path occupying both columns yields two entries (FR-GIT-260). |
| FR-GIT-090 | WHEN `worktree.listGrouped` is called, the system SHALL query all `workspace.repos` in parallel, exclude main worktrees, group remaining worktrees by branch name, and return the groups sorted alphabetically by branch. |
| FR-GIT-100 | WHEN one or more repos fail during `worktree.listGrouped`, the system SHALL record those repos in the `errors` list and still return the groups from all successful repos. |
| FR-GIT-110 | WHEN `worktree.create` is called with multiple repos, the system SHALL run `WORKTREE_ADD_REQUEST` with `createBranch: true` on the first repo alone before running all remaining repos in parallel with `createBranch: false`. |
| FR-GIT-120 | IF any repo after the first fails during `worktree.create`, the system SHALL roll back all already-succeeded repos via `WORKTREE_REMOVE_REQUEST` with `force: true` and include any leaked (un-rollable) worktree paths in the error message. |
| FR-GIT-130 | WHEN `worktree.create`, `worktree.sync`, or `worktree.remove` is called, the system SHALL reject any repo path not present in `workspace.repos` with a `BAD_REQUEST` error, and SHALL reject any branch name not matching `[A-Za-z0-9._/-]+`. |
| FR-GIT-140 | WHEN `worktree.sync` is called, the system SHALL dispatch `WORKTREE_ADD_REQUEST` with `createBranch: false` for each repo in parallel, return a per-repo success/error list, and never trigger rollback on individual repo failures. |
| FR-GIT-150 | WHEN `worktree.remove` is called without `force`, the system SHALL return `success: false` with `code: 'DIRTY'` for any repo that has uncommitted changes; WHEN called with `force: true`, the system SHALL pass `force: true` to the daemon to bypass the dirty guard. |
| FR-GIT-160 | WHEN `globTestFiles` is called on a git repository, the system SHALL use `git ls-files --cached --others --exclude-standard` to enumerate matching files, returning absolute paths for both tracked and untracked non-ignored files. |
| FR-GIT-170 | WHEN `globTestFiles` is called on a non-git directory, the system SHALL fall back to recursive `readdir` up to depth 10, skipping `.git`, `node_modules`, `dist`, `build`, `.next`, `__pycache__`, and dot-prefixed directories. |
| FR-GIT-180 | WHEN `worktree.remove` is called, the system SHALL resolve each repo's target by matching the branch against `git worktree list` and dispatch `WORKTREE_REMOVE_REQUEST` with that worktree's actual path; IF no non-main worktree matches the branch, the system SHALL return `success: false` with `code: 'OTHER'` without dispatching a remove WHEN `force` is false, and `success: true` WHEN `force` is true (the worktree is already gone). |
| FR-GIT-190 | WHEN `resolveDefaultBase` is called, the system SHALL return the branch named by `refs/remotes/origin/HEAD` if that symbolic ref is set AND still resolves to a commit; OTHERWISE it SHALL return the first resolvable ref among `origin/main`, `origin/master`, `origin/develop`, `main`, `master`; OTHERWISE it SHALL return the current branch name. |
| FR-GIT-200 | WHEN `getBranchFiles` is called with a base ref, the system SHALL diff the working tree against the merge base of that ref and `HEAD` — excluding commits the base gained after the fork point while still including uncommitted changes — and SHALL return that merge base alongside the file list. |
| FR-GIT-210 | IF no merge base exists between the supplied base ref and `HEAD`, THEN `getBranchFiles` SHALL diff against the base ref directly; IF that ref does not resolve, THEN the diff SHALL fail rather than return an empty file list. |
| FR-GIT-220 | WHEN `getBranchFiles` is called, the system SHALL additionally report untracked files as `added`, excluding any path matched by the repository's ignore rules; IF a path is reported by both the diff and the untracked listing, THEN the system SHALL emit only the diff's entry. |
| FR-GIT-230 | WHEN `getStatusDetailed` or `getBranchFiles` returns a path, the system SHALL include a `contentId` identifying that path's own on-disk state — stable across calls while untouched, different once modified, and derived from a symlink itself rather than its target; IF the path is deleted, is a directory, or is a submodule gitlink, THEN `contentId` SHALL be omitted. |
| FR-GIT-240 | WHEN `getBranchFiles` is called with `compareTo: 'head'`, the system SHALL diff the merge base against `HEAD` and SHALL NOT include untracked files, yielding the same file set as `git diff <base>...HEAD`; WHEN called with `worktree` or no target, it SHALL diff against the working tree and include untracked files. |
| FR-GIT-250 | WHEN a fetch is requested for a base ref, the system SHALL fetch only the remote named by that ref's first segment and only if it is a configured remote; IF the ref names no configured remote, THEN the system SHALL fetch nothing and report no remote; IF a remote name does not match `[A-Za-z0-9._-]+`, THEN the system SHALL reject it rather than pass it to git. |
| FR-GIT-260 | WHEN a path is changed in the index AND in the working tree, `getStatusDetailed` SHALL report it as two entries — one `staged: true`, one `staged: false` — and the diff surface SHALL carry the side alongside the path in its selection so the two entries address different content. |
| FR-GIT-270 | WHEN a path is renamed in the index, `getStatusDetailed` SHALL report `oldPath` on the staged entry only; the unstaged entry compares two snapshots of the new path and SHALL omit it. |
| FR-GIT-280 | WHEN `getStatusDetailed` or `getBranchFiles` is called, the system SHALL report the commit `HEAD` resolves to; IF the repo has no commits yet, THEN it SHALL omit it. |
| FR-GIT-290 | WHEN a path has content staged, `getStatusDetailed` SHALL report an `indexId` identifying what the index holds — different after each `git add` of different content; IF nothing is staged for the path, or it is staged for deletion, THEN `indexId` SHALL be omitted. |
| FR-GIT-300 | WHEN a staged row is opened, the diff surface SHALL compare the head commit against the index (`git diff --cached`); WHEN an unstaged row is opened, it SHALL compare the index against the working tree (`git diff`); IF the row's side holds no earlier content — a newly added file, an untracked path, or a repo with no commits — THEN the comparison SHALL still yield a whole-file addition rather than an empty result. |
| FR-GIT-310 | WHEN the diff surface reads content at a ref whose meaning can change — the index, the working tree, or a branch tip — it SHALL key that read on an identity of the content (`indexId`, `contentId`, or the head commit) so an edit, a `git add`, or a commit is not served the snapshot fetched before it; WHEN the ref is a commit hash, no identity is required. |
| FR-GIT-320 | WHEN the diff surface's refresh is invoked, the system SHALL reload both the changed-file list and the content of every open pane, in every view mode. |
| FR-GIT-330 | WHEN a path is unmerged — any of the porcelain codes `DD`, `AU`, `UD`, `UA`, `DU`, `AA`, `UU` — `getStatusDetailed` SHALL report it as a single `staged: false` entry, because a conflicted path has no stage-0 index entry for a staged view to read. |
| FR-GIT-340 | WHEN a row is marked viewed, the system SHALL record the mark against that row rather than its path, identified by the index for a staged row and by the working tree for an unstaged one, so re-staging expires a staged row's mark and editing the working tree does not. |
| FR-GIT-350 | WHEN a diff pane renders, it SHALL show only the patch computed for the current selection; IF the selection is incomplete — no side, no commit, or no known fork point — THEN the pane SHALL render nothing rather than content carried over from an earlier selection. |
| FR-GIT-360 | WHEN a comment is added to a diff line, the system SHALL record the text of that line alongside the comment, and SHALL quote it in the feedback sent to an agent; IF no line text was recorded, THEN the feedback SHALL name the line number alone. |
| FR-GIT-390 | WHEN a diff pane needs a file's changes, the system SHALL obtain unified diff text from git through the daemon, named by an explicit patch spec — `staged`, `unstaged`, `commit`, or `range` — rather than by comparing two separately-read file contents in the browser; the request SHALL carry `coderWorkspace` and the rename's `oldPath`, and git SHALL be invoked so that a merge commit, a non-ASCII path, and a user-configured external diff driver each still yield a parseable patch. |
| FR-GIT-400 | WHEN a patch leaves unchanged lines out of its hunks, the diff pane SHALL expand any gap shorter than 10 lines automatically and SHALL offer a control naming the hidden line count for longer gaps; expansion and syntax highlighting SHALL read the original side's text, and IF no grammar is registered for the file's type, THEN the pane SHALL render it unhighlighted rather than fail. |
| FR-GIT-410 | IF a file's patch exceeds the daemon's size cap, THEN the daemon SHALL report it as truncated instead of sending the body; IF a patch renders more changed lines than the pane's cap, THEN the pane SHALL name the count and require confirmation before rendering it. |
| FR-GIT-420 | WHEN a comment thread is rendered, the system SHALL anchor it to the change matching its stored line number and side, deriving the side of a new comment from the change it is placed on so a deleted line records `original`; IF a thread's line is not among the rendered changes, THEN the system SHALL list the thread with its line number and recorded text rather than omit it. |
| FR-GIT-430 | The diff surface SHALL be read-only: it SHALL NOT offer an edit mode, save state, or any affordance that writes to the file being reviewed. |
| FR-GIT-440 | WHEN diff comments are sent to an agent as feedback, the system SHALL name each thread's id alongside its line and quoted code, and SHALL state how to reply to a thread. |
| FR-GIT-450 | WHEN "Review diff" is invoked, the system SHALL send the terminal a scope that covers the whole diff on screen — in `latest` mode both staged and unstaged changes against the head commit, whichever tab is open — and SHALL tell the agent to run git in the worktree on screen while filing findings with that worktree as the `repoDir` of every `diff_review_*` call, so they land on its branch; IF the diff is in a Coder workspace, THEN the action SHALL be disabled. |
| FR-GIT-455 | WHEN the user starts "Review with agent" on the Diffs tab, the system SHALL open a new claude terminal session in the worktree on screen (or the repo when there is none) with the same scope and `repoDir` rule as "Review diff" (FR-GIT-450) and the review guide of the Diffs tab project when it has one, without needing an active terminal; the session SHALL belong to that project's terminal group and carry its `projectSlug` and `projectId`, and the tab SHALL focus it and offer a Show action in the success toast. It SHALL count against `maxConcurrency` like a PR agent review and SHALL refuse with a message WHEN a daemon is not connected or the limit is reached; IF the diff is in a Coder workspace, THEN the action SHALL be disabled. Before any review summary exists, the Diffs tab SHALL show the guide source with a Customize or Edit action. |
| FR-GIT-460 | WHILE files are stacked, the system SHALL render the diff of at most a fixed number of files at once, SHALL give a slot only to files that render a text diff and are not marked viewed, and SHALL free a file's slot when it leaves the list or is marked viewed; the stack SHALL be the default only when every file fits in a slot. |
| FR-GIT-470 | WHEN an open agent finding sits on a line hidden in a collapsed gap, the diff pane SHALL expand a few lines around that line, clamped to the gap, and SHALL NOT expand the gap for human, GitHub or resolved threads. |
| FR-GIT-480 | WHEN a comment thread on a diff is written or read, the system SHALL key it on the repo AND the branch under review (`diff://<repoDir>#<branch>/<filePath>`, the branch percent-encoded, the review summary at the prefix itself), so a review left on one branch SHALL NOT appear on another branch of the same checkout; the branch SHALL be taken from the checkout under review — the pull request's head branch for an imported GitHub comment — and threads stored without a branch SHALL be deleted rather than shown. |
| FR-GIT-490 | WHEN a terminal session works inside a known repo, the system SHALL offer a link from its panel to that repo's branch review, naming the repo and the branch the way the diffs surface's own selectors name them; the directory resolved SHALL be the one the agent reports itself in, so a session that entered a worktree links to that worktree's review; WHEN git reports a repo the workspace knows, the link SHALL carry that repo and git's branch; OTHERWISE the link SHALL carry the innermost workspace repo containing the directory, or the workspace's only repo, and SHALL carry no branch, because the branch git reported belongs to a different repo; IF no repo can be named, THEN no link SHALL be offered. |
| FR-GIT-510 | WHEN only the checked-out branch is needed, the system SHALL obtain it through a daemon request that resolves `HEAD` alone rather than one that also enumerates working-tree status; a detached checkout SHALL report `HEAD`, and a repo with no commits SHALL report the branch its `HEAD` symbolically points at; WHERE the caller asks for the comment-scope branch and the directory is a review-created worktree, the system SHALL return the PR head branch and the main checkout path instead, so the Diffs page reads the threads filed for the PR. |
| FR-GIT-540 | WHEN the diffs surface reloads what it is showing, every open file's patch is refetched at once; the system SHALL split those calls across requests small enough that no request line reaches the server's header limit, because a rejected batch carries no body and every call in it would report a parse failure in place of its diff. |
| FR-GIT-550 | WHEN diff comments are sent to an agent, the system SHALL send only the unsent comments (FR-EDITOR-200) of the unresolved threads on screen under the branch's `diff://<repo>#<branch>/` scope, grouped by file. |
| FR-GIT-560 | IF a patch request carries a ref (`head`, `hash`, `from`, `to`) that fails `validateRef`, or a `filePath` or `oldPath` that resolves outside the repo root, THEN the daemon SHALL reject it before running git. `diff.getPatch` and `diff.getBranch` SHALL refuse a local `repoDir` or `worktreePath` outside the allowed roots. |
| FR-GIT-570 | WHEN the daemon runs git on the local machine, it SHALL override `core.fsmonitor` to off and refuse the `ext::` transport, so that a program named in a repo's own `.git/config` does not run on status or fetch. |
| FR-GIT-770 | WHEN the daemon handles `WORKTREE_ADD_REQUEST` for a non-Coder repo, the system SHALL refuse a `worktreePath` outside the allowed roots, and SHALL pass the path to git after `--` so a leading `-` is never read as an option. |
| FR-GIT-780 | WHEN the daemon handles `GIT_FETCH_REQUEST` with a `refspec`, the system SHALL refuse it unless the source is `refs/pull/<digits>/head` or `refs/heads/<name>` and the destination is under `refs/engy/`, so a fetch never writes `refs/heads/*`. |
| FR-GIT-790 | WHEN the daemon handles `GIT_WORKTREE_LIST_REQUEST` with a `resolvePath` for a non-Coder repo, the system SHALL refuse a `resolvePath` outside the allowed roots. |
| FR-GIT-800 | WHEN a diff request falls back to a whole-file patch for an untracked file, the system SHALL refuse the request when the file path resolves through a symbolic link to a location outside the repository root. |
| FR-GIT-810 | The daemon SHALL run every git command it starts itself with `core.fsmonitor=false`, `protocol.ext.allow=never` and `core.hooksPath=/dev/null`, so hooks and config a sandboxed agent wrote into the repo's `.git` do not run on the host during `worktree add`, `merge`, `fetch`, `reset` or `status`. |
| FR-GIT-530 | WHEN a terminal session is listed or its panel is shown, the branch displayed SHALL be the one git reports for the directory the session is in now, not the branch recorded when the session was created, so a restored session and a session that moved into a worktree both read correctly; WHILE git has not answered, the recorded branch SHALL stand. |
| FR-GIT-520 | WHEN the system resolves the branch of a directory, it SHALL also report the directory of the repo that owns it, resolved through the repo's common git directory so a worktree names the repo it was created from rather than itself; IF the directory belongs to no repo, THEN no repo directory SHALL be reported. |
| FR-GIT-500 | WHEN the diffs surface is opened with its own repo, branch or view-mode parameter (`diffRepo` / `diffBranch` / `diffView`, named apart from other sections' parameters because the project nav copies every parameter onto its section links), it SHALL start on that repo, worktree and mode instead of its defaults, resolving the repo by name — or by path, which a link SHALL use instead whenever two of the workspace's repos share a directory name — and the branch to the worktree its own selector offers for that branch; WHILE that branch has no known worktree the reader's own selection SHALL stand; WHEN the reader changes the repo or worktree the parameters SHALL stop overriding them; and the surface SHALL follow the parameters when they change while it stays open. |

## Sources

No prior knowledge found.
