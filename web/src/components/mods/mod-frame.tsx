'use client';

import { useEffect, useRef } from 'react';
import { PageSkeleton } from '@/components/layout/page-skeleton';
import { Button } from '@/components/ui/button';
import { trpc } from '@/lib/trpc';
import { useModBridge, type ModProjectContext } from './use-mod-bridge';
import type { useModTarget } from './use-mod-target';
import type { ModInfo } from './types';

interface ModFrameProps extends ModProjectContext {
  mod: ModInfo;
  path?: string;
  /** A new value gets a new ticket, which loads the page again. */
  loadCount: number;
  terminal: ReturnType<typeof useModTarget>;
}

export function ModFrame({ mod, path, loadCount, ...context }: ModFrameProps) {
  const { mutate, data, error } = trpc.mod.openTicket.useMutation();

  useEffect(() => {
    mutate({ modId: mod.id, path });
  }, [mutate, mod.id, path, loadCount]);

  if (error) {
    return (
      <div className="flex flex-col items-center gap-2 p-6 text-center">
        <p className="text-sm font-medium">Could not open {mod.label}</p>
        <p className="text-xs break-all text-muted-foreground">{error.message}</p>
        <Button variant="outline" size="sm" onClick={() => mutate({ modId: mod.id, path })}>
          Try again
        </Button>
      </div>
    );
  }
  if (!data) return <PageSkeleton label={`Loading ${mod.label}`} />;
  return <ModIframe key={data.url} url={data.url} mod={mod} {...context} />;
}

function ModIframe(
  props: ModProjectContext & {
    url: string;
    mod: ModInfo;
    terminal: ReturnType<typeof useModTarget>;
  },
) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const { onFrameLoad } = useModBridge({ ...props, frameRef });

  return (
    <iframe
      ref={frameRef}
      src={props.url}
      title={props.mod.label}
      onLoad={onFrameLoad}
      allow="autoplay; clipboard-write; fullscreen"
      sandbox="allow-scripts allow-same-origin allow-forms allow-downloads allow-modals"
      className="min-h-0 w-full flex-1 border-0"
    />
  );
}
