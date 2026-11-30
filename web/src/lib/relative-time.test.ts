import { describe, expect, it } from 'vitest';
import { formatRelativeTime } from './relative-time';

describe('formatRelativeTime', () => {
  const now = new Date(2026, 10, 29, 12, 0).getTime();
  const ago = (ms: number) => new Date(now - ms).toISOString();

  it('should return "just now" for very recent timestamps', () => {
    expect(formatRelativeTime(ago(30_000), now)).toBe('just now');
  });

  it('should return minutes for timestamps within an hour', () => {
    expect(formatRelativeTime(ago(5 * 60_000), now)).toBe('5m ago');
  });

  it('should return hours for timestamps within a day', () => {
    expect(formatRelativeTime(ago(2 * 3_600_000), now)).toBe('2h ago');
  });

  it('should return days for timestamps older than a day', () => {
    expect(formatRelativeTime(ago(3 * 86_400_000), now)).toBe('3d ago');
  });

  it('[FR-TERMINAL-2050] should take an epoch time, as a board card gives', () => {
    expect(formatRelativeTime(now - 5 * 60_000, now)).toBe('5m ago');
  });

  it('should say "just now" for a time a little after the given now', () => {
    expect(formatRelativeTime(now + 1_000, now)).toBe('just now');
  });
});
