'use client';

import { useQuestionAutoInvalidation } from '@/hooks/use-question-auto-invalidation';

export function QuestionLiveSync() {
  useQuestionAutoInvalidation();
  return null;
}
