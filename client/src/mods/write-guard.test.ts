import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { writeModFile } from './write-guard.js';

let root: string;
let container: string;
let modDir: string;
let data: string;

const allowAll = async () => {};

function write(relPath: string, writeDirs?: string[]) {
  const target = path.join(container, relPath);
  return writeModFile(target, 'new', container, { modDir, writeDirs }, allowAll);
}

describe('mod file writes', () => {
  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'engy-mod-write-')));
    container = path.join(root, 'repo');
    modDir = path.join(container, '.engy', 'mods', 'mine');
    data = path.join(container, 'data');
    for (const dir of [modDir, data, path.join(container, '.git'), path.join(root, 'outside')]) {
      await mkdir(dir, { recursive: true });
    }
    await mkdir(path.join(container, '.engy', 'mods', 'other'), { recursive: true });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  describe('static mod', () => {
    it.each(['notes.txt', 'data/new/deep.txt', '.engy/mods/mine/state.json'])(
      'should write %s',
      async (relPath) => {
        await write(relPath);

        expect(await readFile(path.join(container, relPath), 'utf-8')).toBe('new');
      },
    );

    it.each([
      ['.git/config', /\.git/],
      ['.engy/actions.json', /own folder/],
      ['.engy/mods/other/page.js', /own folder/],
      ['.engy/mods/mine/mod.json', /mod\.json/],
      ['data/MOD.JSON', /mod\.json/],
      ['../outside/x', /outside/],
    ])('[FR-MODS-350] should refuse %s', async (relPath, message) => {
      await expect(write(relPath)).rejects.toThrow(message);
    });

    it.each([
      ['out of the container', 'repo/../outside', /outside/],
      ['to another mod', 'repo/.engy/mods/other', /own folder/],
      ['into .git', 'repo/.git', /\.git/],
    ])('[FR-MODS-350] should refuse a folder link %s', async (_name, linkTarget, message) => {
      await symlink(path.join(root, linkTarget), path.join(container, 'link'));

      await expect(write('link/x')).rejects.toThrow(message);
    });

    it('[FR-MODS-350] should refuse a file link to a mod.json', async () => {
      await writeFile(path.join(modDir, 'mod.json'), '{}');
      await symlink(path.join(modDir, 'mod.json'), path.join(data, 'harmless.json'));

      await expect(write('data/harmless.json')).rejects.toThrow('mod.json');
      expect(await readFile(path.join(modDir, 'mod.json'), 'utf-8')).toBe('{}');
    });
  });

  describe('server mod', () => {
    it('[FR-MODS-360] should write inside a server.write folder', async () => {
      await write('data/out.txt', [data]);

      expect(await readFile(path.join(data, 'out.txt'), 'utf-8')).toBe('new');
    });

    it.each(['notes.txt', '.engy/mods/mine/page.js'])(
      'should refuse %s outside server.write',
      async (relPath) => {
        await expect(write(relPath, [data])).rejects.toThrow('server.write');
      },
    );

    it('[FR-MODS-360] should refuse every write when server.write is empty', async () => {
      await expect(write('data/out.txt', [])).rejects.toThrow('server.write');
    });

    it('[FR-MODS-360] should refuse a link that leaves a server.write folder', async () => {
      await symlink(container, path.join(data, 'up'));

      await expect(write('data/up/notes.txt', [data])).rejects.toThrow('server.write');
    });
  });
});
