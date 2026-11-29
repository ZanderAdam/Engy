import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  realpathSync,
} from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import {
  assertNoGitSegment,
  checkServerUrlTransport,
  hasGitSegment,
  isInsideOrEqual,
  mkdirGuarded,
  readBytesGuarded,
  readFileGuarded,
  realpathNearest,
  writeFileGuarded,
} from './path-guard.js';

describe('path-guard', () => {
  let tmp: string;

  beforeEach(() => {
    tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'engy-guard-')));
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  describe('realpathNearest', () => {
    it('resolves a symlink in the existing part of the path', async () => {
      const target = path.join(tmp, 'target');
      mkdirSync(target);
      symlinkSync(target, path.join(tmp, 'link'));
      expect(await realpathNearest(path.join(tmp, 'link', 'missing', 'file.txt'))).toBe(
        path.join(target, 'missing', 'file.txt'),
      );
    });

    it('returns the path itself when nothing is a symlink', async () => {
      expect(await realpathNearest(path.join(tmp, 'a', 'b'))).toBe(path.join(tmp, 'a', 'b'));
    });
  });

  describe('isInsideOrEqual', () => {
    it('matches the root and its children but not a sibling with the same prefix', () => {
      expect(isInsideOrEqual('/a/b', '/a/b')).toBe(true);
      expect(isInsideOrEqual('/a/b/c', '/a/b')).toBe(true);
      expect(isInsideOrEqual('/a/bc', '/a/b')).toBe(false);
    });
  });

  describe('.git segments', () => {
    it('detects a .git segment in any case', () => {
      expect(hasGitSegment('/r/.git/hooks/x')).toBe(true);
      expect(hasGitSegment('.GIT/config')).toBe(true);
      expect(hasGitSegment('/r/.github/x')).toBe(false);
      expect(hasGitSegment('/r/a.git/x')).toBe(false);
    });

    it('throws a message that names the path and the fix', () => {
      expect(() => assertNoGitSegment('/r/.git/config', 'filePath')).toThrow(
        /filePath points inside a \.git directory/,
      );
    });
  });

  describe('checkServerUrlTransport', () => {
    it('accepts https, wss and loopback plain text', () => {
      for (const url of [
        'https://engy.example.com',
        'wss://engy.example.com',
        'http://localhost:3000',
        'ws://127.0.0.1:3000',
        'http://[::1]:3000',
      ]) {
        expect(checkServerUrlTransport(url).ok).toBe(true);
      }
    });

    it('rejects plain text to a remote host with a fix hint', () => {
      const result = checkServerUrlTransport('http://203.0.113.7:3000');
      expect(result.ok).toBe(false);
      expect(result.reason).toMatch(/Use https:\/\//);
    });

    it('[FR-WS-530] accepts plain text to an address of this machine', () => {
      const own = Object.values(os.networkInterfaces())
        .flatMap((addresses) => addresses ?? [])
        .find((address) => !address.internal && address.family === 'IPv4');
      if (!own) return;
      expect(checkServerUrlTransport(`http://${own.address}:3000`).ok).toBe(true);
      expect(checkServerUrlTransport(`ws://${own.address}:3000`).ok).toBe(true);
    });
  });

  describe('guarded file operations', () => {
    let root: string;
    let outside: string;
    let check: (real: string) => Promise<void>;

    beforeEach(() => {
      root = path.join(tmp, 'root');
      outside = path.join(tmp, 'outside');
      mkdirSync(root);
      mkdirSync(outside);
      check = async (real) => {
        if (!isInsideOrEqual(real, root)) throw new Error(`outside: ${real}`);
      };
    });

    it('[FR-FILES-510] writes through a temp file and leaves no temp file behind', async () => {
      await writeFileGuarded(path.join(root, 'sub', 'a.txt'), 'hello', check);
      expect(readFileSync(path.join(root, 'sub', 'a.txt'), 'utf-8')).toBe('hello');
      expect(readdirSync(path.join(root, 'sub'))).toEqual(['a.txt']);
    });

    it('[FR-FILES-510] refuses a target symlink that points out of the roots', async () => {
      const victim = path.join(outside, 'bashrc');
      writeFileSync(victim, 'original');
      symlinkSync(victim, path.join(root, 'link.txt'));
      await expect(writeFileGuarded(path.join(root, 'link.txt'), 'new', check)).rejects.toThrow(
        'outside',
      );
      expect(readFileSync(victim, 'utf-8')).toBe('original');
      expect(lstatSync(path.join(root, 'link.txt')).isSymbolicLink()).toBe(true);
    });

    it('[FR-FILES-510] writes through a target symlink that points inside the roots', async () => {
      writeFileSync(path.join(root, 'AGENTS.md'), 'old');
      symlinkSync('AGENTS.md', path.join(root, 'CLAUDE.md'));
      await writeFileGuarded(path.join(root, 'CLAUDE.md'), 'new', check);
      expect(lstatSync(path.join(root, 'CLAUDE.md')).isSymbolicLink()).toBe(true);
      expect(readFileSync(path.join(root, 'AGENTS.md'), 'utf-8')).toBe('new');
      expect(readdirSync(root).sort()).toEqual(['AGENTS.md', 'CLAUDE.md']);
    });

    it('[FR-FILES-510] leaves no temp file when the target is a directory', async () => {
      mkdirSync(path.join(root, 'dir'));
      await expect(writeFileGuarded(path.join(root, 'dir'), 'x', check)).rejects.toThrow();
      expect(readdirSync(root)).toEqual(['dir']);
    });

    it('[FR-FILES-510] keeps the exact mode of an existing file despite umask', async () => {
      const file = path.join(root, 'shared.txt');
      writeFileSync(file, 'a');
      chmodSync(file, 0o664);
      const previous = process.umask(0o022);
      try {
        await writeFileGuarded(file, 'b', check);
      } finally {
        process.umask(previous);
      }
      expect(lstatSync(file).mode & 0o777).toBe(0o664);
    });

    it('[FR-FILES-510] gives two writes in the same millisecond distinct temp files', async () => {
      await Promise.all([
        writeFileGuarded(path.join(root, 'same.txt'), 'one', check),
        writeFileGuarded(path.join(root, 'same.txt'), 'two', check),
      ]);
      expect(readdirSync(root)).toEqual(['same.txt']);
    });

    it.skipIf(process.platform !== 'linux')(
      '[FR-FILES-510] writes into the checked directory when the parent is swapped for a symlink after the check',
      async () => {
        mkdirSync(path.join(root, 'sub'));
        let calls = 0;
        const swapping = async (real: string): Promise<void> => {
          await check(real);
          calls += 1;
          if (calls === 3) {
            renameSync(path.join(root, 'sub'), path.join(root, 'moved'));
            symlinkSync(outside, path.join(root, 'sub'));
          }
        };
        await writeFileGuarded(path.join(root, 'sub', 'x.txt'), 'x', swapping);
        expect(readdirSync(outside)).toEqual([]);
        expect(readFileSync(path.join(root, 'moved', 'x.txt'), 'utf-8')).toBe('x');
      },
    );

    it.skipIf(process.platform !== 'linux')(
      '[FR-FILES-510] creates directories in the checked parent when it is swapped for a symlink after the check',
      async () => {
        mkdirSync(path.join(root, 'sub'));
        let calls = 0;
        const swapping = async (real: string): Promise<void> => {
          await check(real);
          calls += 1;
          if (calls === 2) {
            renameSync(path.join(root, 'sub'), path.join(root, 'moved'));
            symlinkSync(outside, path.join(root, 'sub'));
          }
        };
        await mkdirGuarded(path.join(root, 'sub', 'a', 'b'), swapping);
        expect(readdirSync(outside)).toEqual([]);
        expect(lstatSync(path.join(root, 'moved', 'a', 'b')).isDirectory()).toBe(true);
      },
    );

    it('[FR-FILES-510] refuses a parent directory that is a symlink out of the roots', async () => {
      symlinkSync(outside, path.join(root, 'escape'));
      await expect(
        writeFileGuarded(path.join(root, 'escape', 'x.txt'), 'x', check),
      ).rejects.toThrow('outside');
      expect(existsSync(path.join(outside, 'x.txt'))).toBe(false);
    });

    it('[FR-FILES-510] keeps the mode of an existing file', async () => {
      const file = path.join(root, 'run.sh');
      writeFileSync(file, 'a', { mode: 0o750 });
      await writeFileGuarded(file, 'b', check);
      expect(lstatSync(file).mode & 0o777).toBe(0o750);
    });

    it('[FR-FILES-510] refuses to create a directory behind a symlink out of the roots', async () => {
      symlinkSync(outside, path.join(root, 'escape'));
      await expect(mkdirGuarded(path.join(root, 'escape', 'new'), check)).rejects.toThrow(
        'outside',
      );
      expect(existsSync(path.join(outside, 'new'))).toBe(false);
    });

    it('[FR-FILES-510] creates nested directories inside the roots', async () => {
      await mkdirGuarded(path.join(root, 'a', 'b'), check);
      expect(lstatSync(path.join(root, 'a', 'b')).isDirectory()).toBe(true);
    });

    it('[FR-FILES-520] refuses to read a file whose symlink points out of the roots', async () => {
      writeFileSync(path.join(outside, 'secret'), 'secret');
      symlinkSync(path.join(outside, 'secret'), path.join(root, 'link'));
      await expect(readFileGuarded(path.join(root, 'link'), check)).rejects.toThrow('outside');
    });

    it('[FR-FILES-520] reads a file and its tail inside the roots', async () => {
      writeFileSync(path.join(root, 'f.txt'), 'abcdef');
      expect(await readFileGuarded(path.join(root, 'f.txt'), check)).toBe('abcdef');
      expect(await readFileGuarded(path.join(root, 'f.txt'), check, 3)).toBe('def');
    });

    it('[FR-TERMINAL-1085] returns only the last bytes of a file', async () => {
      writeFileSync(path.join(root, 'log.jsonl'), 'first\nsecond\n');
      expect(await readFileGuarded(path.join(root, 'log.jsonl'), check, 7)).toBe('second\n');
      expect(await readFileGuarded(path.join(root, 'log.jsonl'), check, 1024)).toBe(
        'first\nsecond\n',
      );
    });

    it('[FR-FILES-520] reads bytes inside the roots and refuses a symlink out or an oversize file', async () => {
      writeFileSync(path.join(root, 'img.bin'), Buffer.from([1, 2, 3]));
      expect([...(await readBytesGuarded(path.join(root, 'img.bin'), check, 10))]).toEqual([
        1, 2, 3,
      ]);
      await expect(readBytesGuarded(path.join(root, 'img.bin'), check, 2)).rejects.toThrow(
        'too large',
      );
      writeFileSync(path.join(outside, 'secret.png'), 'secret');
      symlinkSync(path.join(outside, 'secret.png'), path.join(root, 'pic.png'));
      await expect(readBytesGuarded(path.join(root, 'pic.png'), check, 10)).rejects.toThrow(
        'outside',
      );
    });
  });
});
