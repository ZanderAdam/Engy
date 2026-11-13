'use client';

import { useSyncExternalStore } from 'react';
import { createPersistentValue } from '@/lib/persistent-value';
import type { TaskView } from '@/components/projects/task-views/view-toggle';

const TASK_VIEWS: readonly TaskView[] = ['kanban', 'eisenhower', 'graph'];

export function parseTaskView(raw: string | null): TaskView | undefined {
  return TASK_VIEWS.find((view) => view === raw);
}

export function resolveTaskView(urlView: string | null, storedView: TaskView): TaskView {
  return parseTaskView(urlView) ?? storedView;
}

const storedTaskView = createPersistentValue<TaskView>('engy:task-view:v1', 'kanban', {
  parse: (raw) => parseTaskView(raw),
  serialize: (view) => view,
});

export const setStoredTaskView = storedTaskView.set;

export function useStoredTaskView(): TaskView {
  return useSyncExternalStore(
    storedTaskView.subscribe,
    storedTaskView.get,
    storedTaskView.getServerSnapshot,
  );
}
