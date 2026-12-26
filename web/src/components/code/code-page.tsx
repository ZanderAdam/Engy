'use client';

import { useEffect, useMemo, useState } from 'react';
import { RiFileSearchLine, RiGitBranchLine } from '@remixicon/react';
import { trpc } from '@/lib/trpc';
import { DynamicMonacoCodeEditor } from '@/components/editor/dynamic-monaco-editors';
import { useAutoSave } from '@/components/diff/use-auto-save';
import { RepoSelector } from '@/components/diff/repo-selector';
import { WorktreeSelector } from '@/components/diff/worktree-selector';
import type { WorktreeSelection } from '@/components/diff/worktree-selector';
import { RepoFileTree } from '@/components/code/repo-file-tree';
import { ThreePanelLayout } from '@/components/layout/three-panel-layout';
import { shortcutText, useShortcut } from '@/lib/shortcuts';
import { useIsMobile } from '@/hooks/use-mobile';
import { useProjectWorktreeMap } from '@/hooks/use-project-worktree-map';
import { Button } from '@/components/ui/button';
import { getLanguageFromPath } from '@/components/editor/language-map';
import { fileView, galleryFolder, galleryTabPath } from '@/components/docs/doc-view';
import { GalleryTab } from '@/components/media/gallery-tab';
import { FileMediaViewer } from '@/components/media/file-media-viewer';
import { UnsupportedFilePreview } from '@/components/editor/unsupported-file-preview';
import type { CursorPosition } from '@/components/editor/monaco-code-editor';
import { EditorTabsBar } from '@/components/editor/editor-tabs';
import { useEditorTabs } from '@/components/editor/use-editor-tabs';
import { EditorStatusBar } from './editor-status-bar';
import { QuickOpen } from './quick-open';
import {
  codeStateKey,
  parseCodeState,
  serializeCodeState,
  type CodePageState,
} from './code-page-state';

const SIDEBAR_CONFIG = {
  defaultWidth: 280,
  minWidth: 180,
  maxWidth: 900,
  storageKey: 'engy-code-sidebar-width',
} as const;

interface CodePageProps {
  workspaceSlug: string;
  projectSlug?: string;
}

function loadCodeState(workspaceSlug: string, projectSlug: string | undefined): CodePageState {
  try {
    return parseCodeState(localStorage.getItem(codeStateKey(workspaceSlug, projectSlug)));
  } catch {
    return parseCodeState(null);
  }
}

