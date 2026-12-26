export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

/** screen = world * scale + offset */
export interface Viewport {
  x: number;
  y: number;
  scale: number;
}

/** From this zoom on, an image shows its pixels instead of a blur. */
export const PIXELATED_FROM_SCALE = 2;

interface ScaleLimits {
  min: number;
  max: number;
}

function clampScale(scale: number, { min, max }: ScaleLimits): number {
  return Math.min(max, Math.max(min, scale));
}

export function toWorld(view: Viewport, screen: Point): Point {
  return { x: (screen.x - view.x) / view.scale, y: (screen.y - view.y) / view.scale };
}

export function toScreen(view: Viewport, world: Point): Point {
  return { x: world.x * view.scale + view.x, y: world.y * view.scale + view.y };
}

export function zoomAt(
  view: Viewport,
  screenPoint: Point,
  factor: number,
  limits: ScaleLimits,
): Viewport {
  const scale = clampScale(view.scale * factor, limits);
  const world = toWorld(view, screenPoint);
  return { x: screenPoint.x - world.x * scale, y: screenPoint.y - world.y * scale, scale };
}

export function fitView(content: Size, container: Size, padding = 16): Viewport {
  const scale = Math.min(
    Math.max(1, container.width - padding * 2) / content.width,
    Math.max(1, container.height - padding * 2) / content.height,
  );
  return {
    x: (container.width - content.width * scale) / 2,
    y: (container.height - content.height * scale) / 2,
    scale,
  };
}

function midpoint(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

export function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Two-finger gesture: zoom by the change of distance, pan by the change of the middle. */
export function pinchView(
  view: Viewport,
  previous: [Point, Point],
  next: [Point, Point],
  limits: ScaleLimits,
): Viewport {
  const from = midpoint(...previous);
  const to = midpoint(...next);
  const spread = distance(...previous);
  const zoomed = spread > 0 ? zoomAt(view, from, distance(...next) / spread, limits) : view;
  return { ...zoomed, x: zoomed.x + to.x - from.x, y: zoomed.y + to.y - from.y };
}

const FIT_TOLERANCE = 1.05;
const DOUBLE_TAP_ZOOM = 2.5;

export function isAtFit(view: Viewport, fitted: Viewport): boolean {
  return view.scale <= fitted.scale * FIT_TOLERANCE;
}

/** A double tap goes from the fit view to a closer one at that point, and back. */
export function doubleTapView(
  view: Viewport,
  fitted: Viewport,
  point: Point,
  limits: ScaleLimits,
): Viewport {
  if (!isAtFit(view, fitted)) return fitted;
  return zoomAt(view, point, (fitted.scale * DOUBLE_TAP_ZOOM) / view.scale, limits);
}

/** A finger is less exact than a mouse, so it moves further before a press is a drag. */
export function dragThreshold(pointerType: string): number {
  return pointerType === 'mouse' ? 4 : 8;
}
