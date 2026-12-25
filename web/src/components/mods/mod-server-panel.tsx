'use client';

import { Button } from '@/components/ui/button';
import { describeStop, formatCommand } from './server-status';
import type { useModServer } from './use-mod-server';
import type { ModInfo } from './types';

const FAILED_LOG_LINES = 30;

export function ModLog({ lines }: { lines: string[] }) {
  if (lines.length === 0) {
    return <p className="p-3 text-xs text-muted-foreground">No log lines.</p>;
  }
  return (
    <pre className="min-h-0 flex-1 overflow-auto p-3 font-mono text-[11px] whitespace-pre-wrap break-all">
      {lines.join('\n')}
    </pre>
  );
}

function ModAccess({ mod }: { mod: ModInfo }) {
  const rows = [
    ['Can write', mod.server?.write.join('\n') || 'no folders'],
    ['Can also read', mod.server?.read.join('\n') || 'no extra folders'],
  ];
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="font-mono whitespace-pre-wrap break-all">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function headline(server: NonNullable<ReturnType<typeof useModServer>['server']>): string {
  if (server.trusted) return describeStop(server);
  if (server.changed) {
    return 'The settings of this mod changed since you last started it. Read them, then start it again.';
  }
  return 'This mod runs a server. Read what it runs and what it can reach, then start it.';
}

interface ModServerPanelProps {
  mod: ModInfo;
  state: ReturnType<typeof useModServer>;
}

export function ModServerPanel({ mod, state }: ModServerPanelProps) {
  const { server, starting, error, start } = state;
  if (!server) {
    return (
      <p className="p-4 text-xs break-all text-muted-foreground">
        {error ?? 'Loading server state…'}
      </p>
    );
  }
  if (starting) {
    return (
      <>
        <p className="px-4 pt-4 text-sm">Starting the server…</p>
        <ModLog lines={server.log} />
      </>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4">
      <p className="text-sm break-words">{headline(server)}</p>
      <pre className="border border-border p-2 font-mono text-xs whitespace-pre-wrap break-all">
        {formatCommand(mod.server?.command ?? [])}
      </pre>
      <ModAccess mod={mod} />
      {mod.directSubmit && (
        <p className="text-xs text-amber-500">Can send prompts to an agent without your Enter</p>
      )}
      <Button size="sm" className="self-start" onClick={start}>
        Start
      </Button>
      {server.log.length > 0 && <ModLog lines={server.log.slice(-FAILED_LOG_LINES)} />}
    </div>
  );
}
