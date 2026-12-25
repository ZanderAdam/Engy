import { describe, it, expect } from 'vitest';
import { buildCsp, generateNonce } from './csp';

function directive(csp: string, name: string): string[] {
  const entry = csp.split('; ').find((part) => part.startsWith(`${name} `));
  return entry ? entry.split(' ').slice(1) : [];
}

describe('csp', () => {
  describe('generateNonce', () => {
    it('should return a different value on every call', () => {
      expect(generateNonce()).not.toBe(generateNonce());
    });
  });

  describe('buildCsp', () => {
    it('should allow scripts only from self, the nonce and strict-dynamic in production', () => {
      const scriptSrc = directive(buildCsp('abc123', false), 'script-src');

      expect(scriptSrc).toEqual(["'self'", "'nonce-abc123'", "'strict-dynamic'"]);
    });

    it('should allow unsafe-eval only in development', () => {
      expect(directive(buildCsp('n', true), 'script-src')).toContain("'unsafe-eval'");
      expect(directive(buildCsp('n', false), 'script-src')).not.toContain("'unsafe-eval'");
    });

    it('should never allow inline scripts or an external script host', () => {
      const csp = buildCsp('n', true);

      expect(directive(csp, 'script-src')).not.toContain("'unsafe-inline'");
      expect(csp).not.toContain('jsdelivr');
    });

    it('[FR-MODS-140] should allow frames from the mod host origin only', () => {
      const csp = buildCsp('n', false, 'http://localhost:3001');

      expect(directive(csp, 'frame-src')).toEqual(['http://localhost:3001']);
    });

    it('[FR-MODS-140] should block every frame without a mod host address', () => {
      expect(directive(buildCsp('n', false), 'frame-src')).toEqual(["'none'"]);
    });

    it('should keep the framing, object, base and form restrictions', () => {
      const csp = buildCsp('n', false);

      expect(directive(csp, 'frame-ancestors')).toEqual(["'none'"]);
      expect(directive(csp, 'object-src')).toEqual(["'none'"]);
      expect(directive(csp, 'base-uri')).toEqual(["'self'"]);
      expect(directive(csp, 'form-action')).toEqual(["'self'"]);
      expect(directive(csp, 'connect-src')).toEqual(["'self'"]);
    });
  });
});
