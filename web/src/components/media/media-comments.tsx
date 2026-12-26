'use client';

import { useEffect, useRef, useState } from 'react';
import { RiCheckLine, RiDeleteBinLine, RiArrowGoBackLine } from '@remixicon/react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { AGENT_USER_ID } from '@/lib/comment-feedback';
import { mediaDocumentPath, type MediaRef } from '@/lib/media';
import { formatSeconds, numberThreads, type MediaThread } from '@/lib/media-feedback';
import { cn } from '@/lib/utils';
import type { MediaCommentActions } from './use-media-comments';

function Composer({
  placeholder,
  submitLabel,
  onSubmit,
}: {
  placeholder: string;
  submitLabel: string;
  onSubmit: (text: string) => Promise<boolean>;
}) {
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    if (!text.trim() || saving) return;
    setSaving(true);
    if (await onSubmit(text.trim())) setText('');
    setSaving(false);
  };

  return (
    <div className="flex items-end gap-1">
      <Textarea
        value={text}
        rows={1}
        placeholder={placeholder}
        aria-label={placeholder}
        enterKeyHint="enter"
        className="min-h-8 min-w-0 flex-1 text-base md:text-xs pointer-coarse:min-h-10 pointer-coarse:text-base"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            void submit();
          }
        }}
      />
      {text.trim() && (
        <Button
          size="sm"
          className="pointer-coarse:h-10"
          disabled={saving}
          onClick={() => void submit()}
        >
          {submitLabel}
        </Button>
      )}
    </div>
  );
}

interface ThreadCardProps {
  thread: MediaThread;
  number?: number;
  active: boolean;
  actions: MediaCommentActions;
  onSelect?: () => void;
}

function ThreadCard({ thread, number, active, actions, onSelect }: ThreadCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active) cardRef.current?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  return (
    <div
      ref={cardRef}
      className={cn('flex flex-col gap-1.5 border border-border p-2', active && 'border-ring')}
      data-thread-id={thread.id}
    >
      <div className="flex items-center gap-1">
        <button
          type="button"
          className="flex min-h-6 min-w-0 flex-1 items-center gap-1.5 text-left text-muted-foreground pointer-coarse:min-h-10"
          onClick={onSelect}
        >
          {number !== undefined && (
            <span className="flex size-4 items-center justify-center rounded-full bg-orange-500 text-[10px] font-bold text-black">
              {number}
            </span>
          )}
          <span className="truncate">
            {number === undefined ? 'Whole file' : 'Pin'}
            {thread.time !== undefined && ` at ${formatSeconds(thread.time)}`}
          </span>
        </button>
        <Button
          variant="ghost"
          size="icon-xs"
          className="pointer-coarse:size-10"
          aria-label={thread.resolved ? 'Reopen' : 'Resolve'}
          title={thread.resolved ? 'Reopen' : 'Resolve'}
          onClick={() =>
            void (thread.resolved ? actions.unresolve(thread.id) : actions.resolve(thread.id))
          }
        >
          {thread.resolved ? <RiArrowGoBackLine /> : <RiCheckLine />}
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          className="pointer-coarse:size-10"
          aria-label="Delete comment"
          title="Delete comment"
          onClick={() => void actions.remove(thread.id)}
        >
          <RiDeleteBinLine />
        </Button>
      </div>
      {thread.comments.map((comment) => (
        <div key={comment.id}>
          <span className="text-muted-foreground">
            {comment.userId === AGENT_USER_ID ? 'agent' : 'you'}
            {comment.sentAt && ' · sent'}
          </span>
          <p className="break-words whitespace-pre-wrap">{comment.text}</p>
        </div>
      ))}
      {!thread.resolved && (
        <Composer
          placeholder="Reply"
          submitLabel="Reply"
          onSubmit={(text) => actions.reply(thread.id, text)}
        />
      )}
    </div>
  );
}

interface MediaCommentsProps {
  media: MediaRef;
  threads: MediaThread[];
  actions: MediaCommentActions;
  activeThreadId?: string;
  onSelectThread?: (thread: MediaThread) => void;
}

export function MediaComments({
  media,
  threads,
  actions,
  activeThreadId,
  onSelectThread,
}: MediaCommentsProps) {
  const [showResolved, setShowResolved] = useState(false);
  const documentPath = mediaDocumentPath(media);
  const own = threads.filter((thread) => thread.documentPath === documentPath);
  const numbers = numberThreads(own);
  const resolvedCount = own.filter((thread) => thread.resolved).length;
  const shown = own.filter((thread) => showResolved || !thread.resolved);

  return (
    <div className="flex h-full min-h-0 flex-col text-xs">
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain p-2">
        {shown.length === 0 && (
          <p className="text-muted-foreground">
            No open comments. Use the pin tool to comment on a place.
          </p>
        )}
        {shown.map((thread) => (
          <ThreadCard
            key={thread.id}
            thread={thread}
            number={numbers.get(thread.id)}
            active={thread.id === activeThreadId}
            actions={actions}
            onSelect={onSelectThread && (() => onSelectThread(thread))}
          />
        ))}
        {resolvedCount > 0 && (
          <Button
            variant="ghost"
            size="xs"
            className="self-start pointer-coarse:h-10"
            onClick={() => setShowResolved((value) => !value)}
          >
            {showResolved ? 'Hide' : 'Show'} resolved ({resolvedCount})
          </Button>
        )}
      </div>
      <div className="shrink-0 border-t border-border p-2">
        <Composer
          key={documentPath}
          placeholder="Comment on the whole file"
          submitLabel="Save"
          onSubmit={(text) => actions.add({ documentPath, text })}
        />
      </div>
    </div>
  );
}
