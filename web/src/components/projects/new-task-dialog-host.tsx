'use client';

import { useEffect, useState } from 'react';
import { trpc } from '@/lib/trpc';
import { useTabId } from '@/components/tabs/tab-context';
import { TaskDialog } from './task-dialog';
import { NEW_TASK_EVENT, newTaskProjectFor } from './new-task-request';

export function NewTaskDialogHost() {
  const tabId = useTabId();
  const utils = trpc.useUtils();
  const [projectId, setProjectId] = useState<number | null>(null);

  useEffect(() => {
    const handler = (event: Event) => {
      const requested = newTaskProjectFor(event, tabId);
      if (requested !== null) setProjectId(requested);
    };
    window.addEventListener(NEW_TASK_EVENT, handler);
    return () => window.removeEventListener(NEW_TASK_EVENT, handler);
  }, [tabId]);

  if (projectId === null) return null;

  return (
    <TaskDialog
      mode="create"
      projectId={projectId}
      open
      onOpenChange={(open) => {
        if (!open) setProjectId(null);
      }}
      onCreated={() => {
        setProjectId(null);
        utils.task.list.invalidate();
      }}
    />
  );
}
