import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ModServerPanel } from './mod-server-panel';

type Props = Parameters<typeof ModServerPanel>[0];

function render(server: { changed: boolean }, directSubmit = false) {
  const props = {
    mod: {
      directSubmit,
      server: { command: ['node', 'serve.js'], write: ['/repo/mod/data'], read: ['~/sounds'] },
    },
    state: {
      server: { status: 'stopped', trusted: false, log: [], ...server },
      starting: false,
      start: () => {},
    },
  } as unknown as Props;
  return renderToStaticMarkup(createElement(ModServerPanel, props));
}

describe('mod start screen', () => {
  it('[FR-MODS-380] should show the command and what the server can reach', () => {
    const html = render({ changed: false });

    expect(html).toContain('node serve.js');
    expect(html).toContain('/repo/mod/data');
    expect(html).toContain('~/sounds');
    expect(html).not.toContain('changed');
  });

  it('[FR-MODS-380] should warn only when the mod can submit prompts', () => {
    const warning = 'Can send prompts to an agent without your Enter';

    expect(render({ changed: false }, true)).toContain(warning);
    expect(render({ changed: false })).not.toContain(warning);
  });

  it('[FR-MODS-380] should say that the settings changed since the last start', () => {
    const html = render({ changed: true });

    expect(html).toContain('settings of this mod changed');
  });
});
