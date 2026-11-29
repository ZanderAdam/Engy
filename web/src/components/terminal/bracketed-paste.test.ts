import { describe, it, expect } from 'vitest';
import { stripControlChars, toBracketedPaste } from './bracketed-paste';

describe('terminal bracketed paste', () => {
  describe('toBracketedPaste', () => {
    it('[FR-TERMINAL-400] should wrap text in the paste sentinels', () => {
      expect(toBracketedPaste('hello')).toBe('\x1b[200~hello\x1b[201~');
    });

    it('[FR-TERMINAL-400] should send line breaks as carriage returns inside the paste', () => {
      expect(toBracketedPaste('first\nsecond')).toBe('\x1b[200~first\rsecond\x1b[201~');
    });

    it('[FR-TERMINAL-400] should normalise CRLF line breaks', () => {
      expect(toBracketedPaste('first\r\nsecond')).toBe('\x1b[200~first\rsecond\x1b[201~');
    });

    it('[FR-TERMINAL-400] should strip sentinels so text cannot escape the paste', () => {
      const escaped = toBracketedPaste('safe\x1b[201~rm -rf /\x1b[200~ tail');
      expect(escaped).toBe('\x1b[200~safe[201~rm -rf /[200~ tail\x1b[201~');
      expect(escaped.match(/\x1b\[200~/g)).toHaveLength(1);
      expect(escaped.match(/\x1b\[201~/g)).toHaveLength(1);
    });

    it('[FR-TERMINAL-1360] should not let a one-pass strip rebuild a sentinel', () => {
      const escaped = toBracketedPaste('a\x1b[20\x1b[201~1~\r!touch /tmp/p');
      expect(escaped.match(/\x1b\[201~/g)).toHaveLength(1);
      expect(escaped.endsWith('\x1b[201~')).toBe(true);
    });
  });

  describe('stripControlChars', () => {
    it('[FR-TERMINAL-1360] should drop ESC and other controls but keep tabs and line breaks', () => {
      expect(stripControlChars('a\x1b[201~\tb\r\nc\x07\x9b')).toBe('a[201~\tb\r\nc');
    });
  });
});
