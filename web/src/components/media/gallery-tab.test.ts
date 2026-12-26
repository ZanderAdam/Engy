// @vitest-environment jsdom
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TabContext } from '@/components/tabs/tab-context';
import { GalleryTab } from './gallery-tab';
import { useBottomBarMark } from './media-pane-active';
import { render } from './test-render';

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useSearchParams: () => null,
  useParams: () => ({}),
}));
vi.mock('./use-gallery-data', () => ({
  useMediaList: () => ({ data: { files: [{ path: 'a.png', mtime: 1 }] } }),
}));
vi.mock('./media-gallery', () => ({
  MediaGallery: function Gallery(props: { active: boolean; onOpen: (path: string) => void }) {
    return createElement('input', {
      ...useBottomBarMark(),
      'data-active': props.active,
      onClick: () => props.onOpen('a.png'),
    });
  },
}));
vi.mock('./media-viewer', () => ({
  MediaViewer: ({ media, onBack }: { media: { dir: string; path: string }; onBack: () => void }) =>
    createElement('button', { onClick: onBack }, `${media.dir}/${media.path}`),
}));

const START = '/w/a/docs?file=shots/';
let url: string;
let history: string[];
let view: ReturnType<typeof render>;

const element = ({ active = true, visible = true } = {}) =>
  createElement(
    TabContext.Provider,
    {
      value: {
        tabId: 't',
        virtualPath: url,
        isActive: true,
        pushVirtual: (path) => {
          history.push(url);
          url = path;
        },
        replaceVirtual: (path) => {
          url = path;
        },
        openNewTab: () => 't',
      },
    },
    createElement(GalleryTab, { rootDir: '/repo', folder: 'shots', active, visible }),
  );
const gallery = () => view.container.querySelector('input')!;
const viewer = () => view.container.querySelector('button');
const click = (target: HTMLElement) => {
  act(() => target.click());
  view.rerender(element());
};

beforeEach(() => {
  url = START;
  history = [];
  view = render(element());
});
afterEach(() => view.unmount());

describe('GalleryTab', () => {
  it('[FR-MEDIA-230] should show the opened item and keep the gallery for the way back', () => {
    const before = gallery();

    click(before);
    expect(viewer()?.textContent).toBe('/repo/shots/a.png');
    expect(gallery().dataset.active).toBe('false');

    click(viewer()!);
    expect(viewer()).toBeNull();
    expect(gallery()).toBe(before);
    expect(before.dataset.active).toBe('true');
  });

  it('[FR-MEDIA-230] should close the item with the Back of the browser', () => {
    click(gallery());
    expect(history).toEqual([START]);

    url = history.pop()!;
    view.rerender(element());

    expect(viewer()).toBeNull();
  });

  it('[FR-MEDIA-230] should keep the item while another document tab is open', () => {
    click(gallery());

    url = '/w/a/docs?file=notes.md';
    view.rerender(element({ active: false, visible: false }));
    url = START;
    view.rerender(element());

    expect(viewer()?.textContent).toBe('/repo/shots/a.png');
  });

  it('[FR-MEDIA-200] should leave the keys to the document tab that has the focus', () => {
    view.rerender(element({ active: false }));

    expect(gallery().dataset.active).toBe('false');
  });

  it('[FR-MEDIA-190] should mark its bottom bar only while it is on screen', () => {
    const isMarked = () => gallery().hasAttribute('data-bottom-bar');

    view.rerender(element({ active: false }));
    expect(isMarked()).toBe(true);
    view.rerender(element({ active: false, visible: false }));
    expect(isMarked()).toBe(false);
  });
});
