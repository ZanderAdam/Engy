import { describe, it, expect } from 'vitest';
import { activeModId, projectHref } from './sections';

const basePath = '/w/ws/projects/game';
const search = new URLSearchParams('wt=feat&path=a.md');

describe('project links', () => {
  it('[FR-MODS-120] should not carry the path of another page into a mod', () => {
    const href = projectHref({ pathname: `${basePath}/memory`, basePath, search }, 'mods/x');

    expect(href).toBe(`${basePath}/mods/x?wt=feat`);
  });

  it('[FR-MODS-120] should drop the mod path when leaving a mod', () => {
    const href = projectHref({ pathname: `${basePath}/mods/x`, basePath, search }, 'docs');

    expect(href).toBe(`${basePath}/docs?wt=feat`);
  });

  it('should keep the path between sections', () => {
    const href = projectHref({ pathname: `${basePath}/docs`, basePath, search }, '');

    expect(href).toBe(`${basePath}?wt=feat&path=a.md`);
  });

  it('should read the open mod from the URL', () => {
    expect(activeModId(`${basePath}/mods/x`, basePath)).toBe('x');
    expect(activeModId(`${basePath}/docs`, basePath)).toBeUndefined();
  });
});

describe('links from the gallery', () => {
  it('should not carry the gallery folder and file to a section', () => {
    const href = projectHref(
      {
        pathname: `${basePath}/media`,
        basePath,
        search: new URLSearchParams('wt=feat&dir=%2Frepo&file=a.png'),
      },
      'docs',
    );

    expect(href).toBe(`${basePath}/docs?wt=feat`);
  });
});
