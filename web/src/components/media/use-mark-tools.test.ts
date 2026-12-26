// @vitest-environment jsdom
import { act, type PointerEvent as ReactPointerEvent } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from './test-render';
import { useMarkTools, type Tool } from './use-mark-tools';

const view = { x: 0, y: 0, scale: 1 };
const target = {
  getBoundingClientRect: () => ({ left: 0, top: 0 }),
  setPointerCapture: () => {},
};

function pointer(x: number, y: number, extra: { isPrimary?: boolean; type?: string } = {}) {
  return {
    pointerId: extra.isPrimary === false ? 2 : 1,
    isPrimary: extra.isPrimary ?? true,
    button: 0,
    pointerType: extra.type ?? 'touch',
    clientX: x,
    clientY: y,
    timeStamp: 1000,
    currentTarget: target,
    preventDefault: () => {},
  } as unknown as ReactPointerEvent;
}

function setup(tool: Tool) {
  const options = {
    onMark: vi.fn(),
    onPin: vi.fn(async () => true),
    onSelectPin: vi.fn(),
    onSwipe: vi.fn(),
    onDoubleTap: vi.fn(),
  };
  const hook = renderHook(() =>
    useMarkTools({
      ...options,
      tool,
      color: '#ef4444',
      content: { width: 100, height: 100 },
      view,
      pins: [],
      video: null,
      atFit: () => true,
    }),
  );
  const tap = (x: number, y: number) => {
    act(() => hook.result.current.handlers.onPointerDown(pointer(x, y), false));
    act(() => hook.result.current.handlers.onPointerUp(pointer(x, y)));
  };
  return { ...hook, options, tap };
}

let unmount: (() => void) | undefined;
afterEach(() => unmount?.());

describe('useMarkTools', () => {
  describe('typed text', () => {
    const typed = () => {
      const tools = setup('pin');
      unmount = tools.unmount;
      tools.tap(10, 10);
      act(() => tools.result.current.setText('half a thought'));
      return tools;
    };

    it('[FR-MEDIA-110] should keep the text through a tap on the stage', () => {
      const { result, tap } = typed();

      tap(60, 60);

      expect(result.current.pending).toMatchObject({
        text: 'half a thought',
        point: { x: 0.1, y: 0.1 },
      });
    });

    it('[FR-MEDIA-110] should keep the text through a pinch', () => {
      const { result } = typed();

      act(() => result.current.handlers.onPointerDown(pointer(20, 20), false));
      act(() => result.current.handlers.onPointerDown(pointer(80, 80, { isPrimary: false }), true));

      expect(result.current.pending?.text).toBe('half a thought');
    });

    it('[FR-MEDIA-140] should hold the file while there is typed text', () => {
      const { result } = typed();

      expect(result.current.keepInput()).toBe(true);
      act(() => result.current.cancelInput());
      expect(result.current.keepInput()).toBe(false);
    });
  });

  describe('a stroke', () => {
    it('[FR-MEDIA-120] should end where the pointer went up, without a render in between', () => {
      const { result, options, unmount: done } = setup('pen');
      unmount = done;

      act(() => {
        const { handlers } = result.current;
        handlers.onPointerDown(pointer(10, 10), false);
        handlers.onPointerMove(pointer(30, 30));
        handlers.onPointerUp(pointer(50, 50));
      });

      expect(options.onMark).toHaveBeenCalledOnce();
      expect(options.onMark.mock.calls[0][0].points).toEqual([
        { x: 0.1, y: 0.1 },
        { x: 0.3, y: 0.3 },
        { x: 0.5, y: 0.5 },
      ]);
    });

    it('[FR-MEDIA-120] should put the tip of a fast arrow at the pointer', () => {
      const { result, options, unmount: done } = setup('arrow');
      unmount = done;

      act(() => {
        result.current.handlers.onPointerDown(pointer(10, 10), false);
        result.current.handlers.onPointerUp(pointer(90, 40));
      });

      expect(options.onMark.mock.calls[0][0].points).toEqual([
        { x: 0.1, y: 0.1 },
        { x: 0.9, y: 0.4 },
      ]);
    });
  });
});
