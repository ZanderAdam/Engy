import type { Terminal } from '@xterm/headless';

const SGR_MOUSE_MODE = 1006;
export const SGR_MOUSE_ON = `\x1b[?${SGR_MOUSE_MODE}h`;

/**
 * The serialize addon restores the mouse tracking mode but not its encoding, so a
 * reattached browser would report the wheel in the default X10 form, which xterm
 * emits through onBinary and the pane never forwards. Codex asks for SGR, so the
 * snapshot must turn it back on.
 */
export function trackSgrMouse(screen: Terminal): () => boolean {
  let enabled = false;
  const update = (params: (number | number[])[], value: boolean) => {
    if (params.includes(SGR_MOUSE_MODE)) enabled = value;
    return false;
  };
  screen.parser.registerCsiHandler({ prefix: '?', final: 'h' }, (params) => update(params, true));
  screen.parser.registerCsiHandler({ prefix: '?', final: 'l' }, (params) => update(params, false));
  return () => enabled;
}
