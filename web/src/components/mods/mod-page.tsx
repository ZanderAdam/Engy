'use client';

import { useState } from 'react';
import { PageSkeleton } from '@/components/layout/page-skeleton';
import { useVirtualParams, useVirtualSearchParams } from '@/components/tabs/tab-context';
import { trpc } from '@/lib/trpc';
import { ModView } from './mod-view';
import { useProjectMods } from './use-project-mods';
import { shownMod } from './shown-mod';
import type { ModProjectContext } from './use-mod-bridge';

export function ModPage() {
  const params = useVirtualParams<{ workspace: string; project: string; modId: string }>();
  const { data: workspace } = trpc.workspace.get.useQuery({ slug: params.workspace });
  const { data: project } = trpc.project.getBySlug.useQuery(
    { workspaceId: workspace?.id ?? 0, slug: params.project },
    { enabled: !!workspace },
  );

  if (!workspace || !project) return <PageSkeleton label="Loading mod" />;
  return (
    <ProjectMod key={params.modId} workspace={workspace} project={project} modId={params.modId} />
  );
}

function ProjectMod({ workspace, project, modId }: ModProjectContext & { modId: string }) {
  const path = useVirtualSearchParams().get('path') ?? undefined;
  const { mods, errors, error, isLoading } = useProjectMods(workspace.id, project.id);
  const found = mods.find((m) => m.id === modId);
  const [known, setKnown] = useState(found);
  if (found && found !== known) setKnown(found);
  const mod = shownMod(found, known, errors);

  if (isLoading) return <PageSkeleton label="Loading mod" />;
  if (!mod) {
    return (
      <div className="flex flex-col items-center gap-2 overflow-auto p-6 text-center">
        <p className="text-sm font-medium">Mod not found</p>
        <p className="text-xs break-all text-muted-foreground">
          {error?.message ?? 'No mod with this address shows in this project.'}
        </p>
        {errors.map((e) => (
          <p key={`${e.sourcePath}:${e.message}`} className="text-xs break-all text-amber-500">
            {e.sourcePath}: {e.message}
          </p>
        ))}
      </div>
    );
  }
  return <ModView key={mod.id} mod={mod} path={path} workspace={workspace} project={project} />;
}
