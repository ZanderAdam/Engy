import { MEDIA_PREVIEW_EDGE } from '@/lib/media';
import type { Size, Viewport } from './viewport';

export const CELL_SIZE = 240;
const CAPTION_HEIGHT = 28;
export const GROUP_HEADER_HEIGHT = 40;
const GAP = 16;
const PREVIEW_STRETCH = 1.25;
const ITEM_HEIGHT = CELL_SIZE + CAPTION_HEIGHT;

interface GalleryFile {
  path: string;
  mtime: number;
}

export interface GalleryItemBox extends GalleryFile {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GalleryGroup {
  /** Folder relative to the gallery folder, empty for the folder itself. */
  folder: string;
  count: number;
  y: number;
}

export interface GalleryLayout extends Size {
  /** In reading order: by folder, then by name. */
  items: GalleryItemBox[];
  groups: GalleryGroup[];
}

export function folderOf(path: string): string {
  return path.slice(0, Math.max(path.lastIndexOf('/'), 0));
}

export function fileNameOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

const collator = new Intl.Collator(undefined, { numeric: true });

function groupByFolder(files: GalleryFile[]): [string, GalleryFile[]][] {
  const byFolder = new Map<string, GalleryFile[]>();
  for (const file of files) {
    const folder = folderOf(file.path);
    const group = byFolder.get(folder);
    if (group) group.push(file);
    else byFolder.set(folder, [file]);
  }
  for (const group of byFolder.values()) group.sort((a, b) => collator.compare(a.path, b.path));
  return [...byFolder].sort(([a], [b]) => collator.compare(a, b));
}

function widthFor(columns: number): number {
  return columns * CELL_SIZE + (columns - 1) * GAP;
}

function heightFor(columns: number, groupSizes: number[]): number {
  return groupSizes.reduce(
    (height, size) =>
      height + GROUP_HEADER_HEIGHT + Math.ceil(size / columns) * (ITEM_HEIGHT + GAP),
    0,
  );
}

/** The column count that makes the canvas closest to the shape of the container. */
function pickColumns(groupSizes: number[], container: Size): number {
  const target = Math.log(Math.max(container.width, 1) / Math.max(container.height, 1));
  const maxColumns = Math.max(...groupSizes, 1);
  let best = 1;
  let bestDistance = Infinity;
  for (let columns = 1; columns <= maxColumns; columns++) {
    const shape = Math.log(widthFor(columns) / Math.max(heightFor(columns, groupSizes), 1));
    const distance = Math.abs(shape - target);
    if (distance < bestDistance) {
      best = columns;
      bestDistance = distance;
    }
  }
  return best;
}

/** `fixedColumns` sets the column count; without it the shape of the container picks it. */
export function layoutGallery(
  files: GalleryFile[],
  container: Size,
  fixedColumns?: number,
): GalleryLayout {
  const folders = groupByFolder(files);
  if (folders.length === 0) return { items: [], groups: [], width: 0, height: 0 };

  const groupSizes = folders.map(([, group]) => group.length);
  const columns = fixedColumns ?? pickColumns(groupSizes, container);
  const items: GalleryItemBox[] = [];
  const groups: GalleryGroup[] = [];
  let y = 0;
  for (const [folder, group] of folders) {
    groups.push({ folder, count: group.length, y });
    y += GROUP_HEADER_HEIGHT;
    group.forEach((file, index) => {
      items.push({
        ...file,
        x: (index % columns) * (CELL_SIZE + GAP),
        y: y + Math.floor(index / columns) * (ITEM_HEIGHT + GAP),
        width: CELL_SIZE,
        height: ITEM_HEIGHT,
      });
    });
    y += Math.ceil(group.length / columns) * (ITEM_HEIGHT + GAP);
  }
  return { items, groups, width: widthFor(columns), height: y - GAP };
}

/** Items that touch the container, with `margin` screen pixels around it. */
export function visibleItems(
  layout: GalleryLayout,
  view: Viewport,
  containerSize: Size,
  margin: number,
): GalleryItemBox[] {
  const left = (-view.x - margin) / view.scale;
  const top = (-view.y - margin) / view.scale;
  const right = (containerSize.width - view.x + margin) / view.scale;
  const bottom = (containerSize.height - view.y + margin) / view.scale;
  return layout.items.filter(
    (item) =>
      item.x < right && item.x + item.width > left && item.y < bottom && item.y + item.height > top,
  );
}

/** The view moved by the smallest amount that brings the item fully into the container. */
export function viewShowing(item: GalleryItemBox, view: Viewport, containerSize: Size): Viewport {
  const shift = (start: number, size: number, available: number) => {
    if (start < 0 || size > available) return -start;
    if (start + size > available) return available - start - size;
    return 0;
  };
  const dx = shift(item.x * view.scale + view.x, item.width * view.scale, containerSize.width);
  const dy = shift(item.y * view.scale + view.y, item.height * view.scale, containerSize.height);
  if (dx === 0 && dy === 0) return view;
  return { ...view, x: view.x + dx, y: view.y + dy };
}

/** The top of the canvas, scaled so that its width fills the container. */
export function widthView(layoutWidth: number, containerWidth: number): Viewport {
  const scale = layoutWidth ? Math.max(containerWidth - GAP, 1) / layoutWidth : 1;
  return { x: (containerWidth - layoutWidth * scale) / 2, y: GAP / 2, scale };
}

function clampAxis(offset: number, content: number, container: number, rest: number): number {
  if (content <= container) return rest;
  return Math.min(GAP / 2, Math.max(container - content - GAP / 2, offset));
}

/**
 * Keeps the canvas on screen, like a scrolled page. `bottomSpace` lets the last row
 * move above a bar that covers the bottom of the container.
 */
export function clampView(
  view: Viewport,
  layout: Size,
  containerSize: Size,
  bottomSpace: number,
): Viewport {
  const width = layout.width * view.scale;
  const x = clampAxis(view.x, width, containerSize.width, (containerSize.width - width) / 2);
  const height = layout.height * view.scale + bottomSpace;
  const y = clampAxis(view.y, height, containerSize.height, GAP / 2);
  if (x === view.x && y === view.y) return view;
  return { ...view, x, y };
}

/** True when the preview would look blurred at this zoom. */
function needsOriginal(scale: number, pixelRatio: number): boolean {
  return CELL_SIZE * scale * pixelRatio > MEDIA_PREVIEW_EDGE * PREVIEW_STRETCH;
}

interface OriginalsView {
  view: Viewport;
  size: Size;
  pixelRatio: number;
  limit: number;
}

/** The visible items that load the file itself, because a preview would look blurred. */
export function itemsWithOriginal(
  images: GalleryItemBox[],
  { view, size, pixelRatio, limit }: OriginalsView,
): GalleryItemBox[] {
  if (!needsOriginal(view.scale, pixelRatio)) return [];
  return nearestToCenter(images, view, size, limit);
}

/** The items closest to the middle of the container. */
export function nearestToCenter(
  items: GalleryItemBox[],
  view: Viewport,
  containerSize: Size,
  count: number,
): GalleryItemBox[] {
  const centerX = (containerSize.width / 2 - view.x) / view.scale;
  const centerY = (containerSize.height / 2 - view.y) / view.scale;
  const distance = (item: GalleryItemBox) =>
    Math.hypot(item.x + item.width / 2 - centerX, item.y + item.height / 2 - centerY);
  return [...items].sort((a, b) => distance(a) - distance(b)).slice(0, count);
}
