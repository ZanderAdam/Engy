import {
  RiDashboardLine,
  RiGalleryLine,
  RiFileTextLine,
  RiTaskLine,
  RiBrainLine,
  RiBrain2Line,
  RiGitPullRequestLine,
  RiCodeLine,
  RiGitMergeLine,
  RiBarChartBoxLine,
  type RemixiconComponentType,
} from '@remixicon/react';

interface SectionDef {
  label: string;
  segment: string;
  icon: RemixiconComponentType;
  disabled?: boolean;
  hint?: string;
  badge?: 'inbox';
}

export const sections: readonly SectionDef[] = [
  { label: 'Overview', segment: '', icon: RiDashboardLine },
  { label: 'Docs', segment: 'docs', icon: RiFileTextLine },
  { label: 'Tasks', segment: 'tasks', icon: RiTaskLine },
  { label: 'Claude Plans', segment: 'claude-plans', icon: RiBrainLine },
  { label: 'Diffs', segment: 'diffs', icon: RiGitMergeLine },
  { label: 'Code', segment: 'code', icon: RiCodeLine },
  { label: 'Memory', segment: 'memory', icon: RiBrain2Line },
  { label: 'PRs', segment: 'prs', icon: RiGitPullRequestLine, badge: 'inbox' },
  { label: 'Usage', segment: 'usage', icon: RiBarChartBoxLine },
] as const;

/** Not in the menu: a gallery opens from a folder. */
const MEDIA_SECTION: SectionDef = { label: 'Gallery', segment: 'media', icon: RiGalleryLine };

export function activeSection(pathname: string, basePath: string): SectionDef | undefined {
  if (pathname === basePath) return sections[0];
  if (pathname === `${basePath}/media`) return MEDIA_SECTION;
  return sections.find((s) => s.segment && pathname.startsWith(`${basePath}/${s.segment}`));
}

/** `path` belongs to the open mod, and `dir` and `file` to the open gallery.
 * Other sections read the same names, so they do not travel. */
export function projectHref(
  { pathname, basePath, search }: { pathname: string; basePath: string; search: URLSearchParams },
  segment: string,
): string {
  const params = new URLSearchParams(search);
  if (segment.startsWith('mods/') || pathname.startsWith(`${basePath}/mods/`)) {
    params.delete('path');
  }
  if (pathname === `${basePath}/media`) {
    params.delete('dir');
    params.delete('file');
  }
  const base = segment ? `${basePath}/${segment}` : basePath;
  const query = params.toString();
  return query ? `${base}?${query}` : base;
}

export function activeModId(pathname: string, basePath: string): string | undefined {
  const prefix = `${basePath}/mods/`;
  return pathname.startsWith(prefix) ? pathname.slice(prefix.length).split('/')[0] : undefined;
}
