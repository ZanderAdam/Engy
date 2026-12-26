'use client';

import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import { useOptionalTab } from '@/components/tabs/tab-context';
import { Button } from '@/components/ui/button';
import type { MediaKind } from '@/lib/file-types';
import { imageSize } from './natural-size';
import type { Size } from './viewport';

interface MediaElementProps {
  url: string;
  kind: MediaKind;
  name: string;
  style: CSSProperties;
  onSize: (size: Size) => void;
  onVideo: (video: HTMLVideoElement | null) => void;
  /** Gets a new media cookie. Absent for a data URI. */
  onRenew?: () => Promise<boolean>;
}

/** A hidden dock panel or in-app tab stays mounted, and would play on with sound. */
function usePauseWhenHidden(video: HTMLVideoElement | null) {
  const isTabActive = useOptionalTab()?.isActive ?? true;

  useEffect(() => {
    if (!isTabActive) video?.pause();
  }, [isTabActive, video]);

  useEffect(() => {
    // The stage, not the video: a zoomed video can be panned out of sight.
    const stage = video?.parentElement;
    if (!video || !stage) return;
    const observer = new IntersectionObserver((entries) => {
      if (!entries[entries.length - 1].isIntersecting) video.pause();
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, [video]);
}

/** Keyed by URL, so a new version of the file loads again after a failure. */
export function MediaElement(props: MediaElementProps) {
  return <LoadedMedia key={props.url} {...props} />;
}

function LoadedMedia({ url, kind, name, style, onSize, onVideo, onRenew }: MediaElementProps) {
  const [attempt, setAttempt] = useState(0);
  const [renewed, setRenewed] = useState(false);
  const [failed, setFailed] = useState(false);

  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  usePauseWhenHidden(video);
  const attachVideo = useCallback(
    (node: HTMLVideoElement | null) => {
      setVideo(node);
      onVideo(node);
    },
    [onVideo],
  );

  const reload = async () => {
    await onRenew?.();
    setFailed(false);
    setAttempt((n) => n + 1);
  };

  const onError = () => {
    if (renewed || !onRenew) {
      setFailed(true);
      return;
    }
    setRenewed(true);
    void reload();
  };

  if (failed) {
    return (
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center">
        <p className="text-sm font-medium">Failed to load {kind}</p>
        <p className="text-xs text-muted-foreground">
          The file may be moved, or the Engy daemon is not connected.
        </p>
        <Button
          variant="outline"
          size="sm"
          className="pointer-coarse:h-10"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => void reload()}
        >
          Retry
        </Button>
      </div>
    );
  }

  if (kind === 'video') {
    return (
      <video
        key={attempt}
        ref={attachVideo}
        // iOS shows no first frame until a play, unless the URL names a time.
        src={`${url}#t=0.001`}
        playsInline
        preload="auto"
        aria-label={name}
        className="pointer-events-none absolute top-0 left-0 max-w-none origin-top-left"
        style={style}
        onLoadedMetadata={(event) =>
          onSize({
            width: event.currentTarget.videoWidth,
            height: event.currentTarget.videoHeight,
          })
        }
        onError={onError}
      />
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element -- zoomed by CSS transform at natural size
    <img
      key={attempt}
      src={url}
      alt={name}
      draggable={false}
      className="pointer-events-none absolute top-0 left-0 max-w-none origin-top-left select-none"
      style={style}
      onLoad={(event) => onSize(imageSize(event.currentTarget))}
      onError={onError}
    />
  );
}
