import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach } from 'vitest';
import { setupTestDb } from '../trpc/test-helpers';
import { getDb, getEngyDir } from '../db/client';
import { workspaces } from '../db/schema';
import { getAllowedRoots, assertWithinAllowedRoots, isInsideAnyRepo } from './path-security';

describe('path security', () => {
  beforeEach(() => {
    setupTestDb();
  });

  describe('allowed roots', () => {
    it('should always include the data directory', () => {
      expect(getAllowedRoots()).toContain(path.resolve(getEngyDir()));
    });

    it('should include the Claude plans directory', () => {
      // The Claude Plans page reads plan markdown the CLI writes to the user's
      // home directory; containment rejected it until this was allowed.
      expect(getAllowedRoots()).toContain(path.join(os.homedir(), '.claude', 'plans'));
    });

    it('should not expose the rest of ~/.claude, which holds credentials', () => {
      const roots = getAllowedRoots();
      expect(roots).not.toContain(path.join(os.homedir(), '.claude'));
      expect(() =>
        assertWithinAllowedRoots(path.join(os.homedir(), '.claude', '.credentials.json')),
      ).toThrow(/outside allowed workspace roots/);
      expect(() =>
        assertWithinAllowedRoots(path.join(os.homedir(), '.claude', 'projects')),
      ).toThrow(/outside allowed workspace roots/);
    });
  });

  describe('containment checks', () => {
    it('should accept a path nested inside an allowed root', () => {
      expect(() =>
        assertWithinAllowedRoots(path.join(os.homedir(), '.claude', 'plans', 'some-plan.md')),
      ).not.toThrow();
      expect(() => assertWithinAllowedRoots(path.join(getEngyDir(), 'engy.db'))).not.toThrow();
    });

    it('should accept an allowed root itself', () => {
      expect(() => assertWithinAllowedRoots(getEngyDir())).not.toThrow();
    });

    it('should reject an unrelated absolute path', () => {
      expect(() => assertWithinAllowedRoots('/etc/passwd')).toThrow(
        /outside allowed workspace roots/,
      );
    });

    it('should reject a traversal that escapes an allowed root', () => {
      expect(() => assertWithinAllowedRoots(path.join(getEngyDir(), '..', '..', 'etc'))).toThrow(
        /outside allowed workspace roots/,
      );
    });

    it('should not treat a sibling with a shared prefix as contained', () => {
      // `${engyDir}-evil` starts with the root string but is not inside it.
      expect(() => assertWithinAllowedRoots(`${path.resolve(getEngyDir())}-evil`)).toThrow(
        /outside allowed workspace roots/,
      );
    });
  });

  describe('symlink escapes', () => {
    let root: string;
    let outside: string;

    beforeEach(() => {
      // A real allowed root to plant symlinks inside of.
      // realpathSync at creation: on macOS os.tmpdir() is itself behind a
      // symlink (/var -> /private/var), so an un-resolved temp root makes the
      // lexical and resolved forms differ for reasons that have nothing to do
      // with the symlink under test — which would make these pass vacuously.
      root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'engy-root-')));
      outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'engy-outside-')));
      getDb()
        .insert(workspaces)
        .values({ name: 'WS', slug: 'ws', repos: [root] })
        .run();
    });

    it('should reject a symlink inside a root that points outside it', () => {
      fs.symlinkSync(outside, path.join(root, 'link'));
      // Lexically this looks contained; only resolving the link reveals it isn't.
      expect(() => assertWithinAllowedRoots(path.join(root, 'link', 'secret.txt'))).toThrow(
        /outside allowed workspace roots/,
      );
    });

    it('should reject a not-yet-existing path several levels below an escaping symlink', () => {
      // Regression: resolving only ONE level up gave up here (the parent does
      // not exist either) and fell back to the unresolved lexical path, which
      // still looked contained. The walk must continue to the nearest real
      // ancestor — the symlink itself.
      fs.symlinkSync(outside, path.join(root, 'link'));
      expect(() =>
        assertWithinAllowedRoots(path.join(root, 'link', 'newdir', 'newfile.txt')),
      ).toThrow(/outside allowed workspace roots/);
    });

    it('should accept a not-yet-existing file in a real directory inside a root', () => {
      // The fallback must not over-reject: creating new files is normal.
      fs.mkdirSync(path.join(root, 'sub'));
      expect(() =>
        assertWithinAllowedRoots(path.join(root, 'sub', 'deeper', 'new.txt')),
      ).not.toThrow();
    });

    it('should accept a symlink that points to another location inside the same root', () => {
      fs.mkdirSync(path.join(root, 'real'));
      fs.symlinkSync(path.join(root, 'real'), path.join(root, 'alias'));
      expect(() => assertWithinAllowedRoots(path.join(root, 'alias', 'file.txt'))).not.toThrow();
    });

    it('should resolve a symlinked ROOT, not just the candidate', () => {
      // The root registered in the DB is itself a symlink, and the candidate is
      // named through its real path. Only resolving the root side makes these
      // compare equal — asserting on a candidate under the already-real `root`
      // would pass even if root-side resolution were deleted.
      const alias = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'engy-alias-')), 'link');
      fs.symlinkSync(root, alias);
      getDb()
        .insert(workspaces)
        .values({ name: 'Alias', slug: 'alias', repos: [alias] })
        .run();

      expect(isInsideAnyRepo(path.join(root, 'f.txt'), [alias])).toBe(true);
      expect(() => assertWithinAllowedRoots(path.join(root, 'f.txt'))).not.toThrow();
    });
  });

  describe('isInsideAnyRepo', () => {
    it('should follow symlinks rather than compare lexically', () => {
      const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'engy-repo-')));
      const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'engy-out-')));
      fs.symlinkSync(outside, path.join(root, 'link'));

      expect(isInsideAnyRepo(path.join(root, 'sub'), [root])).toBe(true);
      expect(isInsideAnyRepo(path.join(root, 'link', 'x'), [root])).toBe(false);
      expect(isInsideAnyRepo(outside, [root])).toBe(false);
    });

    it('should return false when no repos are registered', () => {
      expect(isInsideAnyRepo('/anywhere', [])).toBe(false);
    });
  });
});
