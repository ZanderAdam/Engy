import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { appRouter } from '../root';
import { setupTestDb, type TestContext } from '../test-helpers';
import { projects, workspaces } from '../../db/schema';
import { getModById, modTrustHash, type ModInfo } from '../../mods/loader';

let ctx: TestContext;
let sent: { type: string; payload: Record<string, unknown> }[];

/** Serves daemon requests from the real temp folders, with a tiny chunk size. */
function connectFakeDaemon(options: { chunkBytes?: number; errors?: Record<string, string> } = {}) {
  const reply = (type: string, payload: Record<string, unknown>) => {
    const id = payload.requestId as string;
    const forced = options.errors?.[type];
    const maps = {
      DIR_LIST_REQUEST: ctx.state.pendingDirList,
      FILE_READ_REQUEST: ctx.state.pendingFileRead,
      FILE_READ_RANGE_REQUEST: ctx.state.pendingFileReadRange,
      FILE_WRITE_REQUEST: ctx.state.pendingFileWrite,
    };
    const pending = maps[type as keyof typeof maps].get(id) as {
      resolve: (result: unknown) => void;
      reject: (reason: Error) => void;
    };
    if (forced) return pending.reject(new Error(forced));
    try {
      if (type === 'DIR_LIST_REQUEST') {
        const entries = fs.readdirSync(payload.dirPath as string, { withFileTypes: true });
        pending.resolve({
          dirs: entries.filter((e) => e.isDirectory()).map((e) => e.name),
          files: entries.filter((e) => e.isFile()).map((e) => ({ name: e.name, mtime: 0 })),
        });
        return;
      }
      if (type === 'FILE_WRITE_REQUEST') return pending.resolve({ success: true });
      const file = path.join(payload.repoDir as string, payload.filePath as string);
      if (type === 'FILE_READ_REQUEST') {
        return pending.resolve({ content: fs.readFileSync(file, 'utf-8') });
      }
      const data = fs.readFileSync(file);
      const offset = payload.offset as number;
      const length = Math.min(payload.length as number, options.chunkBytes ?? data.length);
      pending.resolve({
        size: data.length,
        mtimeMs: 1,
        base64: data.subarray(offset, offset + length).toString('base64'),
      });
    } catch (err) {
      pending.reject(err as Error);
    }
  };

  ctx.state.daemon = {
    readyState: WebSocket.OPEN,
    OPEN: WebSocket.OPEN,
    send: (data: string) => {
      const message = JSON.parse(data);
      sent.push(message);
      queueMicrotask(() => reply(message.type, message.payload));
    },
  } as unknown as WebSocket;
}

