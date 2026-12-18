import { describe, it, expect } from 'vitest';
import { sanitizeOscTitle, stripStatusGlyph } from './osc-title';

describe('sanitizeOscTitle', () => {
  it('should pass through a plain title', () => {
    expect(sanitizeOscTitle('✳ Fixing tests — engy')).toBe('✳ Fixing tests — engy');
  });

  it('should strip C0 and C1 control characters', () => {
    expect(sanitizeOscTitle('a\x1b[31mb\x07c\x9bd')).toBe('a[31mbcd');
  });

  it('should trim surrounding whitespace', () => {
    expect(sanitizeOscTitle('  title  ')).toBe('title');
  });

  it('should cap overly long titles', () => {
    expect(sanitizeOscTitle('x'.repeat(1000))).toHaveLength(256);
  });

  it('should not split a surrogate pair at the length cap', () => {
    const capped = sanitizeOscTitle('💚'.repeat(300));
    expect(capped.isWellFormed()).toBe(true);
    expect(capped.length).toBeLessThanOrEqual(256);
  });

  it('should return empty string for control-only input', () => {
    expect(sanitizeOscTitle('\x07\x1b')).toBe('');
  });
});

describe('stripStatusGlyph', () => {
  it('[FR-TERMINAL-330] should remove the idle mark and spinner frames in front of a title', () => {
    expect(stripStatusGlyph('✳ Fix the rail')).toBe('Fix the rail');
    expect(stripStatusGlyph('⠂ Fix the rail')).toBe('Fix the rail');
    expect(stripStatusGlyph('✳\uFE0F Fix the rail')).toBe('Fix the rail');
  });

  it('[FR-TERMINAL-330] should leave a title with no status mark unchanged', () => {
    expect(stripStatusGlyph('Fix the rail')).toBe('Fix the rail');
    expect(stripStatusGlyph('aleks@host:~/proj')).toBe('aleks@host:~/proj');
    expect(stripStatusGlyph('✳')).toBe('✳');
  });
});
