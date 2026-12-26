'use client';

import { memo } from 'react';
import { parseVirtualPath } from './tab-state';

import HomePage from '@/app/(app)/page';
import OpenPage from '@/app/(app)/open/page';
import InboxRoute from '@/app/(app)/inbox/page';
import TerminalsRoute from '@/app/(app)/terminals/page';
import { TerminalLinkPage } from '@/components/terminal/terminal-link-page';
import { decodeSessionId } from '@/components/terminal/terminal-link';
import WorkspaceLayout from '@/app/(app)/w/[workspace]/layout';
import WorkspacePage from '@/app/(app)/w/[workspace]/page';
import WorkspaceTasksPage from '@/app/(app)/w/[workspace]/tasks/page';
import WorkspaceDocsPage from '@/app/(app)/w/[workspace]/docs/page';
import WorkspaceMemoryPage from '@/app/(app)/w/[workspace]/memory/page';
import WorkspaceSpecsPage from '@/app/(app)/w/[workspace]/specs/page';
import WorkspaceUsagePage from '@/app/(app)/w/[workspace]/usage/page';
import ProjectLayout from '@/app/(app)/w/[workspace]/projects/[project]/layout';
import ProjectPage from '@/app/(app)/w/[workspace]/projects/[project]/page';
import ProjectTasksPage from '@/app/(app)/w/[workspace]/projects/[project]/tasks/page';
import ProjectDocsPage from '@/app/(app)/w/[workspace]/projects/[project]/docs/page';
import ProjectDiffsPage from '@/app/(app)/w/[workspace]/projects/[project]/diffs/page';
import ProjectCodePage from '@/app/(app)/w/[workspace]/projects/[project]/code/page';
import ProjectClaudePlansPage from '@/app/(app)/w/[workspace]/projects/[project]/claude-plans/page';
import ProjectMemoryPage from '@/app/(app)/w/[workspace]/projects/[project]/memory/page';
import ProjectPrsPage from '@/app/(app)/w/[workspace]/projects/[project]/prs/page';
import ProjectUsagePage from '@/app/(app)/w/[workspace]/projects/[project]/usage/page';
import ProjectMediaPage from '@/app/(app)/w/[workspace]/projects/[project]/media/page';
import WorkspaceMediaPage from '@/app/(app)/w/[workspace]/media/page';
import ProjectModPage from '@/app/(app)/w/[workspace]/projects/[project]/mods/[modId]/page';

function NotFound({ path }: { path: string }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 py-20">
      <p className="text-sm font-medium">Page not found</p>
      <p className="text-xs text-muted-foreground">
        No view for <span className="font-mono">{path}</span>
      </p>
    </div>
  );
}

function dispatchProject(section: string | undefined, modId: string | undefined): React.ReactNode {
  switch (section) {
    case undefined:
      return <ProjectPage />;
    case 'tasks':
      return <ProjectTasksPage />;
    case 'docs':
      return <ProjectDocsPage />;
    case 'diffs':
      return <ProjectDiffsPage />;
    case 'code':
      return <ProjectCodePage />;
    case 'claude-plans':
      return <ProjectClaudePlansPage />;
    case 'memory':
      return <ProjectMemoryPage />;
    case 'prs':
      return <ProjectPrsPage />;
    case 'usage':
      return <ProjectUsagePage />;
    case 'media':
      return <ProjectMediaPage />;
    case 'mods':
      return modId ? <ProjectModPage /> : <NotFound path="project/mods" />;
    default:
      return <NotFound path={`project/${section}`} />;
  }
}

function dispatchWorkspace(section: string | undefined): React.ReactNode {
  switch (section) {
    case undefined:
      return <WorkspacePage />;
    case 'tasks':
      return <WorkspaceTasksPage />;
    case 'docs':
      return <WorkspaceDocsPage />;
    case 'memory':
      return <WorkspaceMemoryPage />;
    case 'specs':
      return <WorkspaceSpecsPage />;
    case 'usage':
      return <WorkspaceUsagePage />;
    case 'media':
      return <WorkspaceMediaPage />;
    default:
      return <NotFound path={`workspace/${section}`} />;
  }
}

export const TabContent = memo(function TabContent({ virtualPath }: { virtualPath: string }) {
  const path = virtualPath.split('?')[0];

  if (path.startsWith('/open')) return <OpenPage />;
  if (path === '/inbox') return <InboxRoute />;
  if (path === '/terminals') return <TerminalsRoute />;
  if (path === '/' || path === '') return <HomePage />;
  if (path.startsWith('/t/')) {
    return <TerminalLinkPage sessionId={decodeSessionId(path.slice('/t/'.length))} />;
  }

  const { workspace, project, section, modId } = parseVirtualPath(virtualPath);
  if (!workspace) return <NotFound path={path} />;

  if (project) {
    return (
      <WorkspaceLayout>
        <ProjectLayout>{dispatchProject(section, modId)}</ProjectLayout>
      </WorkspaceLayout>
    );
  }

  return <WorkspaceLayout>{dispatchWorkspace(section)}</WorkspaceLayout>;
});
