'use client';

import {
  RiArrowDownSLine,
  RiCheckLine,
  RiFolderLine,
  RiGitBranchLine,
  RiTerminalLine,
} from '@remixicon/react';
import {
  useVirtualNavigate,
  useVirtualPathname,
  useVirtualSearchParams,
} from '@/components/tabs/tab-context';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ModIcon } from '@/components/mods/mod-icon';
import { ModMenuItems } from '@/components/mods/mod-menu-items';
import { useProjectMods } from '@/components/mods/use-project-mods';
import { cn } from '@/lib/utils';
import { sections, activeSection, activeModId, projectHref } from './header/sections';
import { SectionBadge } from './header/section-badge';
import { WorktreeDropdown } from '@/components/projects/worktree-dropdown';
import { MobileIdentityBar } from './mobile-identity-bar';
import { useMobileOverlay } from './mobile-overlay-context';

interface WorkspaceLike {
  id: number;
  slug: string;
  name: string;
  repos: unknown;
  combinedWorktrees?: boolean;
}

interface ProjectLike {
  id: number;
  slug: string;
  name: string;
}

interface MobileHeaderProps {
  workspace: WorkspaceLike;
  project: ProjectLike;
  onOpenManageWorktrees?: () => void;
}

export function MobileHeader({ workspace, project, onOpenManageWorktrees }: MobileHeaderProps) {
  const pathname = useVirtualPathname();
  const searchParams = useVirtualSearchParams();
  const navigate = useVirtualNavigate();
  const { overlay, openOverlay, closeOverlay } = useMobileOverlay();

  const workspaceRepoCount = ((workspace.repos as string[] | null) ?? []).length;

  const basePath = `/w/${workspace.slug}/projects/${project.slug}`;

  const current = activeSection(pathname, basePath) ?? sections[0];
  const { mods, errors } = useProjectMods(workspace.id, project.id);
  const modId = activeModId(pathname, basePath);
  const currentMod = mods.find((m) => m.id === modId);
  const enabledSections = sections.filter((s) => !s.disabled);
  const sectionPosition = `${enabledSections.findIndex((s) => s.segment === current.segment) + 1}/${enabledSections.length}`;

  function sectionHref(segment: string): string {
    return projectHref({ pathname, basePath, search: searchParams }, segment);
  }

  const filesAvailable =
    current.segment === 'docs' || current.segment === 'diffs' || current.segment === 'code';

  return (
    <header className="sticky top-0 z-30 flex shrink-0 flex-col bg-background">
      <MobileIdentityBar workspace={workspace} project={project} />

      {/* Section tabs */}
      <div className="flex h-11 items-stretch border-b border-border bg-background">
        {filesAvailable && (
          <div className="flex shrink-0 items-center border-r border-border px-1.5">
            <Button
              variant="outline"
              size="icon-sm"
              aria-pressed={overlay === 'files'}
              onClick={() => (overlay === 'files' ? closeOverlay() : openOverlay('files'))}
              aria-label="Toggle files"
            >
              <RiFolderLine className="size-3.5" />
            </Button>
          </div>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" className="h-full flex-1 justify-between rounded-none px-3">
              <span className="flex items-center gap-1.5">
                {modId ? (
                  <ModIcon icon={currentMod?.icon} className="size-3.5" />
                ) : (
                  <current.icon className="size-3.5" />
                )}
                <span className="text-sm font-medium">
                  {modId ? (currentMod?.label ?? 'Mod') : current.label}
                </span>
                <RiArrowDownSLine className="size-3.5" />
              </span>
              {!modId && <span className="text-xs text-muted-foreground">{sectionPosition}</span>}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className="min-w-[12rem] md:w-auto w-[calc(100vw-1rem)]"
          >
            {sections.map((s) => {
              const Icon = s.icon;
              const isActive = !modId && s.segment === current.segment;
              return (
                <DropdownMenuItem
                  key={s.segment || 'overview'}
                  disabled={s.disabled}
                  onSelect={(e) => {
                    if (s.disabled) {
                      e.preventDefault();
                      return;
                    }
                    navigate.push(sectionHref(s.segment));
                  }}
                  className={cn(isActive && 'font-medium')}
                  aria-current={isActive || undefined}
                >
                  <Icon className="size-3" />
                  <span>{s.label}</span>
                  {s.badge === 'inbox' && <SectionBadge workspaceId={workspace.id} />}
                  {isActive && <RiCheckLine className="ml-auto size-3" />}
                </DropdownMenuItem>
              );
            })}
            {(mods.length > 0 || errors.length > 0) && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>Mods</DropdownMenuLabel>
                <ModMenuItems basePath={basePath} mods={mods} errors={errors} />
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>

        <div className="flex shrink-0 items-center gap-1 border-l border-border px-1.5">
          {workspaceRepoCount > 0 &&
            onOpenManageWorktrees &&
            (workspace.combinedWorktrees ? (
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="Manage worktrees"
                onClick={onOpenManageWorktrees}
              >
                <RiGitBranchLine className="size-3.5" />
              </Button>
            ) : (
              <WorktreeDropdown
                projectId={project.id}
                workspaceRepoCount={workspaceRepoCount}
                onOpenManage={onOpenManageWorktrees}
                hideManageButton
              />
            ))}
          {/* Opens the RIGHT terminal (Claude/agent). The BOTTOM shell
                terminal is opened from the floating toggle, not here. */}
          <Button
            variant="outline"
            size="icon-sm"
            aria-pressed={overlay === 'terminal'}
            onClick={() => (overlay === 'terminal' ? closeOverlay() : openOverlay('terminal'))}
            aria-label="Toggle Claude terminal"
          >
            <RiTerminalLine className="size-3.5" />
          </Button>
        </div>
      </div>
    </header>
  );
}
