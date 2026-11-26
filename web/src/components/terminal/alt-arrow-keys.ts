type ArrowKeyInput = Pick<KeyboardEvent, 'key' | 'altKey' | 'ctrlKey' | 'shiftKey' | 'metaKey'>;

const ESC = '\x1b';

const NON_MAC_SEQUENCES: Record<string, string> = {
  ArrowLeft: `${ESC}[1;5D`,
  ArrowRight: `${ESC}[1;5C`,
  ArrowUp: `${ESC}[1;5A`,
  ArrowDown: `${ESC}[1;5B`,
};

const MAC_SEQUENCES: Record<string, string> = {
  ArrowLeft: `${ESC}b`,
  ArrowRight: `${ESC}f`,
};

/**
 * xterm 6 sends Alt+arrow as its own `ESC[1;3x` code, which shells such as zsh
 * do not bind by default. xterm 5 sent the word-motion codes instead, and this
 * keeps that mapping.
 */
export function altArrowSequence(event: ArrowKeyInput, mac: boolean): string | null {
  if (!event.altKey || event.ctrlKey || event.shiftKey || event.metaKey) return null;
  const sequences = mac ? MAC_SEQUENCES : NON_MAC_SEQUENCES;
  return sequences[event.key] ?? null;
}
