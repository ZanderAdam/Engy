'use client';

import { useState } from 'react';
import { QuestionDialog } from '@/components/questions/question-dialog';
import type { QuestionGroup } from '@/components/questions/question-groups';
import { GlobalSearch } from '@/components/search/global-search';
import { ShortcutHelp } from '@/components/shortcut-help';
import { trpc } from '@/lib/trpc';
import { useShortcut } from '@/lib/shortcuts';

export function useHeaderActionState() {
  const { data: unansweredData } = trpc.question.unansweredCount.useQuery({});
  const [questionGroup, setQuestionGroup] = useState<QuestionGroup | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchSessionKey, setSearchSessionKey] = useState(0);
  const [helpOpen, setHelpOpen] = useState(false);

  const openSearch = () => {
    setSearchSessionKey((k) => k + 1);
    setSearchOpen(true);
  };

  useShortcut('search', openSearch);
  useShortcut('help', () => setHelpOpen((open) => !open));

  return {
    unansweredCount: unansweredData?.count ?? 0,
    questionGroup,
    setQuestionGroup,
    searchOpen,
    setSearchOpen,
    searchSessionKey,
    openSearch,
    helpOpen,
    setHelpOpen,
  };
}

type HeaderActionState = ReturnType<typeof useHeaderActionState>;

export function HeaderActionDialogs({ state }: { state: HeaderActionState }) {
  return (
    <>
      {state.questionGroup !== null && (
        <QuestionDialog
          open
          onOpenChange={(open) => {
            if (!open) state.setQuestionGroup(null);
          }}
          group={state.questionGroup}
        />
      )}
      <ShortcutHelp open={state.helpOpen} onOpenChange={state.setHelpOpen} />
      <GlobalSearch
        open={state.searchOpen}
        onOpenChange={state.setSearchOpen}
        sessionKey={state.searchSessionKey}
      />
    </>
  );
}
