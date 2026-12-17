'use client';

import { useEffect, useState } from 'react';
import { RiTerminalLine, RiCloseLine, RiPauseLine } from '@remixicon/react';
import type { IDockviewPanelHeaderProps } from 'dockview';
import { cn } from '@/lib/utils';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { CloseTerminalDialog } from './close-terminal-dialog';
import { useCanHover } from '@/hooks/use-can-hover';
import { useTerminalDock } from './terminal-dock-context';
import {
  getTerminalIconStyle,
  isStoppedTerminal,
  type TerminalPanelParams,
  type TerminalTab,
} from './types';
import { resolveTerminalLabel, resolveTerminalName, resolveTerminalStatus } from './terminal-label';
import { useSessionBranch } from './use-session-branch';
import { AttentionBadge } from './attention-badge';
import { canParkTerminal, useParkSession } from './use-park-session';

function stoppedBadgeText(tab: TerminalTab): string | null {
  if (!isStoppedTerminal(tab.status)) return null;
  return tab.status === 'dormant' ? 'parked' : 'exited';
}

function collapseLabel(label: string): string {
  const parts = label.split('/').filter(Boolean);
  if (parts.length <= 2) return label;
  return `/${parts[0]}/.../${parts[parts.length - 1]}`;
}

export function TerminalDockTab({ api, params }: IDockviewPanelHeaderProps<TerminalPanelParams>) {
  const [tab, setTab] = useState<TerminalTab>(params.tab);
  const [isEditing, setIsEditing] = useState(false);
  const [editStartLabel, setEditStartLabel] = useState('');
  const [confirmCloseOpen, setConfirmCloseOpen] = useState(false);
  const { renameTerminal } = useTerminalDock();
  const canHover = useCanHover();
  const parkSession = useParkSession();

  useEffect(() => {
    const disposable = api.onDidParametersChange(() => {
      const updated = api.getParameters() as TerminalPanelParams;
      if (updated?.tab) setTab(updated.tab);
    });
    return () => disposable.dispose();
  }, [api]);

  const scopeLabel = tab.scope.scopeLabel;
  const mainLabel = resolveTerminalLabel(tab);
  const status = resolveTerminalStatus(tab);
  const renameSeed = resolveTerminalName(tab);
  const { branch } = useSessionBranch(tab.scope);
  const isDir = tab.scope.scopeType === 'dir';
  const displayLabel = isDir ? collapseLabel(mainLabel) : mainLabel;
  const stoppedBadge = stoppedBadgeText(tab);

  function commitRename(value: string) {
    const trimmed = value.trim();
    setIsEditing(false);
    if (trimmed && trimmed !== editStartLabel) {
      renameTerminal(tab.sessionId, trimmed);
    }
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') {
      e.stopPropagation();
      commitRename(e.currentTarget.value);
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      setIsEditing(false);
    }
  }

  function handleBlur(e: React.FocusEvent<HTMLInputElement>) {
    commitRename(e.currentTarget.value);
  }

  const editInput = (
    <input
      className="min-w-0 truncate bg-transparent outline-none text-xs font-mono"
      defaultValue={renameSeed}
      onKeyDown={handleKeyDown}
      onBlur={handleBlur}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      autoFocus
    />
  );

  const canPark = canParkTerminal(tab);

  const labelSpan = (
    <span
      className="flex min-w-0 flex-col justify-center gap-1"
      onDoubleClick={() => {
        setEditStartLabel(renameSeed);
        setIsEditing(true);
      }}
    >
      <span className="flex min-w-0 items-center gap-1">
        <span className="truncate leading-tight">{displayLabel}</span>
        <AttentionBadge needsAttention={tab.needsAttention} />
      </span>
      <span className="flex min-h-2.5 min-w-0 items-center gap-1.5 font-mono text-[10px] leading-none text-muted-foreground">
        {branch && <span className="truncate">{branch}</span>}
        {stoppedBadge && <span className="shrink-0">[{stoppedBadge}]</span>}
      </span>
    </span>
  );

  return (
    <div
      className={cn(
        'group flex h-full max-w-[180px] items-center gap-1.5 px-2.5 text-xs',
        isStoppedTerminal(tab.status) && 'opacity-50',
      )}
    >
      <RiTerminalLine className={cn('size-[11px] shrink-0', getTerminalIconStyle(tab))} />
      {isEditing ? (
        editInput
      ) : (
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>{labelSpan}</TooltipTrigger>
            <TooltipContent side="bottom">
              {status && <p className="max-w-72 pb-1">{status}</p>}
              <p className="font-mono">{scopeLabel}</p>
              <p className="font-mono opacity-70">{tab.scope.workingDir}</p>
              {tab.brief && <p className="max-w-72 pt-1">{tab.brief}</p>}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      )}
      {canPark && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            parkSession(tab.sessionId);
          }}
          className={cn(
            'ml-auto shrink-0 rounded-sm p-0.5 hover:bg-muted',
            canHover ? 'opacity-0 group-hover:opacity-100' : 'opacity-100',
          )}
          aria-label="Park terminal"
          title="Park: stop the agent and keep the tab"
        >
          <RiPauseLine className="size-[10px]" />
        </button>
      )}
      <button
        onClick={(e) => {
          e.stopPropagation();
          setConfirmCloseOpen(true);
        }}
        className={cn(
          'shrink-0 rounded-sm p-0.5 hover:bg-muted',
          !canPark && 'ml-auto',
          canHover ? 'opacity-0 group-hover:opacity-100' : 'opacity-100',
        )}
        aria-label="Close terminal"
      >
        <RiCloseLine className="size-[10px]" />
      </button>
      <CloseTerminalDialog
        open={confirmCloseOpen}
        onOpenChange={setConfirmCloseOpen}
        label={mainLabel}
        onConfirm={() => api.close()}
      />
    </div>
  );
}
