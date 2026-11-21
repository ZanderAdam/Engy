// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './dialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function ControlledDialog() {
  const [open, setOpen] = useState(false);
  return createElement(
    'div',
    null,
    createElement('button', { id: 'opener', onClick: () => setOpen(true) }, 'Open'),
    createElement(
      Dialog,
      { open, onOpenChange: setOpen },
      createElement(
        DialogContent,
        null,
        createElement(DialogTitle, null, 'Title'),
        createElement(DialogDescription, null, 'Description'),
        createElement('input', { id: 'field', autoFocus: true }),
      ),
    ),
  );
}

function MenuOpenedDialog() {
  const [menuOpen, setMenuOpen] = useState(true);
  const [open, setOpen] = useState(false);
  return createElement(
    'div',
    null,
    createElement('button', { id: 'menu-trigger', 'aria-controls': 'menu-1' }, 'More'),
    menuOpen &&
      createElement(
        'div',
        { role: 'menu', id: 'menu-1' },
        createElement(
          'button',
          {
            id: 'menu-item',
            role: 'menuitem',
            onClick: () => {
              setMenuOpen(false);
              setOpen(true);
            },
          },
          'Start',
        ),
      ),
    createElement(
      Dialog,
      { open, onOpenChange: setOpen },
      createElement(
        DialogContent,
        null,
        createElement(DialogTitle, null, 'Title'),
        createElement(DialogDescription, null, 'Description'),
        createElement('input', { autoFocus: true }),
      ),
    ),
  );
}

function pressEscape() {
  act(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

describe('DialogContent', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  describe('when a controlled dialog closes', () => {
    it('should return focus to the element that was focused when it opened', async () => {
      act(() => root.render(createElement(ControlledDialog)));
      const opener = container.querySelector<HTMLButtonElement>('#opener')!;
      opener.focus();
      act(() => opener.click());
      await settle();
      expect(document.activeElement).not.toBe(opener);

      pressEscape();
      await settle();

      expect(document.activeElement).toBe(opener);
    });
  });

  describe('when a dialog opened from a menu item closes', () => {
    it('should return focus to the menu trigger', async () => {
      act(() => root.render(createElement(MenuOpenedDialog)));
      const item = container.querySelector<HTMLButtonElement>('#menu-item')!;
      item.focus();
      act(() => item.click());
      await settle();

      pressEscape();
      await settle();

      expect(document.activeElement).toBe(container.querySelector('#menu-trigger'));
    });
  });
});
