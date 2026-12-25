'use client';

import { useEffect } from 'react';
import { trpc } from '@/lib/trpc';
import { setModTitles } from './mod-titles';

export function useProjectMods(workspaceId: number, projectId: number) {
  const { data, error, isLoading } = trpc.mod.list.useQuery(
    { workspaceId, projectId },
    { refetchOnWindowFocus: true },
  );
  useEffect(() => {
    if (data) setModTitles(data.mods);
  }, [data]);
  return { mods: data?.mods ?? [], errors: data?.errors ?? [], error, isLoading };
}
