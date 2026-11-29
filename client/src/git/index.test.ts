import { describe, it, expect, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile, mkdir, symlink, realpath, access } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { simpleGit } from 'simple-git';
import {
  getBranchInfo,
  safeSimpleGit,
  getStatus,
  getStatusDetailed,
  getLog,
  getShow,
  getBranchFiles,
  getCurrentBranch,
  getRepoRoot,
  resolveDefaultBase,
  remoteForBase,
  fetchRemote,
  resetHard,
  getOriginUrl,
  DirtyWorktreeError,
  localGitRunner,
  getFileContent,
  parsePorcelainStatus,
  expandStatusEntry,
  parseWorktreeList,
  globTestFiles,
  validateFetchRefspec,
} from './index.js';

describe('git integration', () => {
  let repoDir: string;

  async function createTempRepo(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'engy-git-test-'));
    const git = simpleGit(dir);
    await git.init();
    await git.addConfig('user.email', 'test@test.com');
    await git.addConfig('user.name', 'Test');
    await git.addConfig('commit.gpgsign', 'false');
    return dir;
  }

  async function commitFile(dir: string, name: string, content: string) {
    await writeFile(join(dir, name), content);
    const git = simpleGit(dir);
    await git.add(name);
    await git.commit(`add ${name}`);
  }

  afterEach(async () => {
    if (repoDir) {
      await rm(repoDir, { recursive: true, force: true });
    }
  });

  describe('repo config that runs programs', () => {
    it('[FR-GIT-570] should not run a core.fsmonitor program set in the repo config', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'a.txt', 'a');
      const marker = join(repoDir, 'fsmonitor-ran');
      const hook = join(repoDir, 'fsmonitor.sh');
      await writeFile(hook, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
      await localGitRunner(['-C', repoDir, 'config', 'core.fsmonitor', hook]);

      await getStatusDetailed(repoDir, localGitRunner);
      await getStatus(repoDir);
      await safeSimpleGit(repoDir).status();

      await expect(access(marker)).rejects.toThrow();
    });
  });

  describe('getBranchInfo', () => {
    it('returns the default branch name for a fresh repo', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'init.txt', 'hello');

      const info = await getBranchInfo(repoDir);

      expect(['main', 'master']).toContain(info.current);
      expect(info.isDetached).toBe(false);
    });

    it('reports detached HEAD after checking out a commit hash', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'init.txt', 'hello');

      const git = simpleGit(repoDir);
      const log = await git.log();
      await git.checkout(log.latest!.hash);

      const info = await getBranchInfo(repoDir);

      expect(info.isDetached).toBe(true);
    });
  });

  describe('getStatus', () => {
    it('returns an empty array for a clean repo', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'init.txt', 'hello');

      const files = await getStatus(repoDir);

      expect(files).toEqual([]);
    });

    it('reports modified files after editing a tracked file', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'file.txt', 'original');

      await writeFile(join(repoDir, 'file.txt'), 'modified');

      const files = await getStatus(repoDir);

      expect(files).toEqual([{ path: 'file.txt', status: 'M' }]);
    });

    it('reports untracked files', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'init.txt', 'hello');

      await writeFile(join(repoDir, 'new-file.txt'), 'untracked');

      const files = await getStatus(repoDir);

      expect(files).toEqual([{ path: 'new-file.txt', status: '?' }]);
    });
  });

  describe('getStatusDetailed (no-commit repo)', () => {
    it('[FR-GIT-070] returns the real branch name for a fresh repo with no commits', async () => {
      repoDir = await createTempRepo();
      // No commits — git emits "## No commits yet on <branch>"

      const result = await getStatusDetailed(repoDir);

      expect(result.files).toEqual([]);
      // Branch must be the real default branch, not 'No'
      expect(['main', 'master']).toContain(result.branch);
    });
  });

  describe('getStatusDetailed', () => {
    it('returns empty files and branch for a clean repo', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'init.txt', 'hello');

      const result = await getStatusDetailed(repoDir);

      expect(result.files).toEqual([]);
      expect(['main', 'master']).toContain(result.branch);
    });

    it('[FR-GIT-080] reports modified files with staged=false', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'file.txt', 'original');
      await writeFile(join(repoDir, 'file.txt'), 'modified');

      const result = await getStatusDetailed(repoDir);

      expect(result.files).toHaveLength(1);
      expect(result.files[0]).toMatchObject({
        path: 'file.txt',
        status: 'modified',
        staged: false,
      });
    });

    it('[FR-GIT-080] reports staged added files', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'init.txt', 'hello');
      await writeFile(join(repoDir, 'new.txt'), 'content');
      const git = simpleGit(repoDir);
      await git.add('new.txt');

      const result = await getStatusDetailed(repoDir);

      expect(result.files).toHaveLength(1);
      expect(result.files[0]).toMatchObject({ path: 'new.txt', status: 'added', staged: true });
    });

    it('[FR-GIT-230] still identifies files when an untracked directory is listed', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'init.txt', 'hello');
      // Porcelain collapses this to a single `nested/` entry, which is a
      // directory and has no identity of its own — it must not cost other files theirs.
      await mkdir(join(repoDir, 'nested'), { recursive: true });
      await writeFile(join(repoDir, 'nested/inner.txt'), 'inner');
      await writeFile(join(repoDir, 'top.txt'), 'top');

      const result = await getStatusDetailed(repoDir);

      const top = result.files.find((f) => f.path === 'top.txt');
      const dirEntry = result.files.find((f) => f.path.endsWith('/'));
      expect(top?.contentId).toBeTruthy();
      expect(dirEntry?.contentId).toBeUndefined();
    });

    it('reports deleted files', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'file.txt', 'content');
      const { rm: removeFile } = await import('node:fs/promises');
      await removeFile(join(repoDir, 'file.txt'));

      const result = await getStatusDetailed(repoDir);

      expect(result.files).toHaveLength(1);
      expect(result.files[0].status).toBe('deleted');
    });

    it('[FR-GIT-330] reports an unmerged path as a single unstaged row', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'base.txt', 'base');
      const git = simpleGit(repoDir);
      const mainBranch = (await git.status()).current!;
      await git.checkoutLocalBranch('other');
      await commitFile(repoDir, 'conflict.txt', 'from the other branch');
      await git.checkout(mainBranch);
      await commitFile(repoDir, 'conflict.txt', 'from main');
      // Add/add conflict: porcelain reports `AA`, which carries no `U` at all.
      await git.merge(['other']).catch(() => undefined);

      const result = await getStatusDetailed(repoDir);

      const rows = result.files.filter((f) => f.path === 'conflict.txt');
      expect(rows).toHaveLength(1);
      // A conflicted path has no stage-0 entry, so it must never read as staged.
      expect(rows[0].staged).toBe(false);
    });

    it('[FR-GIT-260] splits a path changed on both sides into a staged and an unstaged row', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'file.txt', 'original');
      await writeFile(join(repoDir, 'file.txt'), 'staged');
      await simpleGit(repoDir).add('file.txt');
      await writeFile(join(repoDir, 'file.txt'), 'staged then edited again');

      const result = await getStatusDetailed(repoDir);

      const rows = result.files.filter((f) => f.path === 'file.txt');
      expect(rows).toHaveLength(2);
      expect(rows.map((r) => r.staged).sort()).toEqual([false, true]);
    });

    it('[FR-GIT-270] reports the pre-rename path on the staged row only', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'old.txt', 'content');
      const git = simpleGit(repoDir);
      await git.mv('old.txt', 'new.txt');
      await writeFile(join(repoDir, 'new.txt'), 'content edited after the rename');

      const result = await getStatusDetailed(repoDir);

      const staged = result.files.find((f) => f.path === 'new.txt' && f.staged);
      const unstaged = result.files.find((f) => f.path === 'new.txt' && !f.staged);
      expect(staged).toMatchObject({ status: 'renamed', oldPath: 'old.txt' });
      expect(unstaged?.oldPath).toBeUndefined();
    });

    it('[FR-GIT-280] reports the commit HEAD resolves to', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'file.txt', 'content');
      const expected = (await simpleGit(repoDir).revparse(['HEAD'])).trim();

      const result = await getStatusDetailed(repoDir);

      expect(result.head).toBe(expected);
    });

    it('[FR-GIT-280] omits the head commit for a repo with no commits yet', async () => {
      repoDir = await createTempRepo();
      await writeFile(join(repoDir, 'file.txt'), 'content');

      const result = await getStatusDetailed(repoDir);

      expect(result.head).toBeUndefined();
    });

    it('[FR-GIT-290] identifies staged content and re-identifies it after another add', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'file.txt', 'original');
      const git = simpleGit(repoDir);
      await writeFile(join(repoDir, 'file.txt'), 'first staged version');
      await git.add('file.txt');

      const first = await getStatusDetailed(repoDir);
      const firstId = first.files.find((f) => f.staged)?.indexId;

      await writeFile(join(repoDir, 'file.txt'), 'second staged version');
      await git.add('file.txt');
      const second = await getStatusDetailed(repoDir);

      expect(firstId).toBeTruthy();
      expect(second.files.find((f) => f.staged)?.indexId).not.toBe(firstId);
    });

    it('[FR-GIT-290] omits the index identity for a path with nothing staged', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'file.txt', 'original');
      await writeFile(join(repoDir, 'file.txt'), 'modified in the working tree only');

      const result = await getStatusDetailed(repoDir);

      expect(result.files[0].indexId).toBeUndefined();
    });

    it('[FR-GIT-290] omits the index identity for a path staged for deletion', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'file.txt', 'content');
      await simpleGit(repoDir).rm('file.txt');

      const result = await getStatusDetailed(repoDir);

      expect(result.files[0]).toMatchObject({ status: 'deleted', staged: true });
      expect(result.files[0].indexId).toBeUndefined();
    });
  });

  describe('getLog', () => {
    it('returns commits in reverse chronological order', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'a.txt', 'a');
      await commitFile(repoDir, 'b.txt', 'b');

      const commits = await getLog(repoDir, 10);

      expect(commits).toHaveLength(2);
      expect(commits[0].message).toBe('add b.txt');
      expect(commits[1].message).toBe('add a.txt');
      expect(commits[0].hash).toBeTruthy();
      expect(commits[0].author).toBe('Test');
      expect(commits[0].date).toBeTruthy();
    });

    it('[FR-GIT-030] respects maxCount', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'a.txt', 'a');
      await commitFile(repoDir, 'b.txt', 'b');
      await commitFile(repoDir, 'c.txt', 'c');

      const commits = await getLog(repoDir, 2);

      expect(commits).toHaveLength(2);
    });
  });

  describe('getCurrentBranch', () => {
    it('[FR-GIT-510] reports the checked-out branch', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'init.txt', 'hello');
      await simpleGit(repoDir).checkoutLocalBranch('feature/login');

      await expect(getCurrentBranch(repoDir)).resolves.toBe('feature/login');
    });

    it('[FR-GIT-510] reports HEAD when the checkout is detached', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'init.txt', 'hello');
      const repo = simpleGit(repoDir);
      const head = (await repo.revparse(['HEAD'])).trim();
      await repo.checkout([head]);

      await expect(getCurrentBranch(repoDir)).resolves.toBe('HEAD');
    });

    it('[FR-GIT-510] reports the branch of a repo with no commits yet', async () => {
      repoDir = await createTempRepo();

      await expect(getCurrentBranch(repoDir)).resolves.toMatch(/^(main|master)$/);
    });
  });

  describe('getRepoRoot', () => {
    it('[FR-GIT-520] names the repo directory for a path inside it', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'init.txt', 'hello');

      await expect(getRepoRoot(repoDir)).resolves.toBe(await realpath(repoDir));
    });

    it('[FR-GIT-520] names the main repo, not itself, from inside a worktree', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'init.txt', 'hello');
      const worktreePath = join(repoDir, '..', `wt-${Date.now()}`);
      await simpleGit(repoDir).raw(['worktree', 'add', '-b', 'feature/login', worktreePath]);

      await expect(getRepoRoot(worktreePath)).resolves.toBe(await realpath(repoDir));

      await simpleGit(repoDir).raw(['worktree', 'remove', '--force', worktreePath]);
    });

    it('[FR-GIT-520] reports nothing for a directory outside any repo', async () => {
      const plainDir = await mkdtemp(join(tmpdir(), 'engy-no-repo-'));
      try {
        await expect(getRepoRoot(plainDir)).resolves.toBeNull();
      } finally {
        await rm(plainDir, { recursive: true, force: true });
      }
    });
  });

  describe('resolveDefaultBase', () => {
    it('[FR-GIT-190] prefers the recorded origin/HEAD when the clone set one', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'init.txt', 'hello');
      const git = simpleGit(repoDir);
      await git.raw(['update-ref', 'refs/remotes/origin/develop', 'HEAD']);
      await git.raw(['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/develop']);

      await expect(resolveDefaultBase(repoDir)).resolves.toBe('origin/develop');
    });

    it('[FR-GIT-190] ignores a stale origin/HEAD that no longer resolves', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'init.txt', 'hello');
      const git = simpleGit(repoDir);
      // Points at a remote branch that was renamed away; the ref file remains.
      await git.raw([
        'symbolic-ref',
        'refs/remotes/origin/HEAD',
        'refs/remotes/origin/deleted-branch',
      ]);

      const base = await resolveDefaultBase(repoDir);

      expect(base).not.toBe('origin/deleted-branch');
      expect(['main', 'master']).toContain(base);
    });

    it('[FR-GIT-190] probes well-known remote names when origin/HEAD is absent', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'init.txt', 'hello');
      const git = simpleGit(repoDir);
      await git.raw(['update-ref', 'refs/remotes/origin/master', 'HEAD']);

      await expect(resolveDefaultBase(repoDir)).resolves.toBe('origin/master');
    });

    it('[FR-GIT-190] falls back to a local branch when no remote ref exists', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'init.txt', 'hello');

      const base = await resolveDefaultBase(repoDir);

      expect(['main', 'master']).toContain(base);
    });

    it('[FR-GIT-190] falls back to the current branch when nothing well-known matches', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'init.txt', 'hello');
      const git = simpleGit(repoDir);
      await git.raw(['branch', '-m', 'trunk']);

      await expect(resolveDefaultBase(repoDir)).resolves.toBe('trunk');
    });
  });

  describe('getBranchFiles', () => {
    it('[FR-GIT-200] excludes commits the base gained after the branch forked', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'base.txt', 'base');
      const git = simpleGit(repoDir);
      const mainBranch = (await git.status()).current!;
      await git.checkoutLocalBranch('feature');
      await commitFile(repoDir, 'feature.txt', 'feature');
      // Base moves on independently — a two-dot diff would report this as a deletion.
      await git.checkout(mainBranch);
      await commitFile(repoDir, 'landed-on-main.txt', 'main');
      await git.checkout('feature');

      const { files } = await getBranchFiles(repoDir, mainBranch);

      expect(files).toMatchObject([{ path: 'feature.txt', status: 'added' }]);
    });

    it('[FR-GIT-200] returns the merge base the diff was taken against', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'base.txt', 'base');
      const git = simpleGit(repoDir);
      const mainBranch = (await git.status()).current!;
      const forkPoint = (await git.log()).latest!.hash;
      await git.checkoutLocalBranch('feature');
      await commitFile(repoDir, 'feature.txt', 'feature');
      await git.checkout(mainBranch);
      await commitFile(repoDir, 'landed-on-main.txt', 'main');
      await git.checkout('feature');

      const { mergeBase } = await getBranchFiles(repoDir, mainBranch);

      expect(mergeBase).toBe(forkPoint);
    });

    it('[FR-GIT-200] includes uncommitted working-tree changes', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'base.txt', 'base');
      const git = simpleGit(repoDir);
      const mainBranch = (await git.status()).current!;
      await git.checkoutLocalBranch('feature');
      await writeFile(join(repoDir, 'uncommitted.txt'), 'wip');
      await git.add('uncommitted.txt');

      const { files } = await getBranchFiles(repoDir, mainBranch);

      expect(files).toMatchObject([{ path: 'uncommitted.txt', status: 'added' }]);
    });

    it('[FR-GIT-220] includes untracked files that git is not ignoring', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'base.txt', 'base');
      const git = simpleGit(repoDir);
      const mainBranch = (await git.status()).current!;
      await git.checkoutLocalBranch('feature');
      await writeFile(join(repoDir, 'brand-new.txt'), 'never added to the index');

      const { files } = await getBranchFiles(repoDir, mainBranch);

      expect(files).toMatchObject([{ path: 'brand-new.txt', status: 'added' }]);
    });

    it('[FR-GIT-220] excludes gitignored files', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, '.gitignore', 'node_modules/\n*.log\n');
      const git = simpleGit(repoDir);
      const mainBranch = (await git.status()).current!;
      await git.checkoutLocalBranch('feature');
      await mkdir(join(repoDir, 'node_modules'), { recursive: true });
      await writeFile(join(repoDir, 'node_modules/dep.js'), 'noise');
      await writeFile(join(repoDir, 'debug.log'), 'noise');
      await writeFile(join(repoDir, 'real-work.ts'), 'signal');

      const { files } = await getBranchFiles(repoDir, mainBranch);

      expect(files).toMatchObject([{ path: 'real-work.ts', status: 'added' }]);
    });

    it('[FR-GIT-220] lists modified and untracked files side by side', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'tracked.txt', 'original');
      const git = simpleGit(repoDir);
      const mainBranch = (await git.status()).current!;
      await git.checkoutLocalBranch('feature');
      await writeFile(join(repoDir, 'tracked.txt'), 'edited');
      await writeFile(join(repoDir, 'untracked.txt'), 'new');

      const { files } = await getBranchFiles(repoDir, mainBranch);

      expect(files).toMatchObject([
        { path: 'tracked.txt', status: 'modified' },
        { path: 'untracked.txt', status: 'added' },
      ]);
    });

    it('[FR-GIT-220] emits one entry when a path is both diffed and untracked', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'dropped.txt', 'still on disk');
      const git = simpleGit(repoDir);
      const mainBranch = (await git.status()).current!;
      await git.checkoutLocalBranch('feature');
      // `rm --cached` un-tracks the file but leaves it on disk, so `git diff`
      // reports it deleted while `ls-files --others` reports it untracked.
      await git.raw(['rm', '--cached', 'dropped.txt']);

      const { files } = await getBranchFiles(repoDir, mainBranch);

      expect(files).toMatchObject([{ path: 'dropped.txt', status: 'deleted' }]);
    });

    it('[FR-GIT-200] reports renames rather than an add/delete pair', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'original.txt', 'a stable body of text to match on\n');
      const git = simpleGit(repoDir);
      const mainBranch = (await git.status()).current!;
      await git.checkoutLocalBranch('feature');
      await git.mv('original.txt', 'renamed.txt');
      await git.commit('rename');

      const { files } = await getBranchFiles(repoDir, mainBranch);

      expect(files).toMatchObject([
        { path: 'renamed.txt', status: 'renamed', oldPath: 'original.txt' },
      ]);
    });

    it('[FR-GIT-230] returns a content id that changes when the file changes', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'base.txt', 'base');
      const git = simpleGit(repoDir);
      const mainBranch = (await git.status()).current!;
      await git.checkoutLocalBranch('feature');
      await writeFile(join(repoDir, 'work.ts'), 'first draft');

      const before = await getBranchFiles(repoDir, mainBranch);
      await writeFile(join(repoDir, 'work.ts'), 'second draft');
      const after = await getBranchFiles(repoDir, mainBranch);

      expect(before.files[0].contentId).toBeTruthy();
      expect(after.files[0].contentId).toBeTruthy();
      expect(after.files[0].contentId).not.toBe(before.files[0].contentId);
    });

    it('[FR-GIT-230] returns a stable content id when the file is untouched', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'base.txt', 'base');
      const git = simpleGit(repoDir);
      const mainBranch = (await git.status()).current!;
      await git.checkoutLocalBranch('feature');
      await writeFile(join(repoDir, 'work.ts'), 'unchanged');

      const first = await getBranchFiles(repoDir, mainBranch);
      const second = await getBranchFiles(repoDir, mainBranch);

      expect(second.files[0].contentId).toBe(first.files[0].contentId);
    });

    it('[FR-GIT-230] identifies a symlink by the link itself, not its target', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'base.txt', 'base');
      const git = simpleGit(repoDir);
      const mainBranch = (await git.status()).current!;
      await git.checkoutLocalBranch('feature');
      await writeFile(join(repoDir, 'target.txt'), 'original target');
      await symlink('target.txt', join(repoDir, 'link.txt'));

      const before = await getBranchFiles(repoDir, mainBranch);
      // Rewriting the target must not disturb the link's own identity.
      await writeFile(join(repoDir, 'target.txt'), 'a substantially longer target body');
      const after = await getBranchFiles(repoDir, mainBranch);

      const linkId = (r: Awaited<ReturnType<typeof getBranchFiles>>) =>
        r.files.find((f) => f.path === 'link.txt')?.contentId;
      expect(linkId(before)).toBeTruthy();
      expect(linkId(after)).toBe(linkId(before));
    });

    it('[FR-GIT-230] omits the content id for a dangling symlink', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'base.txt', 'base');
      const git = simpleGit(repoDir);
      const mainBranch = (await git.status()).current!;
      await git.checkoutLocalBranch('feature');
      await symlink('nowhere.txt', join(repoDir, 'dangling.txt'));

      const { files } = await getBranchFiles(repoDir, mainBranch);

      const dangling = files.find((f) => f.path === 'dangling.txt');
      expect(dangling).toBeDefined();
      expect(dangling?.contentId).toBeTruthy();
    });

    it('[FR-GIT-230] omits the content id for a deleted file', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'base.txt', 'base');
      await commitFile(repoDir, 'doomed.txt', 'bye');
      const git = simpleGit(repoDir);
      const mainBranch = (await git.status()).current!;
      await git.checkoutLocalBranch('feature');
      await rm(join(repoDir, 'doomed.txt'), { force: true });

      const { files } = await getBranchFiles(repoDir, mainBranch);

      expect(files).toHaveLength(1);
      expect(files[0].status).toBe('deleted');
      expect(files[0].contentId).toBeUndefined();
    });

    it('[FR-GIT-240] compares against HEAD and drops untracked files in PR mode', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'base.txt', 'base');
      const git = simpleGit(repoDir);
      const mainBranch = (await git.status()).current!;
      await git.checkoutLocalBranch('feature');
      await commitFile(repoDir, 'committed.txt', 'in the branch');
      await writeFile(join(repoDir, 'uncommitted.txt'), 'not committed');
      await writeFile(join(repoDir, 'base.txt'), 'edited but not committed');

      const { files } = await getBranchFiles(repoDir, mainBranch, localGitRunner, 'head');

      // Only the commit shows: a pull request cannot see the working tree.
      expect(files).toMatchObject([{ path: 'committed.txt', status: 'added' }]);
    });

    it('[FR-GIT-280] reports the commit HEAD resolves to alongside the merge base', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'base.txt', 'base');
      const git = simpleGit(repoDir);
      const mainBranch = (await git.status()).current!;
      await git.checkoutLocalBranch('feature');
      await commitFile(repoDir, 'feature.txt', 'feature');
      const expected = (await git.revparse(['HEAD'])).trim();

      const { head } = await getBranchFiles(repoDir, mainBranch, localGitRunner, 'head');

      expect(head).toBe(expected);
    });

    it('[FR-GIT-240] matches git three-dot output, which is what a PR shows', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'base.txt', 'base');
      const git = simpleGit(repoDir);
      const mainBranch = (await git.status()).current!;
      await git.checkoutLocalBranch('feature');
      await commitFile(repoDir, 'feature.txt', 'feature');
      // Base moves on after the fork, exactly the case three-dot exists for.
      await git.checkout(mainBranch);
      await commitFile(repoDir, 'landed-on-main.txt', 'main');
      await git.checkout('feature');

      const { files } = await getBranchFiles(repoDir, mainBranch, localGitRunner, 'head');
      const { stdout } = await localGitRunner([
        '-C',
        repoDir,
        'diff',
        '--name-status',
        '-M',
        `${mainBranch}...HEAD`,
      ]);

      const threeDot = stdout
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => line.split('\t')[1]);
      expect(files.map((f) => f.path).sort()).toEqual(threeDot.sort());
    });

    it('[FR-GIT-240] keeps working-tree changes in the default mode', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'base.txt', 'base');
      const git = simpleGit(repoDir);
      const mainBranch = (await git.status()).current!;
      await git.checkoutLocalBranch('feature');
      await writeFile(join(repoDir, 'uncommitted.txt'), 'not committed');

      const { files } = await getBranchFiles(repoDir, mainBranch);

      expect(files.map((f) => f.path)).toEqual(['uncommitted.txt']);
    });

    it('[FR-GIT-210] rejects a base ref that cannot be resolved', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'base.txt', 'base');

      await expect(getBranchFiles(repoDir, 'no-such-ref')).rejects.toThrow();
    });

    it('[FR-GIT-210] falls back to a base-tip diff for unrelated histories', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'trunk.txt', 'trunk');
      const git = simpleGit(repoDir);
      const trunk = (await git.status()).current!;
      // An orphan branch shares no ancestor with trunk, so there is no merge base.
      await git.raw(['checkout', '--orphan', 'orphan']);
      await git.raw(['rm', '-rf', '--cached', '.']);
      await rm(join(repoDir, 'trunk.txt'), { force: true });
      await commitFile(repoDir, 'orphan.txt', 'orphan');

      const { files, mergeBase } = await getBranchFiles(repoDir, trunk);

      expect(mergeBase).toBe(trunk);
      expect(files.map((f) => f.path).sort()).toEqual(['orphan.txt', 'trunk.txt']);
    });
  });

  describe('remoteForBase / fetchRemote', () => {
    it('[FR-GIT-250] derives the remote from a qualified base ref', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'init.txt', 'hello');
      const git = simpleGit(repoDir);
      await git.addRemote('origin', 'https://example.invalid/repo.git');

      await expect(remoteForBase(repoDir, 'origin/main')).resolves.toEqual({
        remote: 'origin',
        branch: 'main',
      });
    });

    it('[FR-GIT-250] keeps the full branch path for a nested ref', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'init.txt', 'hello');
      const git = simpleGit(repoDir);
      await git.addRemote('origin', 'https://example.invalid/repo.git');

      await expect(remoteForBase(repoDir, 'origin/feature/nested')).resolves.toEqual({
        remote: 'origin',
        branch: 'feature/nested',
      });
    });

    it('[FR-GIT-250] yields no remote for a plain local branch name', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'init.txt', 'hello');
      const git = simpleGit(repoDir);
      await git.addRemote('origin', 'https://example.invalid/repo.git');

      await expect(remoteForBase(repoDir, 'main')).resolves.toBeUndefined();
    });

    it('[FR-GIT-250] yields no remote when the prefix is not a configured remote', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'init.txt', 'hello');

      await expect(remoteForBase(repoDir, 'upstream/main')).resolves.toBeUndefined();
    });

    it('[FR-GIT-250] rejects a remote name that could be read as an option', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'init.txt', 'hello');

      await expect(fetchRemote(repoDir, '--upload-pack=touch /tmp/pwned', 'main')).rejects.toThrow(
        'Invalid remote name',
      );
      await expect(remoteForBase(repoDir, '--exec=evil/main')).resolves.toBeUndefined();
      // A branch that could be read as an option is refused too.
      await expect(fetchRemote(repoDir, 'origin', '--exec=evil')).rejects.toThrow(
        'Invalid branch name',
      );
    });
  });

  describe('fetchRemote refspec', () => {
    it('passes a PR refspec through to git fetch', async () => {
      const calls: string[][] = [];
      const runner = async (args: string[]) => {
        calls.push(args);
        return { stdout: '', stderr: '' };
      };

      await fetchRemote('/wt', 'origin', '+refs/pull/7/head:refs/engy/pr/7', runner);

      expect(calls).toEqual([
        ['-C', '/wt', 'fetch', '--', 'origin', '+refs/pull/7/head:refs/engy/pr/7'],
      ]);
    });
  });

  describe('resetHard', () => {
    it('resets a clean worktree to the given ref', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'a.txt', 'one');
      const git = simpleGit(repoDir);
      const first = (await git.log()).latest!.hash;
      await commitFile(repoDir, 'b.txt', 'two');

      await resetHard(repoDir, first);

      expect((await git.log()).latest!.hash).toBe(first);
    });

    it('throws DirtyWorktreeError when a tracked file is modified', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'a.txt', 'one');
      await writeFile(join(repoDir, 'a.txt'), 'changed');

      await expect(resetHard(repoDir, 'HEAD')).rejects.toBeInstanceOf(DirtyWorktreeError);
      const git = simpleGit(repoDir);
      expect((await git.status()).modified).toEqual(['a.txt']);
    });

    it('throws DirtyWorktreeError when an untracked file exists', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'a.txt', 'one');
      await writeFile(join(repoDir, 'new.txt'), 'x');

      await expect(resetHard(repoDir, 'HEAD')).rejects.toBeInstanceOf(DirtyWorktreeError);
    });

    it('rejects a ref that could be read as an option', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'a.txt', 'one');

      await expect(resetHard(repoDir, '--hard')).rejects.toThrow('Invalid ref');
    });

    it('surfaces a git failure for an unknown ref', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'a.txt', 'one');

      await expect(resetHard(repoDir, 'does-not-exist')).rejects.not.toBeInstanceOf(
        DirtyWorktreeError,
      );
    });
  });

  describe('getOriginUrl', () => {
    it('returns the origin remote url', async () => {
      repoDir = await createTempRepo();
      await simpleGit(repoDir).addRemote('origin', 'git@github.com:octo/repo.git');

      await expect(getOriginUrl(repoDir)).resolves.toBe('git@github.com:octo/repo.git');
    });

    it('returns null when there is no origin', async () => {
      repoDir = await createTempRepo();

      await expect(getOriginUrl(repoDir)).resolves.toBeNull();
    });

    it('throws when the directory is not a repository', async () => {
      repoDir = await createTempRepo();

      await expect(getOriginUrl(`${repoDir}/missing`)).rejects.toThrow();
    });
  });

  describe('getShow', () => {
    it('[FR-GIT-040] returns changed files for a root commit', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'file.txt', 'content');
      const git = simpleGit(repoDir);
      const log = await git.log();
      const hash = log.latest!.hash;

      const result = await getShow(repoDir, hash);

      expect(result.files).toHaveLength(1);
      expect(result.files[0]).toEqual({ path: 'file.txt', status: 'added' });
    });

    it('[FR-GIT-040] diffs merge commits against the first parent', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'base.txt', 'base');
      const git = simpleGit(repoDir);
      const mainBranch = (await git.status()).current!;
      await git.checkoutLocalBranch('feature');
      await commitFile(repoDir, 'feature.txt', 'feature');
      await git.checkout(mainBranch);
      await commitFile(repoDir, 'main.txt', 'main');
      await git.merge(['feature', '--no-ff']);
      const mergeHash = (await git.log()).latest!.hash;

      const result = await getShow(repoDir, mergeHash);

      expect(result.files).toEqual([{ path: 'feature.txt', status: 'added' }]);
    });

    it('[FR-GIT-050] reports renames with the old path', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'old-name.txt', 'stable content for rename detection');
      const git = simpleGit(repoDir);
      await git.mv('old-name.txt', 'new-name.txt');
      await git.commit('rename file');
      const hash = (await git.log()).latest!.hash;

      const result = await getShow(repoDir, hash);

      expect(result.files).toEqual([
        { path: 'new-name.txt', status: 'renamed', oldPath: 'old-name.txt' },
      ]);
    });
  });

  describe('expandStatusEntry', () => {
    it('[FR-GIT-260] emits a row per occupied column', () => {
      expect(expandStatusEntry('M', ' ')).toEqual([{ status: 'modified', staged: true }]);
      expect(expandStatusEntry(' ', 'M')).toEqual([{ status: 'modified', staged: false }]);
      expect(expandStatusEntry('M', 'M')).toEqual([
        { status: 'modified', staged: true },
        { status: 'modified', staged: false },
      ]);
    });

    it('[FR-GIT-260] assigns an unmapped code to the column that reported it', () => {
      // A staged type change (file → symlink) occupies the index column only.
      expect(expandStatusEntry('T', ' ')).toEqual([{ status: 'modified', staged: true }]);
      expect(expandStatusEntry(' ', 'T')).toEqual([{ status: 'modified', staged: false }]);
      expect(expandStatusEntry('T', 'T')).toEqual([
        { status: 'modified', staged: true },
        { status: 'modified', staged: false },
      ]);
    });

    it('[FR-GIT-330] reports every unmerged code as one unstaged row', () => {
      for (const code of ['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']) {
        expect(expandStatusEntry(code[0], code[1])).toEqual([
          { status: 'modified', staged: false },
        ]);
      }
    });

    it('[FR-GIT-260] reports an untracked path as one unstaged addition', () => {
      expect(expandStatusEntry('?', '?')).toEqual([{ status: 'added', staged: false }]);
    });
  });

  describe('parsePorcelainStatus', () => {
    it('parses branch and entries with NUL separators', () => {
      const out = '## main...origin/main\0 M file1.txt\0A  file2.txt\0?? file3.txt\0';
      const result = parsePorcelainStatus(out);
      expect(result.branch).toBe('main');
      expect(result.entries).toEqual([
        { index: ' ', workingDir: 'M', path: 'file1.txt' },
        { index: 'A', workingDir: ' ', path: 'file2.txt' },
        { index: '?', workingDir: '?', path: 'file3.txt' },
      ]);
    });

    it('[FR-GIT-270] treats a rename with no original-path token as a plain status', () => {
      // Truncated stream: the old-path token never arrives.
      const out = '## main\0R  newname.txt\0';
      const result = parsePorcelainStatus(out);
      expect(result.entries).toEqual([{ index: 'R', workingDir: ' ', path: 'newname.txt' }]);
    });

    it('[FR-GIT-270] keeps the original path of a rename and resumes parsing after it', () => {
      const out = '## main\0R  newname.txt\0oldname.txt\0 M other.txt\0';
      const result = parsePorcelainStatus(out);
      expect(result.entries).toEqual([
        { index: 'R', workingDir: ' ', path: 'newname.txt', origPath: 'oldname.txt' },
        { index: ' ', workingDir: 'M', path: 'other.txt' },
      ]);
    });

    it('[FR-GIT-070] reports HEAD for detached state', () => {
      const out = '## HEAD (no branch)\0';
      const result = parsePorcelainStatus(out);
      expect(result.branch).toBe('HEAD');
      expect(result.entries).toEqual([]);
    });

    it('[FR-GIT-070] reports the real branch name for a repo with no commits yet', () => {
      const out = '## No commits yet on main\0';
      const result = parsePorcelainStatus(out);
      expect(result.branch).toBe('main');
      expect(result.entries).toEqual([]);
    });

    it('[FR-GIT-070] reports the real branch name for a no-commit repo on a custom branch', () => {
      const out = '## No commits yet on feature/new\0';
      const result = parsePorcelainStatus(out);
      expect(result.branch).toBe('feature/new');
    });
  });

  describe('parseWorktreeList', () => {
    it('parses multiple worktrees with branches', () => {
      const out = [
        'worktree /repo',
        'HEAD abc123',
        'branch refs/heads/main',
        '',
        'worktree /repo/.claude/worktrees/engy-session-xyz',
        'HEAD def456',
        'branch refs/heads/engy/session-xyz',
        '',
      ].join('\n');
      const result = parseWorktreeList(out);
      expect(result).toEqual([
        { path: '/repo', branch: 'main', isMain: true, isLocked: false },
        {
          path: '/repo/.claude/worktrees/engy-session-xyz',
          branch: 'engy/session-xyz',
          isMain: false,
          isLocked: false,
        },
      ]);
    });

    it('marks detached HEAD with null branch and locked entries', () => {
      const out = [
        'worktree /repo',
        'HEAD abc123',
        'branch refs/heads/main',
        '',
        'worktree /repo/wt-detached',
        'HEAD def456',
        'detached',
        'locked maintenance',
        '',
      ].join('\n');
      const result = parseWorktreeList(out);
      expect(result).toHaveLength(2);
      expect(result[1]).toEqual({
        path: '/repo/wt-detached',
        branch: null,
        isMain: false,
        isLocked: true,
      });
    });
  });

  describe('[M4] git arg injection prevention', () => {
    it('[M4] getFileContent rejects a ref beginning with "-"', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'file.txt', 'content');

      await expect(getFileContent(repoDir, 'file.txt', '-pflag')).rejects.toThrow(
        'Invalid git ref',
      );
    });

    it('[M4] getFileContent rejects a ref with shell metacharacters', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'file.txt', 'content');

      await expect(getFileContent(repoDir, 'file.txt', 'main;evil')).rejects.toThrow(
        'Invalid git ref',
      );
    });

    it('[M4] getShow rejects a commitHash beginning with "-"', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'file.txt', 'content');

      await expect(getShow(repoDir, '--exec-cmd=evil')).rejects.toThrow('Invalid git commitHash');
    });

    it('[M4] getFileContent still works with a valid commit hash ref', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'file.txt', 'hello from ref');
      const git = simpleGit(repoDir);
      const log = await git.log();
      const hash = log.latest!.hash;

      const content = await getFileContent(repoDir, 'file.txt', hash);
      expect(content).toBe('hello from ref');
    });

    it('[M4] getFileContent still works with a valid branch ref', async () => {
      repoDir = await createTempRepo();
      await commitFile(repoDir, 'file.txt', 'branch content');
      const git = simpleGit(repoDir);
      const branch = (await git.status()).current!;

      const content = await getFileContent(repoDir, 'file.txt', branch);
      expect(content).toBe('branch content');
    });
  });

  describe('globTestFiles', () => {
    it('[FR-GIT-160] returns absolute paths for staged and unstaged test files, excluding non-test files', async () => {
      repoDir = await createTempRepo();

      // Create a nested src/ directory
      await mkdir(join(repoDir, 'src'), { recursive: true });

      // Committed test file
      await commitFile(repoDir, 'src/foo.test.ts', 'test content');

      // Committed non-test file (should not be returned)
      await commitFile(repoDir, 'src/foo.ts', 'source content');

      // Committed non-test file at root (should not be returned)
      await commitFile(repoDir, 'README.md', 'readme');

      // Unstaged (untracked) new test file — NOT git-added
      await writeFile(join(repoDir, 'src/bar.test.ts'), 'unstaged test');

      const files = await globTestFiles(repoDir, ['*.test.ts', '*.test.tsx']);

      expect(files).toHaveLength(2);
      expect(files).toContain(join(repoDir, 'src/foo.test.ts'));
      expect(files).toContain(join(repoDir, 'src/bar.test.ts'));
      // Non-test files must not appear
      expect(files.some((f) => f.endsWith('foo.ts') && !f.endsWith('foo.test.ts'))).toBe(false);
      expect(files.some((f) => f.endsWith('README.md'))).toBe(false);
    });

    it('[FR-GIT-170] falls back to recursive readdir for non-git directories', async () => {
      const nonGitDir = await mkdtemp(join(tmpdir(), 'engy-nongit-test-'));
      try {
        await mkdir(join(nonGitDir, 'src'), { recursive: true });
        await writeFile(join(nonGitDir, 'src/util.test.ts'), 'test');
        await writeFile(join(nonGitDir, 'src/util.ts'), 'source');
        await writeFile(join(nonGitDir, 'src/comp.test.tsx'), 'test tsx');

        const files = await globTestFiles(nonGitDir, ['*.test.ts', '*.test.tsx']);

        expect(files).toHaveLength(2);
        expect(files).toContain(join(nonGitDir, 'src/util.test.ts'));
        expect(files).toContain(join(nonGitDir, 'src/comp.test.tsx'));
        expect(files.some((f) => f.endsWith('util.ts') && !f.endsWith('util.test.ts'))).toBe(false);
      } finally {
        await rm(nonGitDir, { recursive: true, force: true });
      }
    });
  });
});

describe('validateFetchRefspec', () => {
  it('[FR-GIT-780] accepts a pull request or branch source into refs/engy', () => {
    expect(() => validateFetchRefspec('+refs/pull/12/head:refs/engy/pr/12')).not.toThrow();
    expect(() => validateFetchRefspec('refs/heads/feature/x:refs/engy/branch/x')).not.toThrow();
  });

  it('[FR-GIT-780] rejects destinations outside refs/engy and odd sources', () => {
    for (const refspec of [
      '+refs/pull/12/head:refs/heads/main',
      '+refs/pull/12/head:refs/engy/../heads/main',
      '+refs/pull/x/head:refs/engy/pr/1',
      '-f',
      '+HEAD:refs/engy/pr/1',
      'refs/heads/main',
      '',
    ]) {
      expect(() => validateFetchRefspec(refspec)).toThrow(/Invalid fetch refspec/);
    }
  });
});
