const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';
// A paste sentinel in the text would end the paste early and deliver the rest
// as raw keystrokes. Stripping only the sentinels is not enough, because a
// one-pass strip of `\x1b[20\x1b[201~1~` leaves a new one. With every control
// character gone, ESC is gone and no sentinel can form.
const CONTROL_CHARS_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;

export function stripControlChars(text: string): string {
  return text.replace(CONTROL_CHARS_RE, '');
}

/**
 * Wrap text the way a real terminal paste arrives, so a program reads it as one
 * pasted block instead of a keystroke stream — line breaks stay line breaks
 * rather than submitting the prompt, and predictive-keyboard composition never
 * enters the picture.
 */
export function toBracketedPaste(text: string): string {
  const body = stripControlChars(text).replace(/\r\n|\n/g, '\r');
  return `${PASTE_START}${body}${PASTE_END}`;
}
