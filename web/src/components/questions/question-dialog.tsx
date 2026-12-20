'use client';

import { trpc } from '@/lib/trpc';
import { cn } from '@/lib/utils';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { QuestionAnswerPanel } from '@/components/questions/question-answer-panel';
import type { QuestionGroup } from '@/components/questions/question-groups';
import { hasOptionPreviews } from '@/components/questions/question-preview';

interface QuestionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  group: QuestionGroup;
}

export function QuestionDialog({ open, onOpenChange, group }: QuestionDialogProps) {
  const { data: questions } = trpc.question.list.useQuery(
    { ...group, unanswered: true },
    { enabled: open },
  );

  const questionList = questions ?? [];
  const hasPreviews = questionList.some((question) => hasOptionPreviews(question.options));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          'flex max-h-[85dvh] flex-col [&>*]:min-w-0',
          'max-sm:h-dvh max-sm:max-h-dvh max-sm:max-w-none max-sm:ring-0',
          hasPreviews ? 'sm:w-max sm:min-w-lg sm:max-w-[90vw]' : 'sm:max-w-[60vw]',
        )}
      >
        <DialogHeader>
          <DialogTitle>Questions</DialogTitle>
        </DialogHeader>
        <QuestionAnswerPanel questions={questionList} onSubmitted={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}
