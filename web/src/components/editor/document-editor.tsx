"use client";

import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { useTheme } from "next-themes";
import {
  useCreateBlockNote,
  BlockNoteViewEditor,
  ThreadsSidebar,
  FloatingComposerController,
  SuggestionMenuController,
  getDefaultReactSlashMenuItems,
} from "@blocknote/react";
import type { DefaultReactSuggestionItem } from "@blocknote/react";
import { BlockNoteView } from "@blocknote/shadcn";
import { BlockNoteSchema, defaultBlockSpecs, defaultStyleSpecs } from "@blocknote/core";
import { CommentsExtension } from "@blocknote/core/comments";
import type { User } from "@blocknote/core/comments";
import "@blocknote/shadcn/style.css";
import "@blocknote/react/style.css";
import { Button } from "@/components/ui/button";
import {
  RiFileCopyLine,
  RiCheckLine,
  RiChat3Line,
  RiChatNewLine,
  RiCloseLine,
  RiDownloadLine,
  RiRefreshLine,
} from "@remixicon/react";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { InMemoryThreadStore, DefaultThreadStoreAuth } from "./thread-store";
import type { CommentStore } from "./thread-store";
import { anchorForRange, snapshotAnchors } from "./comments/snapshot";
import { reconcileAnchors } from "./comments/reconcile";
import { countThreads, type ThreadCounts } from "./comments/thread-counts";
import { liveToggleSlot } from "./comments/live-toggle-slot";
import { CommentModeController } from "./comments/comment-mode";
import { cn } from "@/lib/utils";
import { formatCommentsForExport } from "@/lib/doc-feedback";
import { SendToTerminalButton } from "../terminal/send-to-terminal-button";
import { LiveCommentsToggle } from "../terminal/live-comments-toggle";
import { useCommentDelivery } from "@/hooks/use-comment-delivery";
import { trpc } from "@/lib/trpc";
import { copyToClipboard } from "@/lib/clipboard";
import { useIsMobile } from "@/hooks/use-mobile";
import { stripFrontmatter } from "./frontmatter";
import { normalizeMarkdown } from "./remark-normalize";
import { isPlainPrimaryClick } from "./is-plain-click";
import { createDebouncedSave } from "./debounced-save";
import { useOnServerEvent } from "@/contexts/events-context";
import { mermaidBlockSpec } from "./mermaid/block";
import { insertMermaidItem } from "./mermaid/slash-menu";
import { codeBlockToMermaid, mermaidToCodeBlock } from "./mermaid/markdown-bridge";
import { extractOutline, type OutlineHeading } from "../docs/doc-outline";

const schema = BlockNoteSchema.create({
  blockSpecs: {
    ...defaultBlockSpecs,
    mermaid: mermaidBlockSpec(),
  },
});

const commentEditorSchema = BlockNoteSchema.create({
  blockSpecs: {
    paragraph: defaultBlockSpecs.paragraph,
    heading: defaultBlockSpecs.heading,
    bulletListItem: defaultBlockSpecs.bulletListItem,
    numberedListItem: defaultBlockSpecs.numberedListItem,
    checkListItem: defaultBlockSpecs.checkListItem,
    codeBlock: defaultBlockSpecs.codeBlock,
    quote: defaultBlockSpecs.quote,
  },
  styleSpecs: {
    bold: defaultStyleSpecs.bold,
    italic: defaultStyleSpecs.italic,
    underline: defaultStyleSpecs.underline,
    strike: defaultStyleSpecs.strike,
    code: defaultStyleSpecs.code,
  },
});

export { EngyThreadStore } from "./thread-store";

function simpleHash(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
  }
  return hash;
}

const USER_ID = "local-user";
const LOCAL_USER: User = { id: USER_ID, username: "You", avatarUrl: "" };

async function resolveUsers(userIds: string[]): Promise<User[]> {
  return userIds.map((id) =>
    id === USER_ID ? LOCAL_USER : { id, username: id, avatarUrl: "" },
  );
}

