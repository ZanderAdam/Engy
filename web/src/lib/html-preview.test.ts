// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { stampScriptNonce } from './html-preview';

function scriptNonces(html: string): string[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return [...doc.querySelectorAll('script')].map((s) => s.getAttribute('nonce') ?? '');
}

describe('html-preview', () => {
  describe('stampScriptNonce', () => {
    it('[FR-EDITOR-350] should add the nonce to inline and external script tags', () => {
      const html = '<script>run()</script><SCRIPT src="https://cdn.example/lib.js"></SCRIPT>';
      expect(scriptNonces(stampScriptNonce(html, 'abc'))).toEqual(['abc', 'abc']);
    });

    it('[FR-EDITOR-350] should leave a "<script" inside a script string intact', () => {
      const html = '<script>const tag = "<script>";</script>';
      const stamped = stampScriptNonce(html, 'abc');
      expect(stamped).toContain('const tag = "<script>";');
      expect(scriptNonces(stamped)).toEqual(['abc']);
    });

    it('should keep the doctype and the page content', () => {
      const html = '<!DOCTYPE html><html><head><title>R</title></head><body><h1>Hi</h1></body></html>';
      const stamped = stampScriptNonce(html, 'abc');
      expect(stamped.startsWith('<!DOCTYPE html>')).toBe(true);
      expect(stamped).toContain('<title>R</title>');
      expect(stamped).toContain('<h1>Hi</h1>');
    });

    it('should leave tags that only start with "script" untouched', () => {
      const html = '<scripted-element></scripted-element><noscript>x</noscript>';
      expect(scriptNonces(stampScriptNonce(html, 'abc'))).toEqual([]);
    });

    it('should return the html unchanged when there is no nonce', () => {
      const html = '<script>run()</script>';
      expect(stampScriptNonce(html, undefined)).toBe(html);
    });
  });
});
