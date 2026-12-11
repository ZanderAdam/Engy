'use client';

import { useCallback } from 'react';
import { useTabId } from '@/components/tabs/tab-context';

export const NEW_TASK_EVENT = 'task:new';

interface NewTaskRequest {
  projectId: number;
  tabId: string | null;
}

export function dispatchNewTaskRequest(request: NewTaskRequest): void {
  window.dispatchEvent(new CustomEvent<NewTaskRequest>(NEW_TASK_EVENT, { detail: request }));
}

// Every tab stays mounted and the dialog portals to <body>, so only the tab
// that asked may open it, or hidden tabs would stack their own copies.
export function newTaskProjectFor(event: Event, tabId: string | null): number | null {
  const detail = (event as CustomEvent<NewTaskRequest | undefined>).detail;
  if (!detail || detail.tabId !== tabId) return null;
  return detail.projectId;
}

export function useRequestNewTask(): (projectId: number) => void {
  const tabId = useTabId();
  return useCallback((projectId: number) => dispatchNewTaskRequest({ projectId, tabId }), [tabId]);
}
