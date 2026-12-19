'use client';

import { Fragment, useEffect, useState } from 'react';
import {
  RiAddLine,
  RiArrowLeftSLine,
  RiArrowRightSLine,
  RiCloseLine,
  RiFullscreenExitLine,
  RiFullscreenLine,
  RiGitBranchLine,
  RiListUnordered,
  RiPauseLine,
} from '@remixicon/react';
import type { IDockviewHeaderActionsProps } from 'dockview';
import { cn } from '@/lib/utils';
import { trpc } from '@/lib/trpc';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { CloseTerminalDialog } from './close-terminal-dialog';
import { shortcutText } from '@/lib/shortcuts';
import { useTerminalDock } from './terminal-dock-context';
import { isStoppedTerminal, type TerminalPanelParams, type TerminalTab } from './types';
import { TerminalSessionLabel } from './terminal-session-label';
import { SessionQuestionButton } from '@/components/questions/session-question-button';
import { UnansweredQuestionsSection } from '@/components/questions/question-list';
import { QuestionDialog } from '@/components/questions/question-dialog';
import type { QuestionGroup } from '@/components/questions/question-groups';
import { TerminalNewMenuContent } from './terminal-new-menu';
import { TerminalWorkerButton } from './terminal-worker-button';
import { TerminalOrchestratorButton } from './terminal-orchestrator-button';
import { groupTabsByWorktree, type TerminalWorktreeGroup } from './worktree-grouping';
import { cloneScopeForNewTerminal, newTaskProject } from './command-center/new-terminal-scope';
import { ProjectNewTaskButton } from './project-new-task-button';
import { useIsMobile } from '@/hooks/use-mobile';
import {
  parkedRailSections,
  railSections,
  splitParkedTabs,
  type TerminalRailSection,
} from './rail-order';
import { CollapsibleRailGroup } from './collapsible-rail-group';
import { usePanelMaximize } from '@/components/layout/panel-maximize-context';

const MOBILE_SECTION_ACTION_CLASS =
  'mr-1 shrink-0 rounded-sm p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground';

