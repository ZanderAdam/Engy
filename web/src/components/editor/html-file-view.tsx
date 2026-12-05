'use client';

import { useMemo, useState } from 'react';
import { RiCodeLine, RiEyeLine } from '@remixicon/react';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useNonce } from '@/contexts/nonce-context';
import { preparePreviewHtml } from '@/lib/html-preview';
import { TextFileEditor } from './text-file-editor';

interface HtmlFileViewProps {
  content: string;
  onSave: (next: string) => void;
  fileName: string;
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

export function HtmlFileView({ content, onSave, fileName }: HtmlFileViewProps) {
  const [mode, setMode] = useState<Mode>('preview');
  const [draft, setDraft] = useState(content);
  const [loadedContent, setLoadedContent] = useState(content);
  const nonce = useNonce();
  const srcDoc = useMemo(() => preparePreviewHtml(draft, nonce), [draft, nonce]);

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
      <iframe
        title={fileName}
        sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
        srcDoc={srcDoc}
        className="min-h-0 w-full flex-1 border-0 bg-white"
      />
    </div>
  );
}