export function CodePage({ workspaceSlug, projectSlug }: CodePageProps) {
  const [initialState] = useState(() => loadCodeState(workspaceSlug, projectSlug));

  const isMobile = useIsMobile();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [prevIsMobile, setPrevIsMobile] = useState(false);
  if (isMobile !== prevIsMobile) {
    setPrevIsMobile(isMobile);
    setSidebarCollapsed(isMobile);
  }

  const [userSelectedRepo, setUserSelectedRepo] = useState<string | null>(initialState.repo);
  const [userSelectedWorktree, setUserSelectedWorktree] = useState<WorktreeSelection>(null);
  const tabs = useEditorTabs({
    tabs: initialState.tabs,
    active: initialState.active,
    history: initialState.active ? [initialState.active] : [],
    historyIndex: initialState.active ? 0 : -1,
  });
  const [wordWrap, setWordWrap] = useState(initialState.wordWrap);
  const [minimap, setMinimap] = useState(initialState.minimap);
  const [quickOpenOpen, setQuickOpenOpen] = useState(false);
  const [cursor, setCursor] = useState<CursorPosition | null>(null);

  const selectedFile = tabs.active;
  const kind = selectedFile ? fileView(selectedFile) : null;
  const galleryTabs = tabs.state.tabs.filter((tab) => fileView(tab) === 'gallery');
  const isTextFile = kind === 'markdown' || kind === 'text';

  // Persist repo, open tabs and view prefs together whenever any change.
  useEffect(() => {
    try {
      localStorage.setItem(
        codeStateKey(workspaceSlug, projectSlug),
        serializeCodeState({
          repo: userSelectedRepo,
          tabs: tabs.state.tabs,
          active: tabs.state.active,
          wordWrap,
          minimap,
        }),
      );
    } catch {
      // localStorage may be full or unavailable
    }
  }, [userSelectedRepo, tabs.state, wordWrap, minimap, workspaceSlug, projectSlug]);

  const { data: workspace } = trpc.workspace.get.useQuery({ slug: workspaceSlug });
  const { data: taskGroups } = trpc.taskGroup.list.useQuery(
    { workspaceId: workspace?.id ?? 0 },
    { enabled: !!workspace },
  );
  const { data: project } = trpc.project.getBySlug.useQuery(
    { workspaceId: workspace?.id ?? 0, slug: projectSlug ?? '' },
    { enabled: !!workspace && !!projectSlug },
  );

  const { branch: projectWorktreeBranch, repoMap: worktreeRepoMap } = useProjectWorktreeMap({
    projectId: project?.id,
    combined: workspace?.combinedWorktrees,
  });

  // When a project-level worktree activates (via `?wt`), drop any local per-repo
  // WorktreeSelector choice so clearing `?wt` later doesn't resurrect a stale
  // selection. "Set state during render" per React's props-sync guidance.
  const [prevProjectWtBranch, setPrevProjectWtBranch] = useState<string | null>(
    projectWorktreeBranch,
  );
  if (projectWorktreeBranch !== prevProjectWtBranch) {
    setPrevProjectWtBranch(projectWorktreeBranch);
    if (projectWorktreeBranch) setUserSelectedWorktree(null);
  }

  const allRepos = useMemo(() => {
    const repoSet = new Set<string>();
    if (taskGroups) {
      for (const group of taskGroups) {
        const repos = group.repos as string[] | null;
        if (repos) repos.forEach((r) => repoSet.add(r));
      }
    }
    if (workspace) {
      const repos = workspace.repos as string[] | null;
      if (repos) repos.forEach((r) => repoSet.add(r));
      if (workspace.docsDir) repoSet.add(workspace.docsDir);
    }
    return [...repoSet];
  }, [workspace, taskGroups]);

  const selectedRepo = userSelectedRepo ?? (allRepos.length > 0 ? allRepos[0] : null);

  // A project-level worktree (`?wt`) overrides the local per-repo selector; when
  // none is active the user's WorktreeSelector choice applies. Restricted to
  // local worktrees (no `coderWorkspace`) since the tree reads via `file.listDir`.
  const selectedWorktree: WorktreeSelection = useMemo(() => {
    if (projectWorktreeBranch && selectedRepo) {
      const worktreePath = worktreeRepoMap.get(selectedRepo);
      return worktreePath ? { worktreePath } : null;
    }
    return userSelectedWorktree;
  }, [projectWorktreeBranch, worktreeRepoMap, selectedRepo, userSelectedWorktree]);

  // The worktree-effective root for `selectedRepo`. Falls back to the main path
  // when no worktree is selected.
  const effectiveRoot = selectedWorktree?.worktreePath ?? selectedRepo;

  // Reset the open tabs when the effective root changes — the remembered relative
  // paths may not exist under the new root. Uses the "set state during render"
  // pattern per React's set-state-in-effect rule.
  const [prevEffectiveRoot, setPrevEffectiveRoot] = useState<string | null>(effectiveRoot);
  if (effectiveRoot !== prevEffectiveRoot) {
    setPrevEffectiveRoot(effectiveRoot);
    tabs.reset();
    setCursor(null);
  }

  // Pass repoDir = main repo (preserves identity), worktreePath = the selected
  // worktree (only when one is active). Symmetric with the Diffs page.
  const overrideWorktreePath = selectedWorktree?.worktreePath;

  const { data: fileData } = trpc.file.read.useQuery(
    {
      repoDir: selectedRepo!,
      filePath: selectedFile!,
      worktreePath: overrideWorktreePath,
    },
    { enabled: !!selectedRepo && isTextFile, retry: false },
  );

  const { status: saveStatus, save } = useAutoSave(selectedRepo, selectedFile, overrideWorktreePath);

  // The status bar cursor belongs to the previous file until Monaco emits a new
  // position; reset it on every tab switch so it never shows a stale Ln/Col.
  const [prevSelectedFile, setPrevSelectedFile] = useState<string | null>(selectedFile);
  if (selectedFile !== prevSelectedFile) {
    setPrevSelectedFile(selectedFile);
    setCursor(null);
  }

  const handleRepoChange = (repo: string) => {
    setUserSelectedRepo(repo);
    setUserSelectedWorktree(null);
    tabs.reset();
  };

  useShortcut('quickOpen', () => setQuickOpenOpen(true), !!effectiveRoot);

  const language = selectedFile ? getLanguageFromPath(selectedFile) : '';

  return (
    <div className="flex flex-1 min-h-0 flex-col">
      <div className="flex items-center gap-2 overflow-x-auto border-b border-border px-3 py-1.5">
        <div className="flex shrink-0 items-center gap-2">
          <RepoSelector
            repos={allRepos}
            selectedRepo={selectedRepo ?? ''}
            onSelectRepo={handleRepoChange}
          />
          {selectedRepo && !projectWorktreeBranch && (
            <WorktreeSelector
              workspaceSlug={workspaceSlug}
              repoDir={selectedRepo}
              value={userSelectedWorktree}
              onChange={setUserSelectedWorktree}
              localOnly
            />
          )}
          {projectWorktreeBranch && (
            <div className="flex shrink-0 items-center gap-1 border-b border-border px-3 py-2 text-xs text-muted-foreground">
              <RiGitBranchLine className="size-3" />
              <span>on</span>
              <span className="font-mono text-foreground">{projectWorktreeBranch}</span>
            </div>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="h-7 gap-1.5 text-xs text-muted-foreground"
            disabled={!effectiveRoot}
            onClick={() => setQuickOpenOpen(true)}
          >
            <RiFileSearchLine className="size-3.5" />
            Go to File
            <kbd className="ml-1 hidden rounded-sm bg-muted px-1 text-[10px] sm:inline">
              {shortcutText('quickOpen')}
            </kbd>
          </Button>
        </div>
        <div className="ml-auto shrink-0">
          {saveStatus !== 'idle' && (
            <span className="text-[10px] text-muted-foreground">
              {saveStatus === 'saving' ? 'Saving...' : saveStatus === 'saved' ? 'Saved' : 'Error'}
            </span>
          )}
        </div>
      </div>

      <ThreePanelLayout
        className="flex-1 min-h-0"
        left={SIDEBAR_CONFIG}
        isMobile={isMobile}
        leftCollapsed={sidebarCollapsed}
        onLeftCollapsedChange={setSidebarCollapsed}
        leftContent={
          effectiveRoot && selectedRepo ? (
            <RepoFileTree
              key={effectiveRoot}
              rootDir={effectiveRoot}
              repoDir={selectedRepo}
              worktreePath={overrideWorktreePath}
              selectedFile={selectedFile}
              onSelectFile={tabs.open}
            />
          ) : (
            <div className="flex h-full items-center justify-center">
              <p className="text-xs text-muted-foreground">No repository selected</p>
            </div>
          )
        }
        centerContent={
          <>
            <EditorTabsBar tabs={tabs} />

            <div className="flex-1 min-h-0">
              {/* Hidden, not removed: the zoom, the selection and a typed comment stay. */}
              {effectiveRoot &&
                galleryTabs.map((tab) => (
                  <div key={tab} className="h-full" hidden={tab !== selectedFile}>
                    <GalleryTab
                      rootDir={effectiveRoot}
                      folder={galleryFolder(tab)}
                      active={tab === selectedFile}
                      visible={tab === selectedFile}
                    />
                  </div>
                ))}
              {!selectedFile || !effectiveRoot ? (
                <div className="flex h-full items-center justify-center">
                  <p className="text-sm text-muted-foreground">Select a file to edit</p>
                </div>
              ) : kind === 'gallery' ? null : kind === 'media' ? (
                <FileMediaViewer
                  rootDir={effectiveRoot}
                  filePath={selectedFile}
                  onOpenFile={tabs.replace}
                  onOpenGallery={(folder) => tabs.open(galleryTabPath(folder))}
                />
              ) : kind === 'binary' ? (
                <UnsupportedFilePreview fileName={selectedFile.split('/').pop() ?? selectedFile} />
              ) : (
                <DynamicMonacoCodeEditor
                  content={fileData?.content ?? ''}
                  filePath={selectedFile}
                  repoRoot={effectiveRoot}
                  wordWrap={wordWrap}
                  minimap={minimap}
                  onChange={(value) => save(value)}
                  onCursorChange={setCursor}
                />
              )}
            </div>

            {selectedFile && kind !== 'gallery' && (
              <EditorStatusBar
                language={language}
                cursor={cursor}
                wordWrap={wordWrap}
                minimap={minimap}
                onToggleWordWrap={() => setWordWrap((v) => !v)}
                onToggleMinimap={() => setMinimap((v) => !v)}
              />
            )}
          </>
        }
      />

      {effectiveRoot && (
        <QuickOpen
          open={quickOpenOpen}
          onOpenChange={setQuickOpenOpen}
          rootDir={effectiveRoot}
          onSelectFile={tabs.open}
        />
      )}
    </div>
  );
}