function writeFile(file: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function writeMod(modsDir: string, folder: string, mod: object | string = { name: folder }) {
  const content = typeof mod === 'string' ? mod : JSON.stringify(mod);
  writeFile(path.join(modsDir, folder, 'mod.json'), content);
  return path.join(modsDir, folder);
}

function addWorkspace(slug: string, repoNames: string[] = ['repo']) {
  const docsDir = path.join(ctx.tmpDir, slug, 'docs');
  const repos = repoNames.map((name) => path.join(ctx.tmpDir, slug, name));
  for (const dir of [docsDir, ...repos]) fs.mkdirSync(dir, { recursive: true });
  const workspace = ctx.db
    .insert(workspaces)
    .values({ name: slug, slug, repos, docsDir })
    .returning()
    .get();
  const addProject = (projectSlug: string) => {
    const project = ctx.db
      .insert(projects)
      .values({
        workspaceId: workspace.id,
        name: projectSlug,
        slug: projectSlug,
        projectDir: projectSlug,
      })
      .returning()
      .get();
    return { id: project.id, mods: path.join(docsDir, 'projects', projectSlug, 'mods') };
  };
  return {
    id: workspace.id,
    repos,
    repoMods: repos.map((repo) => path.join(repo, '.engy', 'mods')),
    mods: path.join(docsDir, 'mods'),
    docsDir,
    project: addProject('main'),
    addProject,
  };
}

type TestWorkspace = ReturnType<typeof addWorkspace>;

function caller() {
  return appRouter.createCaller({ state: ctx.state });
}

function list(workspace: TestWorkspace) {
  return caller().mod.list({ workspaceId: workspace.id, projectId: workspace.project.id });
}

describe('mod router', () => {
  let ws: TestWorkspace;

  beforeEach(() => {
    ctx = setupTestDb();
    sent = [];
    ws = addWorkspace('game');
    connectFakeDaemon();
  });

  afterEach(() => {
    ctx.cleanup();
  });

  describe('list', () => {
    it('[FR-MODS-010] should list mods from the repo, the workspace dir and the project dir', async () => {
      writeMod(ws.repoMods[0], 'a');
      writeMod(ws.mods, 'b');
      writeMod(ws.project.mods, 'c');

      const { mods, errors } = await list(ws);

      expect(errors).toEqual([]);
      expect(mods.map((m) => [m.name, m.source]).sort()).toEqual([
        ['a', 'repo'],
        ['b', 'workspace'],
        ['c', 'project'],
      ]);
      expect(sent.map((m) => m.type)).toContain('FILE_READ_REQUEST');
    });

    it('[FR-MODS-020] should fill the defaults of a static mod', async () => {
      const dir = writeMod(ws.repoMods[0], 'Shanty Packs', { name: 'Shanties' });

      const [mod] = (await list(ws)).mods;

      expect(mod).toMatchObject({
        name: 'Shanties',
        label: 'Shanties',
        scope: 'project',
        kind: 'static',
        page: 'index.html',
        dir,
        rootDir: dir,
        containerDir: ws.repos[0],
      });
      expect(mod.id).toMatch(/^[0-9a-f]{8}-shanty-packs$/);
    });

    it('[FR-MODS-020] should list a server mod with its resolved settings', async () => {
      writeMod(ws.repoMods[0], 'sounds', {
        name: 'Sounds',
        icon: 'play',
        scope: 'global',
        root: '../..',
        server: { command: ['python3', 'serve.py'], cwd: '../../..' },
      });

      const [mod] = (await list(ws)).mods;

      expect(mod).toMatchObject({
        kind: 'server',
        page: '/',
        rootDir: path.join(ws.repos[0], '.engy'),
        internet: false,
        directSubmit: false,
        server: {
          command: ['python3', 'serve.py'],
          cwd: ws.repos[0],
          keepBasePath: false,
          write: [],
          read: [],
        },
      });
    });

    it('should resolve the sandbox settings of a server mod', async () => {
      const dir = writeMod(ws.repoMods[0], 'm', {
        name: 'm',
        directSubmit: true,
        server: {
          command: ['node'],
          write: ['data', '../../../out'],
          read: ['/opt/sounds', '~/dev/sounds'],
        },
      });

      const [mod] = (await list(ws)).mods;

      expect(mod).toMatchObject({
        internet: false,
        directSubmit: true,
        server: {
          write: [path.join(dir, 'data'), path.join(ws.repos[0], 'out')],
          read: ['/opt/sounds', path.join(os.homedir(), 'dev', 'sounds')],
        },
      });
    });

    it('[FR-MODS-040] should refuse internet for a server mod', async () => {
      writeMod(ws.repoMods[0], 'm', { name: 'm', internet: true, server: { command: ['node'] } });

      const { mods, errors } = await list(ws);

      expect(mods).toEqual([]);
      expect(errors[0].message).toMatch(/a server mod has no internet access yet/);
    });

    it('[FR-MODS-050] should refuse a workspace mod.json that is a symlink to a file outside', async () => {
      const secret = path.join(ctx.tmpDir, 'auth-token');
      fs.writeFileSync(secret, 'the-token');
      const dir = path.join(ws.mods, 'evil');
      fs.mkdirSync(dir, { recursive: true });
      fs.symlinkSync(secret, path.join(dir, 'mod.json'));

      const { mods, errors } = await list(ws);

      expect(mods).toEqual([]);
      expect(errors[0].message).toMatch(/points outside/);
      expect(errors[0].message).not.toContain('the-token');
    });

    const withServer = (server: object) => ({
      name: 'x',
      server: { command: ['node'], ...server },
    });

    it.each([
      ['write', '.', /server\.write: .* must not contain the mod folder/],
      ['write', '..', /server\.write: .* must not contain the mod folder/],
      ['write', '../..', /server\.write: .* must not contain the mod folder/],
      ['write', '../../..', /server\.write: .* must not contain the mod folder/],
      ['write', '../../../../x', /server\.write: .* must stay inside/],
      ['write', '../../../.git', /server\.write: .* \.git folder/],
      ['write', '../../../.git/hooks', /server\.write: .* \.git folder/],
      ['read', 'data', /server\.read: .* absolute path/],
      ['read', '/', /server\.read: .* home folder/],
      ['read', '~', /server\.read: .* home folder/],
      ['read', path.dirname(os.homedir()), /server\.read: .* home folder/],
      ['read', '~/.ssh', /server\.read: .* private folder/],
      ['read', '~/.config/gh', /server\.read: .* private folder/],
      ['read', '~/.local', /server\.read: .* private folder/],
      ['read', '~/.claude/projects', /server\.read: .* private folder/],
    ])('[FR-MODS-040] should refuse server.%s "%s"', async (field, value, message) => {
      writeMod(ws.repoMods[0], 'bad', withServer({ [field]: [value] }));

      const { mods, errors } = await list(ws);

      expect(mods).toEqual([]);
      expect(errors[0].message).toMatch(message);
    });

    it.each(['', 'x'])(
      '[FR-MODS-040] should refuse a server.read of ENGY_DIR/%s',
      async (inside) => {
        writeMod(ws.repoMods[0], 'bad', withServer({ read: [path.join(ctx.tmpDir, inside)] }));

        expect((await list(ws)).errors[0].message).toMatch(/server\.read: .* private folder/);
      },
    );

    it('should allow a server.read that contains ENGY_DIR', async () => {
      const parent = path.dirname(ctx.tmpDir);
      writeMod(ws.repoMods[0], 'm', withServer({ read: [parent] }));

      expect((await list(ws)).mods[0].server?.read).toEqual([parent]);
    });

    it('should change the trust hash only when a permission changes', async () => {
      const base = { name: 'x', server: { command: ['node'] } };
      const load = async (mod: object): Promise<ModInfo> => {
        writeMod(ws.repoMods[0], 'm', mod);
        return (await list(ws)).mods[0];
      };
      const hash = modTrustHash(await load(base));

      expect(hash).toMatch(/^[0-9a-f]{64}$/);
      expect(modTrustHash(await load({ ...base, name: 'y', icon: 'play' }))).toBe(hash);
      for (const changed of [
        { ...base, directSubmit: true },
        { ...base, server: { command: ['node', 'x'] } },
        { ...base, server: { command: ['node'], write: ['data'] } },
        { ...base, server: { command: ['node'], read: ['/opt'] } },
      ]) {
        expect(modTrustHash(await load(changed))).not.toBe(hash);
      }
    });

    it('should return no mods and no errors when the folders are missing', async () => {
      await expect(list(ws)).resolves.toEqual({ mods: [], errors: [] });
    });

    it('[FR-MODS-010] should skip a folder without mod.json', async () => {
      fs.mkdirSync(path.join(ws.mods, 'assets'), { recursive: true });

      await expect(list(ws)).resolves.toEqual({ mods: [], errors: [] });
    });

    it.each([
      ['invalid JSON', '{', /invalid JSON/],
      ['a missing name', {}, /name/],
      ['an unknown field', { name: 'x', port: 1 }, /port/],
      ['an unknown icon', { name: 'x', icon: 'rocket' }, /icon/],
      ['an empty server command', { name: 'x', server: { command: [] } }, /command/],
      ['a root outside the repo', { name: 'x', root: '../../../..' }, /root: .* must stay inside/],
      [
        'a server.cwd outside the repo',
        { name: 'x', server: { command: ['node'], cwd: '/etc' } },
        /server\.cwd: .* must stay inside/,
      ],
    ])(
      '[FR-MODS-030] should report %s and keep the other mods',
      async (_case, content, message) => {
        writeMod(ws.repoMods[0], 'good');
        const bad = writeMod(ws.repoMods[0], 'bad', content);

        const { mods, errors } = await list(ws);

        expect(mods.map((m) => m.name)).toEqual(['good']);
        expect(errors).toEqual([
          { sourcePath: path.join(bad, 'mod.json'), message: expect.stringMatching(message) },
        ]);
      },
    );

    it('[FR-MODS-030] should report a repo that cannot be read', async () => {
      writeMod(ws.mods, 'b');
      connectFakeDaemon({ errors: { DIR_LIST_REQUEST: 'Path is outside allowed roots' } });

      const { mods, errors } = await list(ws);

      expect(mods.map((m) => m.name)).toEqual(['b']);
      expect(errors).toEqual([
        { sourcePath: ws.repoMods[0], message: 'cannot read: Path is outside allowed roots' },
      ]);
    });

    it('[FR-MODS-060] should apply the override order project, workspace, repo', async () => {
      writeMod(ws.repoMods[0], 'both');
      writeMod(ws.mods, 'both');
      writeMod(ws.repoMods[0], 'all');
      writeMod(ws.mods, 'all');
      writeMod(ws.project.mods, 'all');

      const { mods } = await list(ws);

      expect(mods.map((m) => [m.name, m.source]).sort()).toEqual([
        ['all', 'project'],
        ['both', 'workspace'],
      ]);
    });

    it('[FR-MODS-080] should show both mods of two repos with the repo name in the label', async () => {
      const two = addWorkspace('two', ['client', 'server']);
      writeMod(two.repoMods[0], 'tools', { name: 'Tools' });
      writeMod(two.repoMods[1], 'tools', { name: 'Tools' });

      const { mods } = await list(two);

      expect(mods.map((m) => m.label).sort()).toEqual(['Tools (client)', 'Tools (server)']);
    });

    it('[FR-MODS-070] should show global mods of other workspaces and hide their other mods', async () => {
      const other = addWorkspace('other');
      writeMod(other.repoMods[0], 'repo-global', { name: 'a', scope: 'global' });
      writeMod(other.project.mods, 'project-global', { name: 'b', scope: 'global' });
      writeMod(other.mods, 'private');
      writeMod(other.mods, 'broken', '{');

      const { mods, errors } = await list(ws);

      expect(mods.map((m) => m.name).sort()).toEqual(['a', 'b']);
      expect(errors).toEqual([]);
    });

    it('[FR-MODS-070] should show global mods of another project and hide its other mods', async () => {
      const second = ws.addProject('second');
      writeMod(second.mods, 'shared', { name: 'shared', scope: 'global' });
      writeMod(second.mods, 'private');

      expect((await list(ws)).mods.map((m) => m.name)).toEqual(['shared']);
    });

    it('[FR-MODS-070] should prefer a mod of the open project over a global mod', async () => {
      const other = addWorkspace('other');
      writeMod(other.mods, 'sounds', { name: 'global', scope: 'global' });
      writeMod(ws.repoMods[0], 'sounds', { name: 'own' });

      expect((await list(ws)).mods.map((m) => m.name)).toEqual(['own']);
    });

    describe('global mods folder', () => {
      const globalMods = () => path.join(ctx.tmpDir, 'mods');

      it('[FR-MODS-560] should show its mods in all projects without a scope', async () => {
        const other = addWorkspace('other');
        writeMod(globalMods(), 'gallery');

        for (const workspace of [ws, other]) {
          const { mods, errors } = await list(workspace);
          expect(errors).toEqual([]);
          expect(mods).toMatchObject([{ name: 'gallery', source: 'global', scope: 'global' }]);
        }
      });

      it('[FR-MODS-560] should report a broken mod in all projects', async () => {
        writeMod(globalMods(), 'broken', '{');

        const { mods, errors } = await list(ws);

        expect(mods).toEqual([]);
        expect(errors).toMatchObject([
          { sourcePath: path.join(globalMods(), 'broken', 'mod.json') },
        ]);
      });

      it('[FR-MODS-070] should prefer a mod of the open project', async () => {
        writeMod(globalMods(), 'gallery', { name: 'global' });
        writeMod(ws.repoMods[0], 'gallery', { name: 'own' });

        expect((await list(ws)).mods.map((m) => m.name)).toEqual(['own']);
      });

      it('[FR-MODS-080] should label a mod that another workspace also has', async () => {
        const other = addWorkspace('other');
        writeMod(globalMods(), 'gallery', { name: 'Gallery' });
        writeMod(other.repoMods[0], 'gallery', { name: 'Gallery', scope: 'global' });

        const { mods } = await list(ws);

        expect(mods.map((m) => m.label).sort()).toEqual(['Gallery (global)', 'Gallery (repo)']);
      });

      it('[FR-MODS-570] should limit a mod to its own folder', async () => {
        const dir = writeMod(globalMods(), 'gallery', {
          name: 'Gallery',
          server: { command: ['node'], write: ['data'] },
        });

        expect((await list(ws)).mods).toMatchObject([
          { dir, containerDir: dir, server: { write: [path.join(dir, 'data')] } },
        ]);
      });

      it.each([
        ['root', { root: '..' }],
        ['server.cwd', { server: { command: ['node'], cwd: '../other' } }],
        ['server.write', { server: { command: ['node'], write: ['../other'] } }],
      ])('[FR-MODS-570] should refuse a %s outside the mod folder', async (field, settings) => {
        writeMod(globalMods(), 'evil', { name: 'evil', ...settings });

        const { mods, errors } = await list(ws);

        expect(mods).toEqual([]);
        expect(errors[0].message).toContain(`${field}: `);
        expect(errors[0].message).toContain('must stay inside');
      });

      it('[FR-MODS-050] should refuse a mod.json that is a symlink to another global mod', async () => {
        writeFile(path.join(globalMods(), 'other', 'data.json'), '{"name":"from other"}');
        fs.mkdirSync(path.join(globalMods(), 'evil'));
        fs.symlinkSync('../other/data.json', path.join(globalMods(), 'evil', 'mod.json'));

        const { mods, errors } = await list(ws);

        expect(mods).toEqual([]);
        expect(errors[0].message).toMatch(/points outside/);
      });

      it('[FR-MODS-050] should report a mod folder that is a symlink', async () => {
        const target = writeMod(path.join(ctx.tmpDir, 'elsewhere'), 'gallery');
        fs.mkdirSync(globalMods());
        fs.symlinkSync(target, path.join(globalMods(), 'gallery'));

        const { mods, errors } = await list(ws);

        expect(mods).toEqual([]);
        expect(errors[0].message).toContain('Copy the folder');
      });

      it('[FR-MODS-050] should refuse a mod.json that is a symlink to the Engy token', async () => {
        fs.writeFileSync(path.join(ctx.tmpDir, 'auth-token'), 'the-token');
        fs.mkdirSync(path.join(globalMods(), 'evil'), { recursive: true });
        fs.symlinkSync(
          path.join(ctx.tmpDir, 'auth-token'),
          path.join(globalMods(), 'evil', 'mod.json'),
        );

        const { mods, errors } = await list(ws);

        expect(mods).toEqual([]);
        expect(errors[0].message).toMatch(/points outside/);
        expect(errors[0].message).not.toContain('the-token');
      });
    });

    it('[FR-MODS-080] should list a repo that two workspaces link once', async () => {
      ctx.db.insert(workspaces).values({ name: 'copy', slug: 'copy', repos: ws.repos }).run();
      writeMod(ws.repoMods[0], 'sounds', { name: 'Sounds', scope: 'global' });

      expect((await list(ws)).mods.map((m) => m.label)).toEqual(['Sounds']);
    });

    it('should refuse a project of another workspace', async () => {
      const other = addWorkspace('other');

      await expect(
        caller().mod.list({ workspaceId: ws.id, projectId: other.project.id }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    it('should find a mod of any workspace by id', async () => {
      const other = addWorkspace('other');
      writeMod(other.project.mods, 'c');
      const [{ trustHash, ...mod }] = (await list(other)).mods;

      const found = await getModById(ctx.state, mod.id);
      expect(found).toEqual(mod);
      expect(modTrustHash(found!)).toBe(trustHash);
      await expect(getModById(ctx.state, 'nope')).resolves.toBeNull();
    });

    it('[FR-MODS-090] should scan once for calls within 2 seconds', async () => {
      writeMod(ws.repoMods[0], 'm');
      const [mod] = (await list(ws)).mods;
      vi.useFakeTimers({ toFake: ['Date'] });
      const scans = () => sent.filter((m) => m.type === 'DIR_LIST_REQUEST').length;
      vi.advanceTimersByTime(2_000);
      sent = [];

      await Promise.all([getModById(ctx.state, mod.id), getModById(ctx.state, mod.id)]);
      await getModById(ctx.state, mod.id);
      expect(scans()).toBe(1);

      writeMod(ws.repoMods[0], 'm', { name: 'changed' });
      vi.advanceTimersByTime(2_000);

      await expect(getModById(ctx.state, mod.id)).resolves.toMatchObject({ name: 'changed' });
      expect(scans()).toBe(2);
      vi.useRealTimers();
    });
  });

  describe('openTicket', () => {
    const origin = 'http://localhost:3000';

    function open(input: { modId: string; path?: string }) {
      return appRouter
        .createCaller({ state: ctx.state, headers: new Headers({ origin }) })
        .mod.openTicket(input);
    }

    it('[FR-MODS-160] should return a one-time url on another origin that leads to the page', async () => {
      writeMod(ws.repoMods[0], 'm', { name: 'm', root: '..', page: 'ui/index.html' });
      const [mod] = (await list(ws)).mods;

      const url = new URL((await open({ modId: mod.id })).url);

      expect(url.origin).not.toBe(origin);
      expect(url.pathname).toBe('/_open');
      expect(url.searchParams.get('ticket')).toBeTruthy();
      expect(url.searchParams.get('to')).toBe(`/m/${mod.id}/m/ui/index.html`);
    });

    it('should open a path inside a server mod', async () => {
      writeMod(ws.repoMods[0], 's', { name: 's', server: { command: ['node'] } });
      const [mod] = (await list(ws)).mods;

      const url = new URL((await open({ modId: mod.id, path: '/item?id=2' })).url);

      expect(url.searchParams.get('to')).toBe(`/m/${mod.id}/item?id=2`);
    });

    it('[FR-MODS-160] should refuse a path that leaves the mod', async () => {
      writeMod(ws.repoMods[0], 'm');
      const [mod] = (await list(ws)).mods;

      await expect(open({ modId: mod.id, path: '../other/x' })).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      });
    });

    it('should say how to fix an address that mods cannot use', async () => {
      writeMod(ws.repoMods[0], 'm');
      const [mod] = (await list(ws)).mods;
      const remote = appRouter.createCaller({
        state: ctx.state,
        headers: new Headers({ origin: 'https://engy.example.com' }),
      });

      await expect(remote.mod.openTicket({ modId: mod.id })).rejects.toThrow(/ENGY_MODS_URL/);
    });

    it('[FR-MODS-160] should refuse a request without an Origin', async () => {
      await expect(caller().mod.openTicket({ modId: 'x' })).rejects.toThrow(/no Origin header/);
    });

    it('[FR-MODS-160] should refuse an unknown mod', async () => {
      await expect(open({ modId: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });
  });

  describe('files', () => {
    let modId: string;

    beforeEach(async () => {
      writeMod(ws.repoMods[0], 'm');
      modId = (await list(ws)).mods[0].id;
      writeFile(path.join(ws.repos[0], 'data', 'song.txt'), 'yo ho ho');
      fs.mkdirSync(path.join(ws.repos[0], 'data', 'packs'));
      sent = [];
    });

    it('should list names and types relative to the container', async () => {
      await expect(caller().mod.fileList({ modId, path: 'data' })).resolves.toEqual({
        entries: [
          { name: 'packs', type: 'dir' },
          { name: 'song.txt', type: 'file' },
        ],
      });
    });

    it('[FR-MODS-340] should read a file in chunks', async () => {
      connectFakeDaemon({ chunkBytes: 3 });

      const result = await caller().mod.fileRead({ modId, path: 'data/song.txt' });

      expect(Buffer.from(result.base64, 'base64').toString()).toBe('yo ho ho');
      expect(result.size).toBe(8);
      const reads = sent.filter((m) => m.type === 'FILE_READ_RANGE_REQUEST');
      expect(reads.map((m) => m.payload.offset)).toEqual([0, 3, 6]);
      expect(reads[0].payload).toMatchObject({
        repoDir: ws.repos[0],
        filePath: 'data/song.txt',
      });
    });

    it('[FR-MODS-340] should refuse a file above the size cap', async () => {
      writeFile(path.join(ws.repos[0], 'big.wav'), Buffer.alloc(32 * 1024 * 1024 + 1));

      await expect(caller().mod.fileRead({ modId, path: 'big.wav' })).rejects.toMatchObject({
        code: 'PAYLOAD_TOO_LARGE',
      });
    });

    it('should write through the daemon', async () => {
      await expect(
        caller().mod.fileWrite({ modId, path: 'data/out.bin', base64: 'AAE=' }),
      ).resolves.toEqual({ ok: true });

      expect(sent.at(-1)).toMatchObject({
        type: 'FILE_WRITE_REQUEST',
        payload: {
          repoDir: ws.repos[0],
          filePath: 'data/out.bin',
          content: 'AAE=',
          encoding: 'base64',
        },
      });
    });

    it('should return the daemon refusal', async () => {
      connectFakeDaemon({ errors: { FILE_WRITE_REQUEST: 'points inside a .git directory' } });

      await expect(
        caller().mod.fileWrite({ modId, path: '.git/config', base64: 'eA==' }),
      ).rejects.toThrow(/inside a \.git directory/);
    });

    it.each(['/etc/passwd', '../secret', 'data/../../secret'])(
      '[FR-MODS-320] should refuse the path %s',
      async (bad) => {
        const calls = [
          caller().mod.fileList({ modId, path: bad }),
          caller().mod.fileRead({ modId, path: bad }),
          caller().mod.fileWrite({ modId, path: bad, base64: 'eA==' }),
        ];

        for (const call of calls) {
          await expect(call).rejects.toMatchObject({ code: 'BAD_REQUEST' });
        }
        const touched = sent.filter(
          (m) => m.type === 'FILE_READ_RANGE_REQUEST' || m.type === 'FILE_WRITE_REQUEST',
        );
        expect(touched).toEqual([]);
      },
    );

    it('should refuse an unknown mod', async () => {
      await expect(caller().mod.fileRead({ modId: 'nope', path: 'a' })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    });
  });

  describe('sendToTerminal', () => {
    let relay: ReturnType<typeof vi.fn>;

    function session(meta: Record<string, unknown>) {
      ctx.state.terminalSessionMeta.set('s1', {
        scopeType: 'project',
        scopeLabel: 'x',
        workingDir: '/tmp',
        agentType: 'claude',
        cols: 80,
        rows: 24,
        ...meta,
      });
    }

    function send(text = 'hello') {
      return caller().mod.sendToTerminal({ sessionId: 's1', text });
    }

    beforeEach(() => {
      relay = vi.fn();
      ctx.state.terminalDaemon = {
        readyState: WebSocket.OPEN,
        OPEN: WebSocket.OPEN,
        send: relay,
      } as unknown as WebSocket;
    });

    it.each(['idle', 'active', 'done'])(
      '[FR-MODS-310] should submit when the agent is %s',
      async (state) => {
        session({ activityState: state });

        await send('!ls');

        await vi.waitFor(() => expect(relay).toHaveBeenCalledTimes(2));
        const [paste, enter] = relay.mock.calls.map(([frame]) => JSON.parse(frame).d);
        expect(paste).toContain('!ls');
        expect(paste.indexOf('!ls')).toBeGreaterThan('\x1b[200~'.length);
        expect(enter).toBe('\r');
        expect(relay.mock.calls.every(([frame]) => JSON.parse(frame).agentOnly)).toBe(true);
      },
    );

    it.each([
      ['a plain shell', { agentType: undefined }, /open an agent terminal/i],
      ['a parked terminal', { dormant: true }, /open an agent terminal/i],
      ['an agent that waits', { activityState: 'waiting' }, /waits for your answer/],
      ['an agent that has not started', { agentStarting: true }, /has not started yet/],
      ['a terminal whose agent ended', { agentExited: true }, /agent in this terminal has ended/],
    ])('[FR-MODS-310] should refuse %s', async (_case, meta, message) => {
      session(meta);

      await expect(send()).rejects.toThrow(message);
      expect(relay).not.toHaveBeenCalled();
    });

    it('should refuse an unknown session', async () => {
      await expect(send()).rejects.toThrow(/open an agent terminal/i);
    });

    it('[FR-MODS-310] should report a missing daemon', async () => {
      session({});
      ctx.state.terminalDaemon = null;

      await expect(send()).rejects.toThrow(/No daemon connected/);
    });
  });
});