interface DocumentEditorProps {
  /** Initial markdown content */
  initialMarkdown: string;
  /** Called on autosave with markdown content */
  onSave: (markdown: string) => void;
  /** Enable inline comments (default: false) */
  comments?: boolean;
  /** External thread store (persists across editor remounts) */
  threadStore?: CommentStore;
  /** File path displayed in comment exports */
  filePath?: string;
  /** Directories to index for @ file mentions */
  mentionDirs?: string[];
  /** Called with the document's headings on load and on every edit. */
  onOutlineChange?: (headings: OutlineHeading[]) => void;
  /** Reload the document from its source (e.g. re-read the file from disk). */
  onRefresh?: () => void;
  /** Called with a clicked link's raw href. Return true when handled to skip the browser default. */
  onLinkClick?: (href: string) => boolean;
}

/** Imperative handle for DocumentEditor. Callers hold a ref to flush pending saves. */
export interface DocumentEditorHandle {
  /**
   * Cancel any pending debounced autosave, synchronously extract the current
   * markdown, invoke `onSave` with it, and return the content. Used when
   * downstream actions (publish, push to agent, etc.) need the latest content
   * without waiting for the autosave debounce.
   */
  flush: () => string;
  /** Scroll the editor so the heading with the given block id is at the top. */
  scrollToHeading: (headingId: string) => void;
}

const AUTOSAVE_DELAY_MS = 1500;

