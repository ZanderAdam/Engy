'use client';

import { useEffect, useMemo, useState } from 'react';
import { RiCodeLine, RiEyeLine } from '@remixicon/react';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useNonce } from '@/contexts/nonce-context';
import type { LivePageFormat } from '@/lib/file-types';
import { preparePreviewHtml } from '@/lib/html-preview';
import { mdxToPreviewHtml } from '@/lib/mdx-preview';
import { TextFileEditor } from './text-file-editor';

interface LivePageViewProps {
  content: string;
  onSave: (next: string) => void;
  fileName: string;
  format: LivePageFormat;
}

interface PageHtml {
  html: string | null;
  error: string | null;
}

type Mode = 'preview' | 'source';

function ModeToggle({ mode, onToggle }: { mode: Mode; onToggle: () => void }) {
  const isPreview = mode === 'preview';
  const Icon = isPreview ? RiCodeLine : RiEyeLine;
  const label = isPreview ? 'View source' : 'View page';
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onToggle}
          aria-label={label}
          className="flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
        >
          <Icon className="size-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        <p>{label}</p>
      </TooltipContent>
    </Tooltip>
  );
}

function usePageHtml(source: string, format: LivePageFormat): PageHtml {
  const [mdxPage, setMdxPage] = useState<PageHtml>({ html: null, error: null });

  useEffect(() => {
    if (format !== 'mdx') return;
    let cancelled = false;
    mdxToPreviewHtml(source).then(
      (html) => {
        if (!cancelled) setMdxPage({ html, error: null });
      },
      (error: unknown) => {
        if (cancelled) return;
        setMdxPage({ html: null, error: error instanceof Error ? error.message : String(error) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [source, format]);

  return format === 'html' ? { html: source, error: null } : mdxPage;
}

export function LivePageView({ content, onSave, fileName, format }: LivePageViewProps) {
  const [mode, setMode] = useState<Mode>('preview');
  const [draft, setDraft] = useState(content);
  const [loadedContent, setLoadedContent] = useState(content);
  const nonce = useNonce();
  const { html, error } = usePageHtml(draft, format);
  const srcDoc = useMemo(
    () => (html === null ? null : preparePreviewHtml(html, nonce)),
    [html, nonce],
  );

  // A saved edit reaches `content` only after the write and refetch finish; the
  // draft keeps a quick toggle from showing, and re-saving, the old text.
  if (content !== loadedContent) {
    setLoadedContent(content);
    setDraft(content);
  }

  function handleSave(next: string) {
    setDraft(next);
    onSave(next);
  }

  function toggle() {
    setMode((current) => (current === 'preview' ? 'source' : 'preview'));
  }

  if (mode === 'source') {
    return (
      <TextFileEditor
        content={draft}
        onSave={handleSave}
        fileName={fileName}
        headerActions={<ModeToggle mode={mode} onToggle={toggle} />}
      />
    );
  }

  return (
    <div className="flex h-full w-full flex-col">
      <div className="flex items-center justify-between border-b border-border px-3 py-1.5">
        <span className="truncate text-xs text-muted-foreground">{fileName}</span>
        <TooltipProvider delayDuration={300}>
          <ModeToggle mode={mode} onToggle={toggle} />
        </TooltipProvider>
      </div>
      <PageFrame fileName={fileName} srcDoc={srcDoc} error={error} />
    </div>
  );
}

function PageFrame({
  fileName,
  srcDoc,
  error,
}: {
  fileName: string;
  srcDoc: string | null;
  error: string | null;
}) {
  if (error) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-20">
        <p className="text-sm font-medium">Failed to render {fileName}</p>
        <p className="font-mono text-xs text-muted-foreground">{error}</p>
      </div>
    );
  }
  if (srcDoc === null) {
    return (
      <div className="flex items-center justify-center py-20">
        <p className="text-sm text-muted-foreground">Rendering...</p>
      </div>
    );
  }
  return (
    <iframe
      title={fileName}
      sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
      srcDoc={srcDoc}
      className="min-h-0 w-full flex-1 border-0 bg-white"
    />
  );
}
