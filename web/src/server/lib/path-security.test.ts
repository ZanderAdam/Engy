import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach } from 'vitest';
import { setupTestDb } from '../trpc/test-helpers';
import { getEngyDir } from '../db/client';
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

  describe('isInsideAnyRepo', () => {
    it('should accept a dir inside a registered repo and reject one outside', () => {
      expect(isInsideAnyRepo('/repo/sub/deep', ['/repo'])).toBe(true);
      expect(isInsideAnyRepo('/repo', ['/repo'])).toBe(true);
      expect(isInsideAnyRepo('/elsewhere', ['/repo'])).toBe(false);
    });

    it('should not treat a sibling sharing a prefix as inside', () => {
      expect(isInsideAnyRepo('/repo-evil', ['/repo'])).toBe(false);
    });

    it('should return false when no repos are registered', () => {
      expect(isInsideAnyRepo('/anywhere', [])).toBe(false);
    });
  });
});
