'use client';

import { useCallback } from 'react';
import { useCloseFilesDrawer } from '@/components/layout/files-drawer-context';
import {
  useVirtualNavigate,
  useVirtualParams,
  useVirtualSearchParams,
} from '@/components/tabs/tab-context';
import { mediaPageHref } from '@/lib/media';

/** `wt` stays in the URL, because it is part of the identity of a project tab. */
function galleryHref(
  target: { workspaceSlug: string; projectSlug?: string; worktree: string | null },
  dir: string,
): string {
  const href = mediaPageHref(target, { dir });
  return target.worktree ? `${href}&${new URLSearchParams({ wt: target.worktree })}` : href;
}

export function joinFolder(rootDir: string, relPath: string): string {
  return relPath ? `${rootDir}/${relPath}` : rootDir;
}

export function useOpenGallery(): (dirPath: string) => void {
  const { workspace, project } = useVirtualParams<{ workspace: string; project?: string }>();
  const worktree = useVirtualSearchParams().get('wt');
  const { push } = useVirtualNavigate();
  const closeFilesDrawer = useCloseFilesDrawer();

  return useCallback(
    (dirPath: string) => {
      closeFilesDrawer();
      push(galleryHref({ workspaceSlug: workspace, projectSlug: project, worktree }, dirPath));
    },
    [push, workspace, project, worktree, closeFilesDrawer],
  );
}