export const DocumentEditor = forwardRef<DocumentEditorHandle, DocumentEditorProps>(function DocumentEditor({
  initialMarkdown,
  onSave,
  comments = false,
  threadStore: externalThreadStore,
  filePath,
  mentionDirs,
  onOutlineChange,
  onRefresh,
  onLinkClick,
}, handleRef) {
  const { resolvedTheme } = useTheme();
  const lastLoadedHashRef = useRef<number | null>(null);
  const lastContentHashRef = useRef<number | null>(null);
  const frontmatterRef = useRef('');
  const [threadCounts, setThreadCounts] = useState<ThreadCounts>({ open: 0, resolved: 0 });
  const [commentFilter, setCommentFilter] = useState<'open' | 'resolved'>('open');
  const hasThreads = threadCounts.open + threadCounts.resolved > 0;
  const isMobile = useIsMobile();
  const [commentsCollapsed, setCommentsCollapsed] = useState(isMobile);
  const [commentModeOn, setCommentModeOn] = useState(false);
  const commentModeActive = comments && isMobile && commentModeOn;
  const editorSurfaceRef = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  const [copiedMarkdown, setCopiedMarkdown] = useState(false);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'unsaved' | 'saved'>('idle');
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const markSaved = useCallback(() => {
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    setSaveStatus('saved');
    savedTimerRef.current = setTimeout(() => setSaveStatus('idle'), 2000);
  }, []);
  const onSaveRef = useRef(onSave);
  useEffect(() => { onSaveRef.current = onSave; }, [onSave]);
  const onOutlineChangeRef = useRef(onOutlineChange);
  useEffect(() => { onOutlineChangeRef.current = onOutlineChange; }, [onOutlineChange]);

  const internalStore = useMemo(() => {
    const auth = new DefaultThreadStoreAuth(USER_ID, 'editor');
    return new InMemoryThreadStore(USER_ID, auth);
  }, []);

  const threadStore: CommentStore = externalThreadStore ?? internalStore;

  useEffect(() => {
    const recount = () => setThreadCounts(countThreads(threadStore.getThreads().values()));
    recount();
    return threadStore.subscribe(recount);
  }, [threadStore]);

  // An agent replying over MCP writes straight to the DB, behind this store's
  // local state.
  useOnServerEvent("COMMENT_CHANGE", (payload) => {
    if (payload.documentPath === threadStore.documentPath) void threadStore.refresh?.();
  });

  const utils = trpc.useUtils();
  const mentionDirsRef = useRef(mentionDirs);
  useEffect(() => { mentionDirsRef.current = mentionDirs; }, [mentionDirs]);

  const editor = useCreateBlockNote(
    {
      schema,
      extensions: comments ? [CommentsExtension({ threadStore, resolveUsers, schema: commentEditorSchema })] : undefined,
    },
    [threadStore],
  );

  const fetchTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const getMentionItems = useCallback(
    (query: string): Promise<DefaultReactSuggestionItem[]> => {
      const dirs = mentionDirsRef.current;
      if (!dirs || dirs.length === 0) return Promise.resolve([]);

      if (fetchTimeoutRef.current) clearTimeout(fetchTimeoutRef.current);

      return new Promise((resolve) => {
        fetchTimeoutRef.current = setTimeout(async () => {
          try {
            const { results } = await utils.dir.searchRepoFiles.fetch({
              dirs,
              query,
              limit: 20,
            });

            resolve(
              results.map(({ label, path: filePath }) => {
                const fullPath = `${label}/${filePath}`;
                return {
                  title: fullPath,
                  group: label,
                  onItemClick: () => {
                    editor.insertInlineContent([
                      { type: 'text', text: fullPath, styles: {} },
                      ' ',
                    ]);
                  },
                };
              }),
            );
          } catch {
            resolve([]);
          }
        }, 200);
      });
    },
    [utils, editor],
  );

  const readyRef = useRef(false);

  const emitOutline = useCallback(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    onOutlineChangeRef.current?.(extractOutline(editor.document as any));
  }, [editor]);

  const getCurrentMarkdown = useCallback(() => {
    return normalizeMarkdown(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      editor.blocksToMarkdownLossy(mermaidToCodeBlock(editor.document as any) as any),
    );
  }, [editor]);

  const getFileText = useCallback(
    () => frontmatterRef.current + getCurrentMarkdown(),
    [getCurrentMarkdown],
  );

  const persist = useCallback((): string => {
    const markdown = getCurrentMarkdown();
    const full = frontmatterRef.current + markdown;
    if (comments) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      snapshotAnchors((editor as any)._tiptapEditor.state.doc, threadStore, full);
    }
    const contentHash = simpleHash(markdown);
    if (contentHash === lastContentHashRef.current) {
      setSaveStatus('idle');
      return full;
    }
    lastContentHashRef.current = contentHash;
    lastLoadedHashRef.current = contentHash;
    onSaveRef.current(full);
    markSaved();
    return full;
  }, [editor, comments, threadStore, markSaved, getCurrentMarkdown]);

  const persistRef = useRef(persist);
  useEffect(() => { persistRef.current = persist; }, [persist]);
  const autosave = useMemo(
    () => createDebouncedSave(() => persistRef.current(), AUTOSAVE_DELAY_MS),
    [],
  );

  useEffect(() => {
    if (initialMarkdown == null) return;
    const { header, body } = stripFrontmatter(initialMarkdown);
    frontmatterRef.current = header;

    const hash = simpleHash(body);
    if (lastLoadedHashRef.current === hash) return;
    // Own save roundtripped back via file watcher — skip disruptive reload
    if (lastContentHashRef.current === hash) {
      lastLoadedHashRef.current = hash;
      return;
    }

    lastLoadedHashRef.current = hash;
    lastContentHashRef.current = hash;
    readyRef.current = false;
    if (autosave.pending) {
      autosave.cancel();
      setSaveStatus('idle');
    }

    async function loadContent() {
      const blocks = editor.tryParseMarkdownToBlocks(body);
      const transformed = codeBlockToMermaid(blocks);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      editor.replaceBlocks(editor.document, transformed as any);
      if (comments) {
        await threadStore.ready;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        reconcileAnchors((editor as any)._tiptapEditor, threadStore);
      }
      emitOutline();
      setTimeout(() => { readyRef.current = true; }, 500);
    }
    loadContent();
  }, [editor, initialMarkdown, comments, threadStore, emitOutline, autosave]);

  const handleChange = useCallback(() => {
    if (!readyRef.current) return;
    emitOutline();
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    setSaveStatus('unsaved');
    autosave.schedule();
  }, [emitOutline, autosave]);

  useImperativeHandle(
    handleRef,
    () => ({
      flush: () => {
        autosave.cancel();
        if (!readyRef.current) {
          setSaveStatus('idle');
          return frontmatterRef.current;
        }
        return persist();
      },
      scrollToHeading: (headingId: string) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const dom = (editor as any)._tiptapEditor?.view?.dom as HTMLElement | undefined;
        const el = dom?.querySelector(`[data-id="${CSS.escape(headingId)}"]`);
        el?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      },
    }),
    [editor, autosave, persist],
  );

  const getFormattedComments = useCallback(() => {
    const threads = threadStore.getThreads();
    if (threads.size === 0) return '';
    return formatCommentsForExport({ threads, markdown: getFileText(), filePath });
  }, [threadStore, getFileText, filePath]);

  const commentScope = useMemo(
    () =>
      threadStore.documentPath
        ? { workspaceSlug: threadStore.workspaceSlug, documentPath: threadStore.documentPath }
        : null,
    [threadStore],
  );
  const commentDelivery = useCommentDelivery(commentScope);

  const handleSendComments = useCallback(() => {
    commentDelivery.send({ markdown: getFileText(), filePath });
  }, [commentDelivery, getFileText, filePath]);

  const commentsPanelOpen = comments && hasThreads && !commentsCollapsed;
  const liveSlot = liveToggleSlot({
    commentable: comments && !!commentScope,
    hasThreads,
    panelCollapsed: commentsCollapsed,
  });
  const liveToggle = (
    <LiveCommentsToggle
      live={!!commentDelivery.liveSessionId}
      liveLabel={commentDelivery.liveLabel}
      terminalActive={commentDelivery.terminalActive}
      busy={commentDelivery.isTogglingLive}
      onToggle={() => commentDelivery.toggleLive(filePath)}
    />
  );

  const handleCopyComments = useCallback(() => {
    const formatted = getFormattedComments();
    if (!formatted) return;

    copyToClipboard(formatted).then((ok) => {
      if (!ok) return;
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }, [getFormattedComments]);

  const handleCopyMarkdown = useCallback(() => {
    copyToClipboard(getCurrentMarkdown()).then((ok) => {
      if (!ok) return;
      setCopiedMarkdown(true);
      setTimeout(() => setCopiedMarkdown(false), 2000);
    });
  }, [getCurrentMarkdown]);

  const handleDownloadMarkdown = useCallback(() => {
    const markdown = getCurrentMarkdown();
    const filename = filePath ? filePath.split('/').pop() ?? 'document.md' : 'document.md';
    const blob = new Blob([markdown], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename.endsWith('.md') ? filename : `${filename}.md`;
    a.click();
    URL.revokeObjectURL(url);
  }, [getCurrentMarkdown, filePath]);

  useEffect(() => {
    return () => {
      autosave.flushPending();
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    };
  }, [autosave]);

  useEffect(() => {
    if (!comments) return;
    threadStore.anchorSource = () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { doc, selection } = (editor as any)._tiptapEditor.state;
      return anchorForRange(doc, selection.from, selection.to, getFileText());
    };
    return () => {
      threadStore.anchorSource = null;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      snapshotAnchors((editor as any)._tiptapEditor.state.doc, threadStore, getFileText());
    };
  }, [editor, comments, threadStore, getFileText]);

  return (
    <BlockNoteView
      editor={editor}
      onChange={handleChange}
      theme={resolvedTheme === 'dark' ? 'dark' : 'light'}
      renderEditor={false}
      comments={false}
      slashMenu={false}
      editable={!commentModeActive}
      formattingToolbar={!commentModeActive}
      sideMenu={!commentModeActive}
    >
      {comments && !commentModeActive && <FloatingComposerController />}
      {mentionDirs && mentionDirs.length > 0 && (
        <SuggestionMenuController
          triggerCharacter="@"
          getItems={getMentionItems}
          minQueryLength={1}
        />
      )}
      <SuggestionMenuController
        triggerCharacter="/"
        getItems={async (query) => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const defaults = getDefaultReactSlashMenuItems(editor as any);
          // Mermaid uses its own "Diagrams" group so it can't collide with
          // any default group (BlockNote uses each group name as a React key
          // for the menu's section label, so reusing an existing group on a
          // non-contiguous item would produce duplicate-key warnings).
          const items: DefaultReactSuggestionItem[] = [
            ...defaults,
            insertMermaidItem(editor),
          ];
          if (!query) return items;
          const q = query.toLowerCase();
          return items.filter((item) => {
            if (item.title.toLowerCase().includes(q)) return true;
            const aliases = (item as { aliases?: string[] }).aliases;
            return aliases?.some((a) => a.toLowerCase().includes(q)) ?? false;
          });
        }}
      />
      <div className="relative flex w-full h-full overflow-hidden">
        <div
          ref={editorSurfaceRef}
          className={cn(
            "relative flex-1 min-w-[280px] overflow-hidden",
            commentModeActive && "select-none [-webkit-touch-callout:none]",
          )}
          onClickCapture={(event) => {
            if (commentModeActive || !onLinkClick || !(event.target instanceof Element)) return;
            if (!isPlainPrimaryClick(event)) return;
            const href = event.target.closest('a')?.getAttribute('href');
            if (href && onLinkClick(href)) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
        >
          <div className={cn("h-full overflow-y-auto", commentModeActive && "pb-24")}>
            <BlockNoteViewEditor />
          </div>
          {commentModeActive && (
            <CommentModeController editor={editor} surfaceRef={editorSurfaceRef} />
          )}
          {saveStatus !== 'idle' && (
            <span
              role="status"
              className={cn(
                "absolute right-3 text-xs text-muted-foreground/70 animate-in fade-in duration-200",
                commentModeActive ? "bottom-20" : "bottom-3",
              )}
            >
              {saveStatus === 'unsaved' ? 'Unsaved changes' : 'Saved'}
            </span>
          )}
          <TooltipProvider delayDuration={300}>
            <div className="absolute top-2 right-2 z-10 flex items-center gap-1 rounded-sm border border-border bg-background/80 backdrop-blur px-1 py-0.5">
              {liveSlot === 'toolbar' && liveToggle}
              {comments && isMobile && (
                <Button
                  variant={commentModeOn ? 'secondary' : 'ghost'}
                  size="sm"
                  aria-pressed={commentModeOn}
                  onClick={() => setCommentModeOn((on) => !on)}
                  className="h-9 gap-1 px-3 text-sm"
                >
                  <RiChatNewLine className="size-3.5" />
                  {commentModeOn ? 'Done' : 'Comment'}
                </Button>
              )}
              {comments && hasThreads && commentsCollapsed && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setCommentsCollapsed(false)}
                      className="h-6 w-6 p-0 text-muted-foreground"
                    >
                      <RiChat3Line className="size-3" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">
                    <p>Show comments</p>
                  </TooltipContent>
                </Tooltip>
              )}
              {onRefresh && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={onRefresh}
                      className="h-6 w-6 p-0 text-muted-foreground"
                    >
                      <RiRefreshLine className="size-3" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">
                    <p>Reload from disk</p>
                  </TooltipContent>
                </Tooltip>
              )}
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={handleCopyMarkdown}
                    className="h-6 w-6 p-0 text-muted-foreground"
                  >
                    {copiedMarkdown ? (
                      <RiCheckLine className="size-3 text-green-500" />
                    ) : (
                      <RiFileCopyLine className="size-3" />
                    )}
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  <p>{copiedMarkdown ? 'Copied!' : 'Copy markdown'}</p>
                </TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={handleDownloadMarkdown}
                    className="h-6 w-6 p-0 text-muted-foreground"
                  >
                    <RiDownloadLine className="size-3" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  <p>Download markdown</p>
                </TooltipContent>
              </Tooltip>
            </div>
          </TooltipProvider>
        </div>
        {commentsPanelOpen && (
          <div className="overflow-y-auto max-md:absolute max-md:inset-0 max-md:z-[60] max-md:bg-background md:w-80 md:border-l md:border-border md:shrink-0">
            <div className="p-3 border-b border-border flex flex-wrap items-center justify-between gap-y-1">
              <div className="flex items-center gap-1">
                {(['open', 'resolved'] as const).map((filter) => (
                  <Button
                    key={filter}
                    variant={commentFilter === filter ? 'secondary' : 'ghost'}
                    size="sm"
                    aria-pressed={commentFilter === filter}
                    onClick={() => setCommentFilter(filter)}
                    className="h-6 px-2 text-xs capitalize"
                  >
                    {filter} ({threadCounts[filter]})
                  </Button>
                ))}
              </div>
              <div className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={handleCopyComments}
                  className="h-6 px-2 text-xs"
                >
                  {copied ? (
                    <>
                      <RiCheckLine className="size-3 mr-1" />
                      Copied
                    </>
                  ) : (
                    <>
                      <RiFileCopyLine className="size-3 mr-1" />
                      Copy All
                    </>
                  )}
                </Button>
                {commentScope && (
                  <>
                    <SendToTerminalButton
                      onClick={handleSendComments}
                      disabled={!commentDelivery.terminalActive || commentDelivery.isSending}
                    />
                    {liveSlot === 'panel' && liveToggle}
                  </>
                )}
                <TooltipProvider delayDuration={300}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setCommentsCollapsed(true)}
                        className="h-6 px-1.5 text-xs text-muted-foreground"
                      >
                        <RiCloseLine className="size-3" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom">
                      <p>Collapse comments</p>
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </div>
            </div>
            <div className="p-3">
              <ThreadsSidebar filter={commentFilter} sort="position" />
            </div>
          </div>
        )}
      </div>
    </BlockNoteView>
  );
});
