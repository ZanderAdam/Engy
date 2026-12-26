import type { GalleryItemBox } from './gallery-layout';

interface Selection {
  selected: ReadonlySet<string>;
  /** Start of a Shift range. */
  anchor: string | null;
  /** The item that the keyboard moves from. */
  focus: string | null;
}

export type Direction = 'left' | 'right' | 'up' | 'down';

export const EMPTY_SELECTION: Selection = { selected: new Set(), anchor: null, focus: null };

export function selectOnly(path: string): Selection {
  return { selected: new Set([path]), anchor: path, focus: path };
}

export function toggleSelected(selection: Selection, path: string): Selection {
  const selected = new Set(selection.selected);
  if (!selected.delete(path)) selected.add(path);
  return { selected, anchor: path, focus: path };
}

function selectRange(selection: Selection, order: string[], path: string): Selection {
  const from = selection.anchor === null ? -1 : order.indexOf(selection.anchor);
  const to = order.indexOf(path);
  if (from < 0 || to < 0) return selectOnly(path);
  const range = order.slice(Math.min(from, to), Math.max(from, to) + 1);
  return { selected: new Set(range), anchor: selection.anchor, focus: path };
}

export function selectAll(order: string[]): Selection {
  return { selected: new Set(order), anchor: order[0] ?? null, focus: order[0] ?? null };
}

export function clickSelection(
  selection: Selection,
  order: string[],
  path: string,
  modifiers: { toggle: boolean; range: boolean },
): Selection {
  if (modifiers.range) return selectRange(selection, order, path);
  if (modifiers.toggle) return toggleSelected(selection, path);
  return selectOnly(path);
}

/** On touch, a second tap on the only selected item opens it. */
export function isOpenTap(
  selection: Selection,
  path: string,
  { touch, multi }: { touch: boolean; multi: boolean },
): boolean {
  return touch && !multi && selection.selected.size === 1 && selection.selected.has(path);
}

/** Selected paths in list order, without the ones that left the list. */
export function selectedInOrder(selection: Selection, order: string[]): string[] {
  return order.filter((path) => selection.selected.has(path));
}

function itemInNextRow(
  items: GalleryItemBox[],
  from: GalleryItemBox,
  direction: 'up' | 'down',
): GalleryItemBox | undefined {
  const sign = direction === 'down' ? 1 : -1;
  const beyond = items.filter((item) => (item.y - from.y) * sign > 0);
  return beyond.sort(
    (a, b) => (a.y - b.y) * sign || Math.abs(a.x - from.x) - Math.abs(b.x - from.x),
  )[0];
}

export function moveSelection(
  selection: Selection,
  items: GalleryItemBox[],
  direction: Direction,
): Selection {
  const index = items.findIndex((item) => item.path === selection.focus);
  if (index < 0) return items[0] ? selectOnly(items[0].path) : selection;

  let target: GalleryItemBox | undefined;
  if (direction === 'left') target = items[index - 1];
  else if (direction === 'right') target = items[index + 1];
  else target = itemInNextRow(items, items[index], direction);

  return selectOnly((target ?? items[index]).path);
}
