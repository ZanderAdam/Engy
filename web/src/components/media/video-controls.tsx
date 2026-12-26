'use client';

import { useEffect, useState } from 'react';
import { RiPauseLine, RiPlayLine, RiVolumeMuteLine, RiVolumeUpLine } from '@remixicon/react';
import { Button } from '@/components/ui/button';

interface VideoState {
  time: number;
  duration: number;
  paused: boolean;
  muted: boolean;
}

const EMPTY_STATE: VideoState = { time: 0, duration: 0, paused: true, muted: false };
const EVENTS = ['timeupdate', 'durationchange', 'play', 'pause', 'seeked', 'volumechange'];

export function useVideoState(video: HTMLVideoElement | null): VideoState {
  const [state, setState] = useState(EMPTY_STATE);

  useEffect(() => {
    if (!video) return;
    let frame = 0;
    const read = () =>
      setState({
        time: video.currentTime,
        duration: Number.isFinite(video.duration) ? video.duration : 0,
        paused: video.paused,
        muted: video.muted,
      });
    // `timeupdate` fires too rarely to show marks at their time during playback.
    const follow = () => {
      read();
      if (!video.paused) frame = requestAnimationFrame(follow);
    };
    for (const name of EVENTS) video.addEventListener(name, read);
    video.addEventListener('play', follow);
    read();
    return () => {
      cancelAnimationFrame(frame);
      for (const name of EVENTS) video.removeEventListener(name, read);
      video.removeEventListener('play', follow);
    };
  }, [video]);

  return state;
}

function clock(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${(seconds % 60).toFixed(1).padStart(4, '0')}`;
}

export function seekTo(video: HTMLVideoElement, time: number) {
  video.currentTime = time;
}

function toggleMute(video: HTMLVideoElement) {
  video.muted = !video.muted;
}

interface VideoControlsProps {
  video: HTMLVideoElement | null;
  state: VideoState;
  /** Unresolved pins, shown as marks on the seek bar. */
  ticks: Array<{ id: string; time: number }>;
}

export function VideoControls({ video, state, ticks }: VideoControlsProps) {
  const { time, duration, paused, muted } = state;
  const toggle = () => {
    if (!video) return;
    if (video.paused) void video.play();
    else video.pause();
  };

  return (
    <div className="flex shrink-0 items-center gap-2 border-t border-border px-2 py-1">
      <Button
        variant="ghost"
        size="icon-sm"
        className="max-md:size-10 pointer-coarse:size-10"
        onClick={toggle}
        aria-label={paused ? 'Play' : 'Pause'}
      >
        {paused ? <RiPlayLine /> : <RiPauseLine />}
      </Button>
      <div className="relative flex min-w-0 flex-1 items-center">
        <input
          type="range"
          className="h-8 w-full touch-none accent-primary pointer-coarse:h-10"
          min={0}
          max={duration || 0}
          step={0.01}
          value={time}
          aria-label="Seek"
          onChange={(event) => {
            if (video) seekTo(video, Number(event.target.value));
          }}
        />
        {duration > 0 &&
          ticks.map((tick) => (
            <span
              key={tick.id}
              className="pointer-events-none absolute top-1 h-2 w-0.5 bg-orange-500"
              style={{ left: `${(tick.time / duration) * 100}%` }}
            />
          ))}
      </div>
      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
        {clock(time)} / {clock(duration)}
      </span>
      <Button
        variant="ghost"
        size="icon-sm"
        className="max-md:size-10 pointer-coarse:size-10"
        onClick={() => {
          if (video) toggleMute(video);
        }}
        aria-label={muted ? 'Unmute' : 'Mute'}
      >
        {muted ? <RiVolumeMuteLine /> : <RiVolumeUpLine />}
      </Button>
    </div>
  );
}
