'use client';

import { useMemo, useState } from 'react';
import { useKeyboardInset } from '@/hooks/use-keyboard-inset';
import { mediaKind } from '@/lib/file-types';
import { mediaDocumentPath, mediaFileUrl, type MediaRef } from '@/lib/media';
import { numberThreads, type MediaThread } from '@/lib/media-feedback';
import { cn } from '@/lib/utils';
import { CommentsPane } from './comments-pane';
import { fileNameOf } from './gallery-layout';
import { isShownAt, pinsFor } from './mark-drawing';
import { MarkInput } from './mark-input';
import { MediaComments } from './media-comments';
import { MediaStage } from './media-stage';
import { MediaToolbar, type MediaToolbarProps } from './media-toolbar';
import { PhoneToolBar, PhoneTopBar } from './phone-bars';
import { useArrowKeys } from './use-arrow-keys';
import { useElementSize, useIsCompact } from './use-element-size';
import { useMarkTools } from './use-mark-tools';
import { useMediaComments } from './use-media-comments';
import { useMediaMarks } from './use-media-marks';
import { useMediaSession } from './use-media-session';
import { useSendMedia } from './use-send-media';
import { useViewport } from './use-viewport';
import { seekTo, useVideoState, VideoControls } from './video-controls';
import { setDrawingPreferences, useDrawingPreferences } from './viewer-preferences';
import { toScreen, type Size } from './viewport';

interface MediaViewerProps {
  media: MediaRef;
  /** Replaces the file URL: a data URI, for folders outside the workspace. */
  src?: string;
  version?: number;
  /** Paths relative to the folder of `media`, for previous and next. */
  siblings?: string[];
  onNavigate?: (path: string) => void;
  onBack?: () => void;
  onOpenGallery?: () => void;
}

interface CommentsChoice {
  /** Null until the user picks: open on a wide screen when there are comments. */
  commentsOpen: boolean | null;
  onCommentsOpen: (open: boolean) => void;
}

export function MediaViewer(props: MediaViewerProps) {
  const [commentsOpen, setCommentsOpen] = useState<boolean | null>(null);
  return (
    <ViewerFile
      key={mediaDocumentPath(props.media)}
      {...props}
      commentsOpen={commentsOpen}
      onCommentsOpen={setCommentsOpen}
    />
  );
}