export function TerminalDockActions({ activePanel, panels }: IDockviewHeaderActionsProps) {
  const { openTerminal, onCollapse, extraDropdownGroups, containerEnabled, defaultScope, global } =
    useTerminalDock();
  const isMobile = useIsMobile();
  const { data: questionGroups } = trpc.question.unansweredGroups.useQuery(undefined, {
    enabled: isMobile,
  });
  const maximize = usePanelMaximize();
  const [, forceRender] = useState(0);
  // Mobile: the cramped "all terminals" dropdown is replaced by a full-screen
  // worktree-grouped list (the mobile equivalent of the desktop rail).
  const [showList, setShowList] = useState(false);
  const [closingTab, setClosingTab] = useState<TerminalTab | null>(null);
  const [parkedOpen, setParkedOpen] = useState(false);
  const [questionGroup, setQuestionGroup] = useState<QuestionGroup | null>(null);

  useEffect(() => {
    const disposables = panels.map((panel) =>
      panel.api.onDidParametersChange(() => forceRender((n) => n + 1)),
    );
    return () => {
      for (const d of disposables) d.dispose();
    };
  }, [panels]);

  const commandCenter = !!global;
  const panelById = new Map(panels.map((p) => [p.id, p]));
  const panelTabs = panels.map((panel) => (panel.params as TerminalPanelParams).tab);
  const groups = groupTabsByWorktree(panelTabs);
  const { liveTabs, parkedTabs } = splitParkedTabs(panelTabs);
  const showGroupHeaders = groups.length > 1;

  const mobileSections = railSections(liveTabs, commandCenter, true);
  const parkedSections = parkedRailSections(parkedTabs, commandCenter, true);
  const showListButton = panels.length > 1 || (isMobile && !!questionGroups?.length);

  function focusPanel(sessionId: string) {
    panelById.get(sessionId)?.api.setActive();
    setShowList(false);
  }

  function renderMobileSection(section: TerminalRailSection, parked: boolean) {
    const showWorktreeHeaders = section.worktreeGroups.length > 1;
    const taskProject = newTaskProject(section.worktreeGroups);
    return (
      <div key={section.key} className="flex flex-col gap-0.5 pb-1.5">
        {section.projectLabel && (
          <div className="flex items-center gap-1">
            <p className="flex min-w-0 flex-1 items-baseline gap-1 truncate px-2 pt-2 pb-1 text-xs font-semibold text-foreground/80">
              {section.workspaceSlug && (
                <span className="max-w-[45%] shrink-0 truncate font-normal text-muted-foreground">
                  {section.workspaceSlug} /
                </span>
              )}
              <span className="truncate">{section.projectLabel}</span>
            </p>
            {section.isProject && !parked && (
              <>
                {taskProject && (
                  <ProjectNewTaskButton
                    project={taskProject}
                    projectLabel={section.projectLabel}
                    className={MOBILE_SECTION_ACTION_CLASS}
                    onRequested={() => setShowList(false)}
                  />
                )}
                <button
                  type="button"
                  onClick={() => openClonedTerminal(section.worktreeGroups)}
                  aria-label={`New terminal in ${section.projectLabel}`}
                  className={MOBILE_SECTION_ACTION_CLASS}
                >
                  <RiAddLine className="size-3.5" />
                </button>
              </>
            )}
          </div>
        )}
        {section.worktreeGroups.map((group) => (
          <div key={group.branch ?? '__default__'} className="flex flex-col gap-0.5">
            {showWorktreeHeaders && (
              <p className="flex items-center gap-1.5 px-2 pt-2 pb-1 text-xs font-semibold text-foreground/80">
                <RiGitBranchLine className="size-3 shrink-0 text-muted-foreground" />
                <span className="truncate font-mono">{group.label}</span>
              </p>
            )}
            <div
              className={cn(
                'flex flex-col gap-0.5',
                showWorktreeHeaders && 'ml-3 border-l border-border/60 pl-1',
              )}
            >
              {group.tabs.map(renderMobileRow)}
            </div>
          </div>
        ))}
      </div>
    );
  }

  function renderMobileRow(tab: TerminalTab) {
    const isActive = activePanel?.id === tab.sessionId;
    return (
      <div
        key={tab.sessionId}
        className={cn(
          'flex items-start rounded-sm',
          isActive && 'bg-muted',
          isStoppedTerminal(tab.status) && 'opacity-60',
        )}
      >
        <button
          onClick={() => focusPanel(tab.sessionId)}
          aria-current={isActive || undefined}
          className="flex min-w-0 flex-1 items-start px-2 py-2.5 text-left"
        >
          <TerminalSessionLabel tab={tab} />
        </button>
        <SessionQuestionButton sessionId={tab.sessionId} className="mt-2" />
        <button
          onClick={() => setClosingTab(tab)}
          aria-label={`Close terminal ${tab.scope.scopeLabel}`}
          className="flex size-11 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted-foreground/20 hover:text-foreground"
        >
          <RiCloseLine className="size-4" />
        </button>
      </div>
    );
  }

  function openClonedTerminal(worktreeGroups: TerminalWorktreeGroup[]) {
    const cloned = cloneScopeForNewTerminal(worktreeGroups);
    if (!cloned) return;
    openTerminal(cloned);
    setShowList(false);
  }

  return (
    <div className="flex shrink-0 items-center border-l border-border">
      {showListButton &&
        (isMobile ? (
          <button
            className="flex h-8 w-8 items-center justify-center text-muted-foreground hover:bg-muted hover:text-foreground border-r border-border"
            aria-label="List terminals"
            onClick={() => setShowList(true)}
          >
            <RiListUnordered className="size-3" />
          </button>
        ) : (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                className="flex h-8 w-8 items-center justify-center text-muted-foreground hover:bg-muted hover:text-foreground border-r border-border"
                aria-label="List terminals"
                title="All terminals"
              >
                <RiListUnordered className="size-3" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-w-96">
              {groups.map((group, gi) => (
                <Fragment key={group.branch ?? '__default__'}>
                  {showGroupHeaders && (
                    <>
                      {gi > 0 && <DropdownMenuSeparator />}
                      <DropdownMenuLabel className="flex items-center gap-1.5 text-xs font-semibold">
                        <RiGitBranchLine className="size-3 text-muted-foreground" />
                        <span className="truncate font-mono">{group.label}</span>
                      </DropdownMenuLabel>
                    </>
                  )}
                  {group.tabs.map((liveTab) => {
                    const panel = panelById.get(liveTab.sessionId)!;
                    const isStopped = isStoppedTerminal(liveTab.status);
                    const isActive = activePanel?.id === panel.id;
                    return (
                      <DropdownMenuItem
                        key={panel.id}
                        onClick={() => panel.api.setActive()}
                        className={cn('items-start', isStopped && 'opacity-60')}
                        aria-current={isActive || undefined}
                      >
                        <TerminalSessionLabel tab={liveTab} />
                        {isActive && (
                          <span
                            aria-hidden
                            className="ml-auto mt-1 size-1.5 rounded-full bg-foreground"
                          />
                        )}
                      </DropdownMenuItem>
                    );
                  })}
                </Fragment>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ))}
      {commandCenter ? (
        <button
          disabled
          className="flex h-8 w-8 items-center justify-center text-muted-foreground/40"
          aria-label="Add terminal (use a board row)"
          title="Use a project row's New terminal on the board"
        >
          <RiAddLine className="size-3" />
        </button>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              className="flex h-8 w-8 items-center justify-center text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label="Add terminal"
              title="New terminal"
            >
              <RiAddLine className="size-3" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <TerminalNewMenuContent
              openTerminal={openTerminal}
              extraDropdownGroups={extraDropdownGroups}
              containerEnabled={containerEnabled}
              defaultScope={defaultScope}
              inline={isMobile}
              onSplit={(direction) =>
                openTerminal(undefined, { referencePanel: activePanel!.id, direction })
              }
              splitDisabled={!activePanel}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <TerminalOrchestratorButton
        activeSessionId={activePanel?.id}
        dockSessionIds={panels.map((panel) => panel.id)}
        scope={(activePanel?.params as TerminalPanelParams | undefined)?.tab.scope ?? defaultScope}
      />
      <TerminalWorkerButton
        activeSessionId={activePanel?.id}
        defaultDescription={
          activePanel
            ? (activePanel.params as TerminalPanelParams | undefined)?.tab.scope.scopeLabel
            : undefined
        }
      />
      {maximize && (
        <button
          onClick={maximize.toggle}
          className="flex h-8 w-8 items-center justify-center text-muted-foreground hover:bg-muted hover:text-foreground border-l border-border"
          aria-label={maximize.maximized ? 'Show page beside terminals' : 'Maximize terminals'}
          aria-pressed={maximize.maximized}
          title={`${maximize.maximized ? 'Show page' : 'Maximize'} (${shortcutText(maximize.shortcut)})`}
        >
          {maximize.maximized ? (
            <RiFullscreenExitLine className="size-3" />
          ) : (
            <RiFullscreenLine className="size-3" />
          )}
        </button>
      )}
      <button
        onClick={onCollapse}
        className="flex h-8 w-8 items-center justify-center text-muted-foreground hover:bg-muted hover:text-foreground border-l border-border"
        aria-label="Collapse terminal panel"
        title={`Collapse (${shortcutText('toggleTerminal')})`}
      >
        <RiArrowRightSLine className="size-3" />
      </button>

      {/* Rendered inline (NOT portaled to document.body) so the list shares the
          sheet's lifetime and stacking context. No transformed ancestors, so
          `fixed` still covers the viewport.
          The z-[60] only orders this WITHIN the sheet: MobileTerminalSheet's
          SheetContent is `fixed z-50` and so opens its own stacking context.
          A dialog portaled to document.body (the close confirmation below) is
          therefore still painted on top despite its lower z-50 — verified by
          hit-testing on a mobile viewport. Don't "fix" that by racing the
          numbers up. Note the sheet is `modal={false}`, so nothing here
          disables pointer events outside it. */}
      {isMobile && showList && showListButton && (
        <div className="fixed inset-0 z-[60] flex flex-col bg-background">
          <div className="flex h-11 shrink-0 items-center justify-between border-b border-border px-2">
            <button
              onClick={() => setShowList(false)}
              aria-label="Back to terminal"
              className="flex size-8 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <RiArrowLeftSLine className="size-4" />
            </button>
            <span className="text-xs font-medium text-muted-foreground">Terminals</span>
            {commandCenter ? (
              <button
                disabled
                aria-label="New terminal (disabled in Command Center)"
                title="In Command Center, use a project group's +"
                className="flex size-8 items-center justify-center rounded-sm text-muted-foreground/40"
              >
                <RiAddLine className="size-4" />
              </button>
            ) : (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    aria-label="New terminal"
                    className="flex size-8 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <RiAddLine className="size-4" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="max-h-[70vh] overflow-y-auto">
                  <TerminalNewMenuContent
                    openTerminal={(scope, position) => {
                      openTerminal(scope, position);
                      setShowList(false);
                    }}
                    extraDropdownGroups={extraDropdownGroups}
                    containerEnabled={containerEnabled}
                    defaultScope={defaultScope}
                    inline
                  />
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
          <div className="flex-1 overflow-y-auto p-1.5">
            <UnansweredQuestionsSection onSelect={setQuestionGroup} />
            {mobileSections.map((section) => renderMobileSection(section, false))}
            {parkedTabs.length > 0 && (
              <div className="pt-1">
                <CollapsibleRailGroup
                  accessibleName="parked terminals"
                  tabs={parkedTabs}
                  open={parkedOpen}
                  onOpenChange={setParkedOpen}
                  label={
                    <>
                      <RiPauseLine className="size-3 shrink-0" />
                      <span className="truncate">Parked</span>
                    </>
                  }
                  headerClassName="gap-1.5 px-2 pt-2 pb-1 text-xs font-semibold text-foreground/80"
                  contentClassName="ml-3 flex flex-col gap-0.5 border-l border-border/60 pl-1"
                >
                  {parkedSections.map((section) => renderMobileSection(section, true))}
                </CollapsibleRailGroup>
              </div>
            )}
          </div>
        </div>
      )}

      <CloseTerminalDialog
        open={closingTab !== null}
        onOpenChange={(open) => {
          if (!open) setClosingTab(null);
        }}
        label={closingTab?.scope.scopeLabel ?? ''}
        onConfirm={() => panelById.get(closingTab!.sessionId)?.api.close()}
      />
      {questionGroup !== null && (
        <QuestionDialog
          open
          onOpenChange={(open) => {
            if (!open) setQuestionGroup(null);
          }}
          group={questionGroup}
        />
      )}
    </div>
  );
}
