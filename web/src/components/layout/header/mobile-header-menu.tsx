'use client';

import { useState } from 'react';
import { RiInbox2Line, RiMore2Line, RiQuestionLine, RiSearchLine } from '@remixicon/react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import { QuestionList } from '@/components/questions/question-list';
import { HeaderActionDialogs, useHeaderActionState } from '@/components/header-action-state';
import { formatInboxBadge } from '@/components/inbox/inbox-button';
import { useOpenInbox } from '@/components/tabs/use-go-to-chords';
import { ThemeMenuItems } from '@/components/theme-menu-items';
import { trpc } from '@/lib/trpc';
import { hasHeaderAttention } from './header-attention';
import { useMenuDialogFocus } from './use-menu-dialog-focus';
import { ModMenuItems } from '@/components/mods/mod-menu-items';
import { useProjectMods } from '@/components/mods/use-project-mods';
import { useOptionalMobileOverlay } from '../mobile-overlay-context';

interface OpenProject {
  workspaceId: number;
  projectId: number;
  basePath: string;
}

export function MobileHeaderMenu({ project }: { project?: OpenProject }) {
  const state = useHeaderActionState();
  const openInbox = useOpenInbox();
  const { data: inboxCounts } = trpc.inbox.counts.useQuery();
  const [questionsOpen, setQuestionsOpen] = useState(false);
  const { openFromMenu, onCloseAutoFocus } = useMenuDialogFocus();

  const inboxUnreadPriority = inboxCounts?.unreadPriority ?? 0;
  const inboxBadge = formatInboxBadge(inboxUnreadPriority);
  const attention = hasHeaderAttention({
    inboxUnreadPriority,
    unansweredCount: state.unansweredCount,
  });

  return (
    <Popover open={questionsOpen} onOpenChange={setQuestionsOpen}>
      <DropdownMenu>
        <PopoverAnchor asChild>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="relative"
              aria-label={attention ? 'More actions, items need attention' : 'More actions'}
            >
              <RiMore2Line className="size-4" />
              {attention && (
                <span
                  aria-hidden
                  className="absolute right-1 top-1 size-2 rounded-full bg-red-500"
                />
              )}
            </Button>
          </DropdownMenuTrigger>
        </PopoverAnchor>
        <DropdownMenuContent align="end" className="w-56" onCloseAutoFocus={onCloseAutoFocus}>
          <DropdownMenuItem onSelect={() => openFromMenu(state.openSearch)}>
            <RiSearchLine />
            Search
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => openFromMenu(openInbox)}>
            <RiInbox2Line />
            Inbox
            {inboxBadge && <MenuCount>{inboxBadge}</MenuCount>}
          </DropdownMenuItem>
          {state.unansweredCount > 0 && (
            <DropdownMenuItem onSelect={() => openFromMenu(() => setQuestionsOpen(true))}>
              <RiQuestionLine />
              Questions
              <MenuCount>{state.unansweredCount}</MenuCount>
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          {project && <ModsGroup {...project} />}
          <ThemeMenuItems />
        </DropdownMenuContent>
      </DropdownMenu>
      <PopoverContent className="w-72 p-0" align="end">
        <div className="border-b border-border px-3 py-2">
          <p className="text-xs font-medium">Unanswered Questions</p>
        </div>
        <QuestionList
          onSelect={(group) => {
            setQuestionsOpen(false);
            state.setQuestionGroup(group);
          }}
        />
      </PopoverContent>
      <HeaderActionDialogs state={state} />
    </Popover>
  );
}

// The terminal sheet covers the section menu, so mods are listed here too.
function ModsGroup({ workspaceId, projectId, basePath }: OpenProject) {
  const { mods, errors } = useProjectMods(workspaceId, projectId);
  const overlay = useOptionalMobileOverlay();
  if (mods.length === 0 && errors.length === 0) return null;
  return (
    <>
      <DropdownMenuLabel>Mods</DropdownMenuLabel>
      <ModMenuItems
        basePath={basePath}
        mods={mods}
        errors={errors}
        onSelect={overlay?.closeOverlay}
      />
      <DropdownMenuSeparator />
    </>
  );
}

function MenuCount({ children }: { children: React.ReactNode }) {
  return (
    <span className="ml-auto rounded-full bg-red-500 px-1.5 text-[10px] font-bold leading-4 text-white">
      {children}
    </span>
  );
}
