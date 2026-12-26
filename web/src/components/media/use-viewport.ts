'use client';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { isEditableTarget } from './editable-target';
import {
  distance,
  doubleTapView,
  dragThreshold,
  fitView,
  isAtFit,
  pinchView,
  zoomAt,
  type Point,
  type Viewport,
} from './viewport';

const WHEEL_SPEED = 0.002;
const PINCH_WHEEL_SPEED = 0.01;
const LINE_HEIGHT_PX = 16;
const MIDDLE_BUTTON = 1;

interface ViewportOptions {
  content: { width: number; height: number } | null | undefined;
  minScale?: number;
  maxScale?: number;
  /** False while a drawing tool owns the left button and one finger. */
  dragPan?: boolean;
}

interface Pointer {
  start: Point;
  last: Point;
  pans: boolean;
}

export function localPoint(element: Element, event: { clientX: number; clientY: number }): Point {
  const rect = element.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

export function useViewport({
  content,
  minScale = 0.02,
  maxScale = 64,
  dragPan = true,
}: ViewportOptions) {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [view, setViewState] = useState<Viewport>({ x: 0, y: 0, scale: 1 });
  const [isPanning, setPanning] = useState(false);
  const movedRef = useRef(false);
  const spaceRef = useRef(false);
  const pointersRef = useRef(new Map<number, Pointer>());
  const width = content?.width ?? 0;
  const height = content?.height ?? 0;

  const setView = useCallback((next: Viewport | ((previous: Viewport) => Viewport)) => {
    movedRef.current = true;
    setViewState(next);
  }, []);

  const fittedView = useCallback((): Viewport | null => {
    if (!element || !width || !height) return null;
    const container = { width: element.clientWidth, height: element.clientHeight };
    if (!container.width || !container.height) return null;
    const fitted = fitView({ width, height }, container);
    const scale = Math.min(maxScale, Math.max(minScale, fitted.scale));
    return {
      x: (container.width - width * scale) / 2,
      y: (container.height - height * scale) / 2,
      scale,
    };
  }, [element, width, height, minScale, maxScale]);

  const fit = useCallback(() => {
    movedRef.current = false;
    const fitted = fittedView();
    if (fitted) setViewState(fitted);
  }, [fittedView]);

  const atFit = useCallback(
    (current: Viewport) => {
      const fitted = fittedView();
      return !!fitted && isAtFit(current, fitted);
    },
    [fittedView],
  );

  const doubleTap = useCallback(
    (point: Point) => {
      const fitted = fittedView();
      if (!fitted) return;
      if (!isAtFit(view, fitted)) return fit();
      setView(doubleTapView(view, fitted, point, { min: minScale, max: maxScale }));
    },
    [fittedView, fit, view, setView, minScale, maxScale],
  );

  useLayoutEffect(() => {
    if (!element) return;
    movedRef.current = false;
    // Also reports once on observe, which does the first fit.
    const observer = new ResizeObserver(() => {
      if (!movedRef.current) fit();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, fit]);

  const zoomAroundCenter = useCallback(
    (factorFor: (scale: number) => number) => {
      if (!element) return;
      const center = { x: element.clientWidth / 2, y: element.clientHeight / 2 };
      setView((prev) =>
        zoomAt(prev, center, factorFor(prev.scale), { min: minScale, max: maxScale }),
      );
    },
    [element, setView, minScale, maxScale],
  );

  const zoomBy = useCallback(
    (factor: number) => zoomAroundCenter(() => factor),
    [zoomAroundCenter],
  );
  const actualSize = useCallback(() => zoomAroundCenter((scale) => 1 / scale), [zoomAroundCenter]);

  useEffect(() => {
    if (!element) return;
    // React binds wheel as passive, which cannot stop the page scroll or browser zoom.
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? LINE_HEIGHT_PX : 1;
      const speed = event.ctrlKey ? PINCH_WHEEL_SPEED : WHEEL_SPEED;
      const factor = Math.exp(-event.deltaY * unit * speed);
      const point = localPoint(element, event);
      setView((prev) => zoomAt(prev, point, factor, { min: minScale, max: maxScale }));
    };
    // iOS Safari zooms the page on a pinch even with `touch-action: none`.
    const stopPageZoom = (event: Event) => event.preventDefault();
    element.addEventListener('wheel', onWheel, { passive: false });
    element.addEventListener('gesturestart', stopPageZoom);
    return () => {
      element.removeEventListener('wheel', onWheel);
      element.removeEventListener('gesturestart', stopPageZoom);
    };
  }, [element, setView, minScale, maxScale]);

  useEffect(() => {
    if (!element) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.code !== 'Space') return;
      if (event.type === 'keyup') {
        spaceRef.current = false;
        return;
      }
      if (isEditableTarget(event.target) || !element.matches(':hover')) return;
      event.preventDefault();
      spaceRef.current = true;
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
    };
  }, [element]);

  /** Returns true when the pointer pans or pinches, so the owner must not draw with it. */
  const onPointerDown = (event: ReactPointerEvent): boolean => {
    const pointers = pointersRef.current;
    if (event.isPrimary) pointers.clear();
    const middle = event.button === MIDDLE_BUTTON;
    if (event.button !== 0 && !middle) return false;
    const point = localPoint(event.currentTarget, event);
    const pinches = pointers.size > 0;
    const pans = middle || spaceRef.current || dragPan;
    pointers.set(event.pointerId, { start: point, last: point, pans });
    if (middle) event.preventDefault();
    if (pinches) {
      for (const id of pointers.keys()) event.currentTarget.setPointerCapture(id);
    }
    return pans || pinches;
  };

  const onPointerMove = (event: ReactPointerEvent) => {
    const pointers = pointersRef.current;
    const pointer = pointers.get(event.pointerId);
    if (!pointer) return;
    // A mouse released outside the element, before the capture, sends no pointerup here.
    if (event.pointerType === 'mouse' && event.buttons === 0) return onPointerEnd(event);
    const point = localPoint(event.currentTarget, event);
    const previous = pointer.last;

    if (pointers.size > 1) {
      const [first, second] = [...pointers.values()];
      const before: [Point, Point] = [first.last, second.last];
      pointer.last = point;
      const after: [Point, Point] = [first.last, second.last];
      setView((prev) => pinchView(prev, before, after, { min: minScale, max: maxScale }));
      return;
    }

    if (!pointer.pans) return;
    // Capture only once it is a drag, so a plain click still reaches the child under it.
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) {
      if (distance(pointer.start, point) < dragThreshold(event.pointerType)) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      setPanning(true);
    }
    pointer.last = point;
    setView((prev) => ({
      ...prev,
      x: prev.x + point.x - previous.x,
      y: prev.y + point.y - previous.y,
    }));
  };

  const onPointerEnd = (event: ReactPointerEvent) => {
    pointersRef.current.delete(event.pointerId);
    if (pointersRef.current.size === 0) setPanning(false);
  };

  return {
    containerRef: setElement as (node: HTMLElement | null) => void,
    view,
    setView,
    fit,
    zoomBy,
    actualSize,
    atFit,
    doubleTap,
    isPanning,
    panHandlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: onPointerEnd,
      onPointerCancel: onPointerEnd,
    },
  };
}
