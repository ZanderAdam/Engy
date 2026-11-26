export type LiveToggleSlot = 'toolbar' | 'panel' | null;

interface LiveToggleSlotInput {
  commentable: boolean;
  hasThreads: boolean;
  panelCollapsed: boolean;
}

export function liveToggleSlot({
  commentable,
  hasThreads,
  panelCollapsed,
}: LiveToggleSlotInput): LiveToggleSlot {
  if (!commentable) return null;
  if (hasThreads && !panelCollapsed) return 'panel';
  return 'toolbar';
}
