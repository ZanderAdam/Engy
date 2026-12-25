import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { WebSocket } from 'ws';
import { appRouter } from '../root';
import { setupTestDb, type TestContext } from '../test-helpers';
import { getDb } from '../../db/client';
import { tasks, workspaces } from '../../db/schema';

describe('project router', () => {
  let ctx: TestContext;
  let caller: ReturnType<typeof appRouter.createCaller>;
  let workspaceId: number;

  beforeEach(async () => {
    ctx = setupTestDb();
    caller = appRouter.createCaller({ state: ctx.state });
    const ws = await caller.workspace.create({ name: 'Test WS' });
    workspaceId = ws.id;
  });

  afterEach(() => {
    ctx.cleanup();
  });

  describe('create', () => {
    it('[FR-PROJECT-010] should create a project with filesystem directory', async () => {
      const result = await caller.project.create({
        workspaceSlug: 'test-ws',
        name: 'Auth Feature',
      });
      expect(result.name).toBe('Auth Feature');
      expect(result.slug).toBe('auth-feature');
      expect(result.projectDir).toBe('auth-feature');
      expect(result.status).toBe('planning');
    });

    it('should reject unknown workspace', async () => {
      await expect(caller.project.create({ workspaceSlug: 'nope', name: 'X' })).rejects.toThrow(
        'not found',
      );
    });
  });

  describe('list', () => {
    it('should list projects for a workspace including default', async () => {
      const projects = await caller.project.list({ workspaceId });
      expect(projects.length).toBeGreaterThanOrEqual(1);
      expect(projects.some((p) => p.isDefault)).toBe(true);
    });
  });

  describe('get', () => {
    it('should return a project by id', async () => {
      const proj = await caller.project.create({
        workspaceSlug: 'test-ws',
        name: 'Get Test',
      });
      const result = await caller.project.get({ id: proj.id });
      expect(result.name).toBe('Get Test');
      expect(result.slug).toBe('get-test');
    });

    it('should throw NOT_FOUND for non-existent project', async () => {
      await expect(caller.project.get({ id: 9999 })).rejects.toThrow('not found');
    });
  });

  describe('getBySlug', () => {
    it('should return a project by workspaceId and slug', async () => {
      const proj = await caller.project.create({
        workspaceSlug: 'test-ws',
        name: 'Auth Feature',
      });
      const result = await caller.project.getBySlug({
        workspaceId,
        slug: 'auth-feature',
      });
      expect(result.id).toBe(proj.id);
      expect(result.name).toBe('Auth Feature');
    });

    it('should throw NOT_FOUND for non-existent slug', async () => {
      await expect(caller.project.getBySlug({ workspaceId, slug: 'nope' })).rejects.toThrow(
        'not found',
      );
    });
  });

  describe('getTaskPlans', () => {
    it('[FR-PROJECT-130] should return an empty map and workspace slug when no plans dir exists', async () => {
      const proj = await caller.project.create({
        workspaceSlug: 'test-ws',
        name: 'No Plans',
      });
      const result = await caller.project.getTaskPlans({ projectId: proj.id });
      expect(result).toEqual({ workspaceSlug: 'test-ws', taskPlans: {} });
    });

    it('[FR-PROJECT-130] should key plans by task id, ignoring non-plan files', async () => {
      const proj = await caller.project.create({ workspaceSlug: 'test-ws', name: 'Plans Here' });
      const plansDir = path.join(ctx.tmpDir, 'test-ws', 'projects', 'plans-here', 'plans');
      fs.mkdirSync(plansDir, { recursive: true });
      fs.writeFileSync(path.join(plansDir, 'test-ws-T1.plan.md'), '# plan');
      fs.writeFileSync(path.join(plansDir, 'test-ws-T2-add-api-routing.plan.md'), '# plan');
      fs.writeFileSync(path.join(plansDir, 'notes.md'), 'ignored');
      const result = await caller.project.getTaskPlans({ projectId: proj.id });
      expect(result.workspaceSlug).toBe('test-ws');
      expect(result.taskPlans).toEqual({
        1: 'plans/test-ws-T1.plan.md',
        2: 'plans/test-ws-T2-add-api-routing.plan.md',
      });
    });

    it('[FR-PROJECT-180] should ignore a plan belonging to another workspace', async () => {
      const proj = await caller.project.create({ workspaceSlug: 'test-ws', name: 'Foreign' });
      const plansDir = path.join(ctx.tmpDir, 'test-ws', 'projects', 'foreign', 'plans');
      fs.mkdirSync(plansDir, { recursive: true });
      fs.writeFileSync(path.join(plansDir, 'other-ws-T1.plan.md'), '# plan');
      const result = await caller.project.getTaskPlans({ projectId: proj.id });
      expect(result.taskPlans).toEqual({});
    });

    it('should throw NOT_FOUND for unknown project', async () => {
      await expect(caller.project.getTaskPlans({ projectId: 9999 })).rejects.toThrow('not found');
    });
  });

  describe('listWithProgress', () => {
    it('[FR-PROJECT-040] should return projects with task progress counts', async () => {
      const proj = await caller.project.create({
        workspaceSlug: 'test-ws',
        name: 'Progress Test',
      });

      await caller.task.create({ projectId: proj.id, title: 'T1' });
      const t2 = await caller.task.create({ projectId: proj.id, title: 'T2' });
      await caller.task.update({ id: t2.id, status: 'done' });

      const result = await caller.project.listWithProgress({ workspaceId });
      const p = result.find((r) => r.id === proj.id);
      expect(p).toBeDefined();
      expect(p!.taskCount).toBe(2);
      expect(p!.completedTasks).toBe(1);
    });

    it('[FR-PROJECT-040] should return zero counts for project with no tasks', async () => {
      const proj = await caller.project.create({
        workspaceSlug: 'test-ws',
        name: 'Empty Project',
      });
      const result = await caller.project.listWithProgress({ workspaceId });
      const p = result.find((r) => r.id === proj.id);
      expect(p).toBeDefined();
      expect(p!.taskCount).toBe(0);
      expect(p!.completedTasks).toBe(0);
    });
  });

  describe('updateStatus', () => {
    it('[FR-PROJECT-050] should update project status', async () => {
      const proj = await caller.project.create({ workspaceSlug: 'test-ws', name: 'Status Test' });
      const updated = await caller.project.updateStatus({ id: proj.id, status: 'active' });
      expect(updated.status).toBe('active');
    });

    it('[FR-PROJECT-050] should allow valid forward transitions', async () => {
      const proj = await caller.project.create({ workspaceSlug: 'test-ws', name: 'Forward Test' });
      await caller.project.updateStatus({ id: proj.id, status: 'active' });
      await caller.project.updateStatus({ id: proj.id, status: 'completing' });
      const result = await caller.project.updateStatus({ id: proj.id, status: 'archived' });
      expect(result.status).toBe('archived');
    });

    it('[FR-PROJECT-050] should allow any valid status transition', async () => {
      const proj = await caller.project.create({ workspaceSlug: 'test-ws', name: 'Any Test' });
      await caller.project.updateStatus({ id: proj.id, status: 'archived' });
      const result = await caller.project.updateStatus({ id: proj.id, status: 'planning' });
      expect(result.status).toBe('planning');
    });

    it('should throw NOT_FOUND for non-existent project', async () => {
      await expect(caller.project.updateStatus({ id: 9999, status: 'active' })).rejects.toThrow(
        'not found',
      );
    });
  });

  describe('delete', () => {
    it('[FR-PROJECT-060] should delete a project', async () => {
      const proj = await caller.project.create({ workspaceSlug: 'test-ws', name: 'Delete Me' });
      await caller.project.delete({ id: proj.id });
      await expect(caller.project.get({ id: proj.id })).rejects.toThrow('not found');
    });
  });

  // ── Spec file procedures ─────────────────────────────────────────

  describe('listFiles', () => {
    it('should return files for a project', async () => {
      await caller.project.create({ workspaceSlug: 'test-ws', name: 'Auth' });
      const result = await caller.project.listFiles({
        workspaceSlug: 'test-ws',
        projectSlug: 'auth',
      });
      expect(result.files).toContainEqual(
        expect.objectContaining({ path: 'spec.md', mtime: expect.any(Number) }),
      );
    });

    it('should return empty files for unknown project', async () => {
      await expect(
        caller.project.listFiles({ workspaceSlug: 'test-ws', projectSlug: 'missing' }),
      ).rejects.toThrow('not found');
    });
  });

  describe('getSpec', () => {
    it('should return spec content', async () => {
      await caller.project.create({ workspaceSlug: 'test-ws', name: 'Auth' });
      const spec = await caller.project.getSpec({ workspaceSlug: 'test-ws', projectSlug: 'auth' });
      expect(spec.frontmatter.type).toBe('buildable');
      expect(spec.frontmatter.status).toBe('draft');
    });

    it('should throw NOT_FOUND for missing project', async () => {
      await expect(
        caller.project.getSpec({ workspaceSlug: 'test-ws', projectSlug: 'missing' }),
      ).rejects.toThrow('not found');
    });
  });

  describe('updateSpec', () => {
    it('should update spec body', async () => {
      await caller.project.create({ workspaceSlug: 'test-ws', name: 'Auth' });
      await caller.project.updateSpec({
        workspaceSlug: 'test-ws',
        projectSlug: 'auth',
        body: 'New content',
      });
      const spec = await caller.project.getSpec({ workspaceSlug: 'test-ws', projectSlug: 'auth' });
      expect(spec.body).toBe('New content');
    });

    it('[FR-PROJECT-070] should reject invalid status transition', async () => {
      await caller.project.create({ workspaceSlug: 'test-ws', name: 'Auth' });
      await expect(
        caller.project.updateSpec({
          workspaceSlug: 'test-ws',
          projectSlug: 'auth',
          status: 'approved',
        }),
      ).rejects.toThrow('Invalid status transition');
    });

    it('[FR-PROJECT-080] should block draft → ready with incomplete tasks', async () => {
      const proj = await caller.project.create({ workspaceSlug: 'test-ws', name: 'Auth' });
      const db = getDb();
      db.insert(tasks).values({ title: 'T1', projectId: proj.id, status: 'todo' }).run();

      await expect(
        caller.project.updateSpec({
          workspaceSlug: 'test-ws',
          projectSlug: 'auth',
          status: 'ready',
        }),
      ).rejects.toThrow('incomplete tasks');
    });

    it('[FR-PROJECT-080] should not block draft → ready due to tasks from another workspace project with same slug', async () => {
      // Create a second workspace with a project sharing the same slug.
      const ws2 = await caller.workspace.create({ name: 'Other WS' });
      const otherProj = await caller.project.create({ workspaceSlug: ws2.slug, name: 'Auth' });
      const db = getDb();
      // Add an incomplete task to the other workspace's project.
      db.insert(tasks).values({ title: 'T-other', projectId: otherProj.id, status: 'todo' }).run();

      // Our project has no tasks — should be ready.
      await caller.project.create({ workspaceSlug: 'test-ws', name: 'Auth' });
      await expect(
        caller.project.updateSpec({
          workspaceSlug: 'test-ws',
          projectSlug: 'auth',
          status: 'ready',
        }),
      ).resolves.toMatchObject({ status: 'ready' });
    });
  });

  describe('context files', () => {
    beforeEach(async () => {
      await caller.project.create({ workspaceSlug: 'test-ws', name: 'Auth' });
    });

    it('[FR-PROJECT-120] should write and read context files', async () => {
      await caller.project.writeContextFile({
        workspaceSlug: 'test-ws',
        projectSlug: 'auth',
        filename: 'notes.md',
        content: 'Research notes',
      });

      const content = await caller.project.readContextFile({
        workspaceSlug: 'test-ws',
        projectSlug: 'auth',
        filename: 'notes.md',
      });
      expect(content).toBe('Research notes');
    });

    it('should list context files', async () => {
      await caller.project.writeContextFile({
        workspaceSlug: 'test-ws',
        projectSlug: 'auth',
        filename: 'notes.md',
        content: 'data',
      });
      await caller.project.writeContextFile({
        workspaceSlug: 'test-ws',
        projectSlug: 'auth',
        filename: 'api.yaml',
        content: 'data',
      });

      const files = await caller.project.listContextFiles({
        workspaceSlug: 'test-ws',
        projectSlug: 'auth',
      });
      expect(files).toEqual(['api.yaml', 'notes.md']);
    });

    it('should delete context file', async () => {
      await caller.project.writeContextFile({
        workspaceSlug: 'test-ws',
        projectSlug: 'auth',
        filename: 'notes.md',
        content: 'data',
      });
      await caller.project.deleteContextFile({
        workspaceSlug: 'test-ws',
        projectSlug: 'auth',
        filename: 'notes.md',
      });
      const files = await caller.project.listContextFiles({
        workspaceSlug: 'test-ws',
        projectSlug: 'auth',
      });
      expect(files).toEqual([]);
    });
  });

  describe('writeFile spec.md path bypass guard', () => {
    beforeEach(async () => {
      await caller.project.create({ workspaceSlug: 'test-ws', name: 'Auth' });
    });

    it('[FR-PROJECT-100] should reject ./spec.md', async () => {
      await expect(
        caller.project.writeFile({
          workspaceSlug: 'test-ws',
          projectSlug: 'auth',
          filePath: './spec.md',
          content: 'overwrite',
        }),
      ).rejects.toThrow();
    });

    it('[FR-PROJECT-100] should reject docs/../spec.md', async () => {
      await expect(
        caller.project.writeFile({
          workspaceSlug: 'test-ws',
          projectSlug: 'auth',
          filePath: 'docs/../spec.md',
          content: 'overwrite',
        }),
      ).rejects.toThrow();
    });
  });

  describe('deleteDir "." guard', () => {
    beforeEach(async () => {
      await caller.project.create({ workspaceSlug: 'test-ws', name: 'Auth' });
    });

    it('[FR-PROJECT-100] should reject "." as subDir', async () => {
      await expect(
        caller.project.deleteDir({
          workspaceSlug: 'test-ws',
          projectSlug: 'auth',
          subDir: '.',
        }),
      ).rejects.toThrow();
    });
  });

  describe('project.create does not overwrite existing spec.md', () => {
    it('[FR-PROJECT-030] should preserve hand-authored spec.md when dir already exists on disk', async () => {
      const ws = await caller.workspace.create({ name: 'Preserve WS' });
      // Pre-create the project directory with a hand-authored spec.md.
      const projDir = path.join(ctx.tmpDir, 'preserve-ws', 'projects', 'hand-authored');
      fs.mkdirSync(projDir, { recursive: true });
      const originalContent =
        '---\ntitle: Hand authored\nstatus: active\ntype: vision\n---\n# Custom\n';
      fs.writeFileSync(path.join(projDir, 'spec.md'), originalContent);

      await caller.project.create({ workspaceSlug: ws.slug, name: 'Hand authored' });

      const actual = fs.readFileSync(path.join(projDir, 'spec.md'), 'utf-8');
      expect(actual).toBe(originalContent);
    });
  });

  describe('readFile', () => {
    beforeEach(async () => {
      await caller.project.create({ workspaceSlug: 'test-ws', name: 'Read Ops' });
    });

    it('should read a non-markdown text file', async () => {
      const projDir = path.join(ctx.tmpDir, 'test-ws', 'projects', 'read-ops');
      fs.writeFileSync(path.join(projDir, 'config.json'), '{"a":1}');
      const result = await caller.project.readFile({
        workspaceSlug: 'test-ws',
        projectSlug: 'read-ops',
        filePath: 'config.json',
      });
      expect(result.content).toBe('{"a":1}');
    });

    it('[FR-PROJECT-110] should reject reading a binary file', async () => {
      await expect(
        caller.project.readFile({
          workspaceSlug: 'test-ws',
          projectSlug: 'read-ops',
          filePath: 'archive.zip',
        }),
      ).rejects.toThrow('not a readable text file');
    });
  });

  describe('deleteFile', () => {
    beforeEach(async () => {
      await caller.project.create({ workspaceSlug: 'test-ws', name: 'File Ops' });
    });

    it('should delete a .txt file', async () => {
      const projDir = path.join(ctx.tmpDir, 'test-ws', 'projects', 'file-ops');
      fs.writeFileSync(path.join(projDir, 'notes.txt'), 'data');
      const result = await caller.project.deleteFile({
        workspaceSlug: 'test-ws',
        projectSlug: 'file-ops',
        filePath: 'notes.txt',
      });
      expect(result.success).toBe(true);
      expect(fs.existsSync(path.join(projDir, 'notes.txt'))).toBe(false);
    });

    it('[FR-PROJECT-100] should still reject deleting spec.md', async () => {
      await expect(
        caller.project.deleteFile({
          workspaceSlug: 'test-ws',
          projectSlug: 'file-ops',
          filePath: 'spec.md',
        }),
      ).rejects.toThrow('Cannot delete spec.md');
    });
  });

  describe('renameFile', () => {
    beforeEach(async () => {
      await caller.project.create({ workspaceSlug: 'test-ws', name: 'Rename Ops' });
    });

    it('should rename a .txt file', async () => {
      const projDir = path.join(ctx.tmpDir, 'test-ws', 'projects', 'rename-ops');
      fs.writeFileSync(path.join(projDir, 'notes.txt'), 'data');
      const result = await caller.project.renameFile({
        workspaceSlug: 'test-ws',
        projectSlug: 'rename-ops',
        oldPath: 'notes.txt',
        newPath: 'renamed.txt',
      });
      expect(result.success).toBe(true);
      expect(fs.existsSync(path.join(projDir, 'renamed.txt'))).toBe(true);
    });

    it('[FR-PROJECT-100] should still reject renaming spec.md', async () => {
      await expect(
        caller.project.renameFile({
          workspaceSlug: 'test-ws',
          projectSlug: 'rename-ops',
          oldPath: 'spec.md',
          newPath: 'other.md',
        }),
      ).rejects.toThrow('Cannot rename spec.md');
    });
  });

  describe('worktreeBranch docs re-rooting', () => {
    it('is a no-op when docsDir is outside any repo (ENGY_DIR case)', async () => {
      // The default test workspace has no repos and docsDir is null, so the helper
      // returns the default ENGY_DIR-based path. Passing worktreeBranch should not
      // change anything.
      const proj = await caller.project.create({ workspaceSlug: 'test-ws', name: 'NoRepo' });
      const withBranch = await caller.project.getBySlug({
        workspaceId,
        slug: 'noRepo'.toLowerCase(),
        worktreeBranch: 'feat-x',
      });
      const withoutBranch = await caller.project.getBySlug({
        workspaceId,
        slug: 'norepo',
      });
      expect(withBranch.projectDir).toBe(withoutBranch.projectDir);
      expect(proj.slug).toBe('norepo');
    });
  });

  describe('customActions', () => {
    const REPO_A = '/tmp/game';
    const REPO_B = '/tmp/tools';

    function useRepos(repos: string[]) {
      getDb().update(workspaces).set({ repos }).where(eq(workspaces.id, workspaceId)).run();
    }

    function daemonServing(files: Record<string, string | Error>) {
      ctx.state.daemon = {
        readyState: WebSocket.OPEN,
        OPEN: WebSocket.OPEN,
        send: (data: string) => {
          const msg = JSON.parse(data);
          if (msg.type !== 'FILE_READ_REQUEST') return;
          const pending = ctx.state.pendingFileRead.get(msg.payload.requestId);
          const file = files[path.join(msg.payload.repoDir, msg.payload.filePath)];
          if (file === undefined) pending?.reject(new Error('ENOENT: no such file or directory'));
          else if (file instanceof Error) pending?.reject(file);
          else pending?.resolve({ content: file });
        },
      } as unknown as WebSocket;
    }

    function actionsJson(actions: object[]): string {
      return JSON.stringify({ actions });
    }

    async function createProjectWithFile(content?: string) {
      const proj = await caller.project.create({ workspaceSlug: 'test-ws', name: 'Game' });
      const { projectDir } = await caller.project.getBySlug({ workspaceId, slug: proj.slug });
      if (content !== undefined) {
        fs.writeFileSync(path.join(projectDir!, 'actions.json'), content);
      }
      return { id: proj.id, projectDir: projectDir! };
    }

    it('[FR-PROJECT-190] should list the actions of each linked repo .engy/actions.json', async () => {
      useRepos([REPO_A, REPO_B]);
      daemonServing({
        [`${REPO_A}/.engy/actions.json`]: actionsJson([
          { label: 'Run game', command: 'godot --path .', icon: 'play' },
        ]),
      });
      const { id } = await createProjectWithFile();

      const result = await caller.project.customActions({ projectId: id });

      expect(result.errors).toEqual([]);
      expect(result.actions).toEqual([
        {
          label: 'Run game',
          command: 'godot --path .',
          icon: 'play',
          repo: REPO_A,
          sourcePath: `${REPO_A}/.engy/actions.json`,
        },
      ]);
    });

    it('[FR-PROJECT-200] should list project actions.json actions in the first repo by default', async () => {
      useRepos([REPO_A, REPO_B]);
      daemonServing({});
      const { id, projectDir } = await createProjectWithFile(
        actionsJson([
          { label: 'Run game', command: 'godot --path .' },
          { label: 'Lint tools', command: 'make lint', repo: REPO_B },
        ]),
      );

      const result = await caller.project.customActions({ projectId: id });

      expect(result.errors).toEqual([]);
      expect(result.actions.map((a) => [a.label, a.repo])).toEqual([
        ['Run game', REPO_A],
        ['Lint tools', REPO_B],
      ]);
      expect(result.actions[0].sourcePath).toBe(path.join(projectDir, 'actions.json'));
    });

    it('[FR-PROJECT-200] should let a project action replace a repo action with the same label and repo', async () => {
      useRepos([REPO_A]);
      daemonServing({
        [`${REPO_A}/.engy/actions.json`]: actionsJson([
          { label: 'Run game', command: 'godot --path .' },
          { label: 'Export', command: 'godot --export-release' },
        ]),
      });
      const { id } = await createProjectWithFile(
        actionsJson([{ label: 'Run game', command: 'godot --path . --debug' }]),
      );

      const result = await caller.project.customActions({ projectId: id });

      expect(result.actions.map((a) => [a.label, a.command])).toEqual([
        ['Export', 'godot --export-release'],
        ['Run game', 'godot --path . --debug'],
      ]);
    });

    it('[FR-PROJECT-210] should report a bad file by path and field and still load the other sources', async () => {
      useRepos([REPO_A, REPO_B]);
      daemonServing({
        [`${REPO_A}/.engy/actions.json`]: actionsJson([{ label: 'Run game', command: '  ' }]),
        [`${REPO_B}/.engy/actions.json`]: actionsJson([{ label: 'Lint', command: 'make lint' }]),
      });
      const { id, projectDir } = await createProjectWithFile('{ not json');

      const result = await caller.project.customActions({ projectId: id });

      expect(result.actions.map((a) => a.label)).toEqual(['Lint']);
      expect(result.errors).toEqual([
        {
          sourcePath: `${REPO_A}/.engy/actions.json`,
          message: 'actions.0.command: command must not be empty',
        },
        {
          sourcePath: path.join(projectDir, 'actions.json'),
          message: expect.stringMatching(/^invalid JSON: /),
        },
      ]);
    });

    it('[FR-PROJECT-210] should refuse an empty label', async () => {
      useRepos([REPO_A]);
      daemonServing({
        [`${REPO_A}/.engy/actions.json`]: actionsJson([{ label: '', command: 'ls' }]),
      });
      const { id } = await createProjectWithFile();

      const result = await caller.project.customActions({ projectId: id });

      expect(result.actions).toEqual([]);
      expect(result.errors[0].message).toBe('actions.0.label: label must not be empty');
    });

    it('[FR-PROJECT-210] should refuse a second action with the same label and repo in one file', async () => {
      useRepos([REPO_A]);
      daemonServing({});
      const { id } = await createProjectWithFile(
        actionsJson([
          { label: 'Run', command: 'godot --path .' },
          { label: 'Run', command: 'godot --path . --debug', repo: REPO_A },
        ]),
      );

      const result = await caller.project.customActions({ projectId: id });

      expect(result.actions.map((a) => a.command)).toEqual(['godot --path .']);
      expect(result.errors[0].message).toBe(
        'actions.1.label: "Run" is already used by another action for this repo',
      );
    });

    it('[FR-PROJECT-210] should report a project file it cannot read without hiding repo actions', async () => {
      useRepos([REPO_A]);
      daemonServing({
        [`${REPO_A}/.engy/actions.json`]: actionsJson([{ label: 'Lint', command: 'make lint' }]),
      });
      const { id, projectDir } = await createProjectWithFile();
      fs.mkdirSync(path.join(projectDir, 'actions.json'));

      const result = await caller.project.customActions({ projectId: id });

      expect(result.actions.map((a) => a.label)).toEqual(['Lint']);
      expect(result.errors).toEqual([
        {
          sourcePath: path.join(projectDir, 'actions.json'),
          message: expect.stringMatching(/^cannot read: .*EISDIR/),
        },
      ]);
    });

    it('[FR-PROJECT-210] should refuse a project action whose repo is not a workspace repo', async () => {
      useRepos([REPO_A]);
      daemonServing({});
      const { id } = await createProjectWithFile(
        actionsJson([{ label: 'Elsewhere', command: 'ls', repo: '/etc' }]),
      );

      const result = await caller.project.customActions({ projectId: id });

      expect(result.actions).toEqual([]);
      expect(result.errors[0].message).toBe(
        `actions.0.repo: "/etc" is not a workspace repo (${REPO_A})`,
      );
    });

    it('[FR-PROJECT-210] should refuse a repo action that sets repo', async () => {
      useRepos([REPO_A]);
      daemonServing({
        [`${REPO_A}/.engy/actions.json`]: actionsJson([
          { label: 'Escape', command: 'ls', repo: '/etc' },
        ]),
      });
      const { id } = await createProjectWithFile();

      const result = await caller.project.customActions({ projectId: id });

      expect(result.actions).toEqual([]);
      expect(result.errors[0].message).toMatch(/^actions\.0\.repo: only the project actions\.json/);
    });

    it('[FR-PROJECT-210] should refuse a project action when the workspace has no repos', async () => {
      const { id } = await createProjectWithFile(actionsJson([{ label: 'Run', command: 'ls' }]));

      const result = await caller.project.customActions({ projectId: id });

      expect(result.actions).toEqual([]);
      expect(result.errors[0].message).toMatch(/has no repos/);
    });

    it('[FR-PROJECT-210] should reject unknown fields and icons', async () => {
      useRepos([REPO_A]);
      daemonServing({
        [`${REPO_A}/.engy/actions.json`]: actionsJson([
          { label: 'Run', command: 'ls', icon: 'rocket', extra: true },
        ]),
      });
      const { id } = await createProjectWithFile();

      const result = await caller.project.customActions({ projectId: id });

      expect(result.actions).toEqual([]);
      expect(result.errors[0].message).toContain('actions.0.icon');
      expect(result.errors[0].message).toContain('extra');
    });

    it('[FR-PROJECT-210] should report a repo it cannot read without hiding project actions', async () => {
      useRepos([REPO_A]);
      daemonServing({ [`${REPO_A}/.engy/actions.json`]: new Error('No daemon connected') });
      const { id } = await createProjectWithFile(actionsJson([{ label: 'Run', command: 'ls' }]));

      const result = await caller.project.customActions({ projectId: id });

      expect(result.actions.map((a) => a.label)).toEqual(['Run']);
      expect(result.errors).toEqual([
        {
          sourcePath: `${REPO_A}/.engy/actions.json`,
          message: 'cannot read: No daemon connected',
        },
      ]);
    });

    it('should reject an unknown project', async () => {
      await expect(caller.project.customActions({ projectId: 9999 })).rejects.toThrow('not found');
    });
  });

  describe('[FR-PRREVIEW-220] reviewGuide', () => {
    it('should return the default text and no path while the project has no guide', async () => {
      const proj = await caller.project.create({ workspaceSlug: 'test-ws', name: 'Guide' });
      const result = await caller.project.reviewGuide({ projectId: proj.id });
      expect(result.path).toBeNull();
      expect(result.defaultText).toContain('## Overview');
      expect(result.defaultText).toContain('## Review');
    });

    it('should return the absolute path once the project has a guide', async () => {
      const proj = await caller.project.create({ workspaceSlug: 'test-ws', name: 'Guide' });
      const { path: created } = await caller.project.createReviewGuide({ projectId: proj.id });
      const result = await caller.project.reviewGuide({ projectId: proj.id });
      expect(result.path).toBe(created);
      expect(path.isAbsolute(created)).toBe(true);
      expect(created.endsWith(path.join('projects', 'guide', 'review-guide.md'))).toBe(true);
    });

    it('should reject an unknown project', async () => {
      await expect(caller.project.reviewGuide({ projectId: 9999 })).rejects.toThrow('not found');
    });
  });

  describe('[FR-PRREVIEW-220] createReviewGuide', () => {
    it('should write the default guide into the project directory', async () => {
      const proj = await caller.project.create({ workspaceSlug: 'test-ws', name: 'Guide' });
      const { path: created } = await caller.project.createReviewGuide({ projectId: proj.id });
      const { defaultText } = await caller.project.reviewGuide({ projectId: proj.id });
      expect(fs.readFileSync(created, 'utf-8')).toBe(defaultText);
    });

    it('should keep an existing guide untouched', async () => {
      const proj = await caller.project.create({ workspaceSlug: 'test-ws', name: 'Guide' });
      const { path: created } = await caller.project.createReviewGuide({ projectId: proj.id });
      fs.writeFileSync(created, '## Review\n\nOnly check auth.\n');

      await caller.project.createReviewGuide({ projectId: proj.id });
      expect(fs.readFileSync(created, 'utf-8')).toBe('## Review\n\nOnly check auth.\n');
    });
  });

  describe('game tokens', () => {
    it('[FR-FEEDBACK-230][FR-FEEDBACK-250] should create, list and revoke tokens without showing them again', async () => {
      const project = await caller.project.create({ workspaceSlug: 'test-ws', name: 'Game' });

      const created = await caller.project.createGameToken({ projectId: project.id, name: 'deck' });
      const listed = await caller.project.listGameTokens({ projectId: project.id });

      expect(listed).toEqual([
        { id: created.id, name: 'deck', createdAt: expect.any(String), lastUsedAt: null },
      ]);
      await caller.project.revokeGameToken({ id: created.id });
      expect(await caller.project.listGameTokens({ projectId: project.id })).toEqual([]);
    });

    it('[FR-FEEDBACK-230][FR-FEEDBACK-250] should refuse an unknown project or token', async () => {
      await expect(
        caller.project.createGameToken({ projectId: 999, name: 'deck' }),
      ).rejects.toThrow('Project not found');
      await expect(caller.project.revokeGameToken({ id: 999 })).rejects.toThrow(
        'Game token not found',
      );
    });
  });
});
