/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { clampWidth, readStoredWidth, resolveMaxWidth, type PanelConfig } from './use-panel-resize';

describe('use-panel-resize', () => {
  describe('clampWidth', () => {
    it('should return the value when within bounds', () => {
      expect(clampWidth(300, 200, 600)).toBe(300);
    });

    it('should clamp to minimum when value is too small', () => {
      expect(clampWidth(100, 200, 600)).toBe(200);
    });

    it('should clamp to maximum when value is too large', () => {
      expect(clampWidth(800, 200, 600)).toBe(600);
    });

    it('should return min when min equals max', () => {
      expect(clampWidth(500, 300, 300)).toBe(300);
    });

    it('should handle exact boundary values', () => {
      expect(clampWidth(200, 200, 600)).toBe(200);
      expect(clampWidth(600, 200, 600)).toBe(600);
    });
  });

  describe('resolveMaxWidth', () => {
    const config: PanelConfig = { defaultWidth: 300, minWidth: 200, maxWidth: 900 };

    it('should return the configured maximum when the container is wide enough', () => {
      expect(resolveMaxWidth(config, 1600)).toBe(900);
    });

    it('should reserve room for the center column on a narrow container', () => {
      expect(resolveMaxWidth(config, 1000)).toBe(680);
    });

    it('should never drop below the configured minimum', () => {
      expect(resolveMaxWidth(config, 400)).toBe(200);
    });

    it('should fall back to the configured maximum before the container is measured', () => {
      expect(resolveMaxWidth(config, 0)).toBe(900);
    });

    it('should subtract the opposite panel from the available budget', () => {
      expect(resolveMaxWidth(config, 1600, 600)).toBe(680);
    });

    it('should ignore a collapsed opposite panel', () => {
      expect(resolveMaxWidth(config, 1600, 0)).toBe(900);
    });

    it('[FR-TERMINAL-2350] should bound an uncapped panel only by the container', () => {
      const uncapped: PanelConfig = { defaultWidth: 480, minWidth: 240 };
      expect(resolveMaxWidth(uncapped, 3000)).toBe(2680);
    });
  });

  describe('readStoredWidth', () => {
    beforeEach(() => {
      localStorage.clear();
    });

    const config: PanelConfig = {
      defaultWidth: 300,
      minWidth: 200,
      maxWidth: 600,
      storageKey: 'test-panel-width',
    };

    it('should return null when no storageKey is configured', () => {
      const noKeyConfig: PanelConfig = { defaultWidth: 300, minWidth: 200, maxWidth: 600 };
      expect(readStoredWidth(noKeyConfig)).toBeNull();
    });

    it('should return null when nothing is stored', () => {
      expect(readStoredWidth(config)).toBeNull();
    });

    it('should return stored width when within bounds', () => {
      localStorage.setItem('test-panel-width', '400');
      expect(readStoredWidth(config)).toBe(400);
    });

    it('should clamp to minimum when stored value is below minimum', () => {
      localStorage.setItem('test-panel-width', '100');
      expect(readStoredWidth(config)).toBe(200);
    });

    it('should clamp to maximum when stored value is above maximum', () => {
      localStorage.setItem('test-panel-width', '800');
      expect(readStoredWidth(config)).toBe(600);
    });

    it('[FR-TERMINAL-2350] should keep a large stored width when the panel has no cap', () => {
      const uncapped: PanelConfig = {
        defaultWidth: 480,
        minWidth: 240,
        storageKey: 'test-panel-width',
      };
      localStorage.setItem('test-panel-width', '2000');
      expect(readStoredWidth(uncapped)).toBe(2000);
    });

    it('should return null when stored value is not a number', () => {
      localStorage.setItem('test-panel-width', 'abc');
      expect(readStoredWidth(config)).toBeNull();
    });

    it('should return null when stored value is empty string', () => {
      localStorage.setItem('test-panel-width', '');
      expect(readStoredWidth(config)).toBeNull();
    });

    it('should accept exact boundary values', () => {
      localStorage.setItem('test-panel-width', '200');
      expect(readStoredWidth(config)).toBe(200);

      localStorage.setItem('test-panel-width', '600');
      expect(readStoredWidth(config)).toBe(600);
    });

    it('should parse integer from float string', () => {
      localStorage.setItem('test-panel-width', '350.7');
      expect(readStoredWidth(config)).toBe(350);
    });
  });
});
