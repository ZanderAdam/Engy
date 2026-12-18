'use client';

import { useState } from 'react';
import { RiQuestionLine } from '@remixicon/react';
import { trpc } from '@/lib/trpc';
import { cn } from '@/lib/utils';
import { QuestionDialog } from '@/components/questions/question-dialog';
import { unansweredCountForSession } from '@/components/questions/question-groups';

interface SessionQuestionButtonProps {
  sessionId: string;
  className?: string;
}

export function useSessionUnansweredCount(sessionId: string): number {
  const { data: count = 0 } = trpc.question.unansweredGroups.useQuery(undefined, {
    select: (rows) => unansweredCountForSession(rows, sessionId),
  });
  return count;
}

export function SessionQuestionButton({ sessionId, className }: SessionQuestionButtonProps) {
  const [open, setOpen] = useState(false);
  const count = useSessionUnansweredCount(sessionId);

  const noun = count === 1 ? 'question' : 'questions';
  return (
    <>
      {count > 0 && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={`Answer ${count} ${noun}`}
          title={`Answer ${count} ${noun}`}
          className={cn(
            'flex shrink-0 items-center gap-0.5 rounded-sm px-1 py-0.5 text-[10px] font-medium text-amber-400 hover:bg-amber-500/20',
            className,
          )}
        >
          <RiQuestionLine className="size-3" />
          {count}
        </button>
      )}
      {open && <QuestionDialog open onOpenChange={setOpen} group={{ sessionId }} />}
    </>
  );
}
