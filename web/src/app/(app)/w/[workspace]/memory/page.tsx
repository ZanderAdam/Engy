'use client';

import { useVirtualParams } from '@/components/tabs/tab-context';
import { MemoryWorkspaceView } from '@/components/memory/memory-workspace-view';

export default function MemoryPage() {
  const params = useVirtualParams<{ workspace: string }>();

  return (
    <MemoryWorkspaceView
      workspaceSlug={params.workspace}
      sidebarStorageKey="engy-workspace-memory-sidebar-width"
    />
  );
}
