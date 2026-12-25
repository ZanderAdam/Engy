'use client';

import { useEffect, useRef, useState } from 'react';
import { RiFileList2Line, RiPlayLine, RiStopLine } from '@remixicon/react';
import { Button } from '@/components/ui/button';
import { trpc } from '@/lib/trpc';
import { ModBar } from './mod-bar';
import { ModFrame } from './mod-frame';
import { ModLog, ModServerPanel } from './mod-server-panel';
import { autoStartDecision } from './server-status';
import { useModServer } from './use-mod-server';
import { useModTarget } from './use-mod-target';
import type { ModProjectContext } from './use-mod-bridge';
import type { ModInfo } from './types';

interface ModViewProps extends ModProjectContext {
  mod: ModInfo;
  path?: string;
}

export function ModView({ mod, path, workspace, project }: ModViewProps) {
  const [loadCount, setLoadCount] = useState(0);
  const [showLog, setShowLog] = useState(false);
  const terminal = useModTarget(workspace.slug, project.slug);
  const isServer = mod.kind === 'server';
  const serverState = useModServer(mod, isServer);
  const { server, fetchedAfterMount, starting, start, autoStart, stop } = serverState;
  const running = server?.status === 'running';

  const openedRef = useRef(false);
  useEffect(() => {
    if (openedRef.current) return;
    const decision = autoStartDecision(server, fetchedAfterMount);
    if (decision === 'wait') return;
    openedRef.current = true;
    if (decision === 'start') autoStart();
  }, [server, fetchedAfterMount, autoStart]);

  // The Start button must show the current mod.json, not a cached list.
  const utils = trpc.useUtils();
  const needsStart = isServer && server !== undefined && !running;
  useEffect(() => {
    if (needsStart) void utils.mod.list.invalidate();
  }, [needsStart, utils]);

  const frame = (
    <ModFrame
      mod={mod}
      path={path}
      loadCount={loadCount}
      terminal={terminal}
      workspace={workspace}
      project={project}
    />
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ModBar
        name={mod.label}
        target={terminal.target}
        onReload={() => setLoadCount((count) => count + 1)}
      >
        {isServer && server && (
          <>
            <span className="shrink-0 text-muted-foreground">
              {starting ? 'starting' : server.status}
            </span>
            {running || starting ? (
              <Button variant="ghost" size="icon-sm" onClick={stop} aria-label="Stop" title="Stop">
                <RiStopLine className="size-3.5" />
              </Button>
            ) : (
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={start}
                aria-label="Start server"
                title="Start server"
              >
                <RiPlayLine className="size-3.5" />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              aria-pressed={showLog}
              onClick={() => setShowLog((shown) => !shown)}
              aria-label="Logs"
              title="Logs"
            >
              <RiFileList2Line className="size-3.5" />
            </Button>
          </>
        )}
      </ModBar>
      {server && serverState.error && (
        <p
          role="alert"
          className="border-b border-border px-2 py-1 text-xs break-all text-destructive"
        >
          {serverState.error}
        </p>
      )}
      {showLog && server && (
        <div className="flex max-h-[50%] min-h-0 flex-col border-b border-border">
          <ModLog lines={server.log} />
        </div>
      )}
      {!isServer || running ? frame : <ModServerPanel mod={mod} state={serverState} />}
    </div>
  );
}
