'use client';

import { useOptionalTab } from '@/components/tabs/tab-context';
import { trpc } from '@/lib/trpc';
import { serverPollMs } from './server-status';
import type { ModInfo } from './types';

export function useModServer({ id: modId, trustHash }: ModInfo, enabled: boolean) {
  const isTabActive = useOptionalTab()?.isActive ?? true;
  const state = trpc.mod.state.useQuery(
    { modId },
    {
      enabled,
      refetchOnMount: 'always',
      refetchInterval: (query) => serverPollMs(query.state.data?.status, isTabActive),
    },
  );
  const utils = trpc.useUtils();
  const refresh = () => {
    void state.refetch();
    void utils.mod.list.invalidate();
  };
  const start = trpc.mod.start.useMutation({ onSettled: refresh });
  const autoStart = trpc.mod.autoStart.useMutation({ onSettled: refresh });
  const stop = trpc.mod.stop.useMutation({ onSettled: refresh });

  return {
    server: state.data,
    fetchedAfterMount: state.isFetchedAfterMount,
    error: (start.error ?? autoStart.error ?? stop.error ?? state.error)?.message,
    starting: start.isPending || autoStart.isPending || state.data?.status === 'starting',
    start: () => start.mutate({ modId, trustHash }),
    autoStart: () => autoStart.mutate({ modId }),
    stop: () => stop.mutate({ modId }),
  };
}