function ViewerFile({
  media,
  src,
  version,
  siblings,
  onNavigate,
  onBack,
  onOpenGallery,
  commentsOpen: chosenOpen,
  onCommentsOpen,
}: MediaViewerProps & CommentsChoice) {
  const { tool, color } = useDrawingPreferences();
  const documentPath = mediaDocumentPath(media);
  const kind = mediaKind(media.path) ?? 'image';
  const name = fileNameOf(media.path);

  const session = useMediaSession();
  const url = src ?? (session.ready ? mediaFileUrl(media, { version }) : undefined);
  const [content, setContent] = useState<Size | null>(null);
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const videoState = useVideoState(video);
  const currentTime = kind === 'video' ? videoState.time : undefined;
  const viewport = useViewport({ content, dragPan: tool === 'pan' });

  const comments = useMediaComments({ documentPath });
  const marks = useMediaMarks(documentPath);
  const { send, sending, target } = useSendMedia();
  const [activeThreadId, setActiveThreadId] = useState<string>();
  const [size, sizeRef] = useElementSize();
  const compact = useIsCompact(size);
  const keyboardInset = useKeyboardInset();

  const openThreads = comments.threads.filter((thread) => !thread.resolved);
  const commentsOpen = chosenOpen ?? (!compact && openThreads.length > 0);
  const numbers = useMemo(() => numberThreads(comments.threads), [comments.threads]);
  const pins = useMemo(
    () => pinsFor(comments.threads, numbers, currentTime),
    [comments.threads, numbers, currentTime],
  );

  const selectPin = (threadId: string) => {
    setActiveThreadId(threadId);
    onCommentsOpen(true);
  };

  const index = siblings?.indexOf(media.path) ?? -1;
  const navigate = (offset: number) => {
    const next = siblings?.[index + offset];
    if (index >= 0 && offset && next) onNavigate?.(next);
  };

  const tools = useMarkTools({
    tool,
    color,
    content,
    view: viewport.view,
    pins,
    video,
    onMark: marks.add,
    onSelectPin: selectPin,
    onPin: ({ point, time, text }) => comments.add({ documentPath, point, time, text }),
    atFit: viewport.atFit,
    onSwipe: (offset) => {
      viewport.fit();
      navigate(offset);
    },
    onDoubleTap: viewport.doubleTap,
  });

  const step = (offset: number) => {
    if (!tools.keepInput()) navigate(offset);
  };
  useArrowKeys(step);

  const shownMarks = useMemo(() => {
    const visible = marks.marks.filter((mark) => isShownAt(mark.time, currentTime));
    return tools.draft ? [...visible, tools.draft] : visible;
  }, [marks.marks, tools.draft, currentTime]);

  // Shows where the typed pin will go, which matters when the input is docked.
  const shownPins = useMemo(() => {
    if (tools.pending?.kind !== 'pin') return pins;
    const number = numbers.size + 1;
    return [...pins, { threadId: '', number, point: tools.pending.point }];
  }, [pins, numbers, tools.pending]);

  const selectThread = (thread: MediaThread) => {
    setActiveThreadId(thread.id);
    if (video && thread.time !== undefined) {
      video.pause();
      seekTo(video, thread.time);
    }
  };

  const panning = viewport.panHandlers;
  let cursor = 'cursor-crosshair';
  if (tool === 'pan') cursor = 'cursor-grab';
  if (viewport.isPanning) cursor = 'cursor-grabbing';

  const toolbar: MediaToolbarProps = {
    name,
    onBack,
    position: index >= 0 && siblings && onNavigate ? { index, total: siblings.length } : undefined,
    onStep: step,
    scale: viewport.view.scale,
    onZoom: viewport.zoomBy,
    onActualSize: viewport.actualSize,
    onFit: viewport.fit,
    tool,
    onTool: (value) => setDrawingPreferences({ tool: value }),
    color,
    onColor: (value) => setDrawingPreferences({ color: value }),
    marksReady: marks.ready,
    markCount: marks.marks.length,
    canUndo: marks.canUndo,
    onUndo: marks.undo,
    onClear: marks.clear,
    commentCount: openThreads.length,
    commentsOpen,
    onToggleComments: () => onCommentsOpen(!commentsOpen),
    onOpenGallery,
    downloadUrl: url,
    sending,
    target: target?.title,
    onSend: () => void send([{ ...media, src, version }]),
  };

  return (
    <div
      ref={sizeRef}
      className="@container flex h-full min-h-0 w-full touch-manipulation flex-col overscroll-none"
      // iOS before 17.4 puts the keyboard over the page without resizing it.
      style={{ paddingBottom: compact ? keyboardInset : undefined }}
    >
      {compact ? <PhoneTopBar {...toolbar} /> : <MediaToolbar {...toolbar} />}
      <div className={cn('flex min-h-0 flex-1 flex-col', !compact && '@2xl:flex-row')}>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <MediaStage
            containerRef={viewport.containerRef}
            handlers={{
              onPointerDown: (event) =>
                tools.handlers.onPointerDown(event, panning.onPointerDown(event)),
              onPointerMove: (event) => {
                panning.onPointerMove(event);
                tools.handlers.onPointerMove(event);
              },
              onPointerUp: (event) => {
                panning.onPointerUp(event);
                tools.handlers.onPointerUp(event);
              },
              onPointerCancel: (event) => {
                panning.onPointerCancel(event);
                tools.handlers.onPointerCancel();
              },
            }}
            cursor={cursor}
            url={url}
            kind={kind}
            name={name}
            content={content}
            view={viewport.view}
            marks={shownMarks}
            pins={shownPins}
            activeThreadId={activeThreadId}
            onSize={setContent}
            onVideo={setVideo}
            onRenew={src ? undefined : session.renew}
          >
            {tools.pending && content && (
              <MarkInput
                at={
                  compact
                    ? undefined
                    : toScreen(viewport.view, {
                        x: tools.pending.point.x * content.width,
                        y: tools.pending.point.y * content.height,
                      })
                }
                placeholder={tools.pending.kind === 'pin' ? 'Comment' : 'Text'}
                value={tools.pending.text}
                attach={tools.attachInput}
                onChange={tools.setText}
                onCommit={() => void tools.commit()}
                onCancel={tools.cancelInput}
              />
            )}
          </MediaStage>
          {kind === 'video' && (
            <VideoControls
              video={video}
              state={videoState}
              ticks={openThreads.flatMap((thread) =>
                thread.point && thread.time !== undefined
                  ? [{ id: thread.id, time: thread.time }]
                  : [],
              )}
            />
          )}
        </div>
        <CommentsPane
          open={commentsOpen && !(compact && !!tools.pending)}
          compact={compact}
          onClose={() => onCommentsOpen(false)}
        >
          <MediaComments
            media={media}
            threads={comments.threads}
            actions={comments}
            activeThreadId={activeThreadId}
            onSelectThread={selectThread}
          />
        </CommentsPane>
      </div>
      {compact && <PhoneToolBar {...toolbar} />}
    </div>
  );
}
