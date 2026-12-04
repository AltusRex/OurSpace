/**
 * Rearranging and reshaping boxes without free placement: classic sections, groups and the
 * column split. Pure functions over the Layout (and plain measurements), so they can be tested
 * without a browser. The editor measures the page, asks these where a box lands, and commits.
 */
import { containerType } from "../src/containers.js";
import type { ClassicPlacement, ContainerInstance, Layout, Placement } from "../src/model.js";
import { findBox } from "./store.js";

export type ClassicColumn = ClassicPlacement["column"];

/** Groups nest at most this deep (the compiler's limit). */
export const MAX_GROUP_DEPTH = 3;
/** The left column's share of a classic page, in percent. */
export const SPLIT_MIN = 20;
export const SPLIT_MAX = 80;
export const SPLIT_DEFAULT = 40;

export const columnOf = (b: ContainerInstance): ClassicColumn => {
  const c = (b.placement as Partial<ClassicPlacement> | undefined)?.column;
  return c === "right" || c === "full" ? c : "left";
};

/**
 * Puts a classic layout's boxes in page order and lets full-width boxes go anywhere. Old `order`
 * numbers are folded into the list, and on a layout that still keeps full-width boxes in a strip
 * on top, those boxes move to the front of the list first, so the page looks exactly the same.
 */
export function toSections(layout: Layout): void {
  const orderOf = (b: ContainerInstance, i: number) => {
    const o = (b.placement as Partial<ClassicPlacement> | undefined)?.order;
    return typeof o === "number" ? o : i;
  };
  let list = layout.containers.map((b, i) => ({ b, k: orderOf(b, i) })).sort((x, y) => x.k - y.k).map((x) => x.b);
  for (const b of list) if (b.placement && "order" in b.placement) delete (b.placement as Partial<ClassicPlacement>).order;
  if (layout.canvas?.fullWidth !== "anywhere") list = [...list.filter((b) => columnOf(b) === "full"), ...list.filter((b) => columnOf(b) !== "full")];
  layout.containers = list;
  layout.canvas = { ...(layout.canvas ?? { mode: "classic" }), fullWidth: "anywhere" };
}

/** A top-level box as drawn: its column and its top and bottom edges on the page. */
export interface ArrangeItem {
  id: string;
  column: ClassicColumn;
  top: number;
  bottom: number;
}

/** Where a dragged box lands: the page's new box order, and the height to draw the drop line at. */
export interface ClassicSlot {
  order: string[];
  y: number;
  /** The line goes below `y` (the end of a column or the page) rather than above it. */
  after?: boolean;
}

/**
 * The spot nearest the pointer for a box being dragged in a classic layout. `items` are the other
 * top-level boxes in page order (see toSections). A column box goes before a box in its column,
 * at the end of its column in any section, or into a new section between full-width boxes. A
 * full-width box goes between full-width boxes, or splits a section at the top of any box in it.
 */
export function classicSlot(items: ArrangeItem[], id: string, column: ClassicColumn, py: number): ClassicSlot | null {
  const ids = items.map((b) => b.id);
  const insert = (at: number) => [...ids.slice(0, at), id, ...ids.slice(at)];
  const cands: ClassicSlot[] = [];
  const n = items.length;
  if (!n) return { order: [id], y: 0 };
  // Sections: runs of column boxes, as [start, end).
  const sections: [number, number][] = [];
  for (let i = 0; i < n; ) {
    if (items[i].column === "full") { i++; continue; }
    let j = i;
    while (j < n && items[j].column !== "full") j++;
    sections.push([i, j]);
    i = j;
  }
  const pageBottom = Math.max(...items.map((b) => b.bottom));
  if (column === "full") {
    items.forEach((b, i) => b.column === "full" && cands.push({ order: insert(i), y: b.top }));
    cands.push({ order: insert(n), y: pageBottom, after: true });
    for (const [a, z] of sections) {
      const run = items.slice(a, z);
      for (const at of run) {
        // Split the section at this box's top: what starts above it stays above the wide box.
        const above = run.filter((b) => b.top < at.top).map((b) => b.id);
        const below = run.filter((b) => b.top >= at.top).map((b) => b.id);
        cands.push({ order: [...ids.slice(0, a), ...above, id, ...below, ...ids.slice(z)], y: at.top });
      }
    }
  } else {
    for (const [a, z] of sections) {
      const run = items.slice(a, z);
      const mine = run.filter((b) => b.column === column);
      for (const b of mine) cands.push({ order: insert(ids.indexOf(b.id)), y: b.top });
      const last = mine[mine.length - 1];
      cands.push(last ? { order: insert(z), y: last.bottom, after: true } : { order: insert(z), y: Math.min(...run.map((b) => b.top)) });
    }
    // New sections: before a full-width box that has no section just above it, and after the last box.
    items.forEach((b, i) => b.column === "full" && (i === 0 || items[i - 1].column === "full") && cands.push({ order: insert(i), y: b.top }));
    if (items[n - 1].column === "full") cands.push({ order: insert(n), y: pageBottom, after: true });
  }
  let best: ClassicSlot | null = null;
  for (const c of cands) if (!best || Math.abs(c.y - py) < Math.abs(best.y - py)) best = c;
  return best;
}

/** Commits a classic drop: the box takes `column`, and the top-level boxes follow `order`. */
export function applyClassicOrder(layout: Layout, id: string, column: ClassicColumn, order: string[]): void {
  toSections(layout);
  const box = layout.containers.find((b) => b.id === id);
  if (!box) return;
  box.placement = { column };
  const rank = new Map(order.map((x, i) => [x, i]));
  const big = order.length;
  layout.containers = layout.containers
    .map((b, i) => ({ b, k: rank.get(b.id) ?? big + i }))
    .sort((x, y) => x.k - y.k)
    .map((x) => x.b);
}

/** Changes a classic box between a column and full width, keeping its place in the page order. */
export function setClassicColumn(layout: Layout, id: string, column: ClassicColumn): void {
  toSections(layout);
  const box = layout.containers.find((b) => b.id === id);
  if (box) box.placement = { column };
}

/** Sets a classic page's column split (the left column's percent), or back to 2:3 with null. */
export function setSplit(layout: Layout, percent: number | null): void {
  const canvas = { ...(layout.canvas ?? { mode: "classic" as const }) };
  if (percent === null || Math.round(percent) === SPLIT_DEFAULT) delete canvas.split;
  else canvas.split = Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, Math.round(percent)));
  layout.canvas = canvas;
}

// -----------------------------------------------------------------------------------------
// Groups

/** How many levels a box takes up: 1 for a box, more for a group holding boxes. */
export function subtreeDepth(b: ContainerInstance): number {
  return 1 + Math.max(0, ...(b.children ?? []).map(subtreeDepth));
}

export const acceptsChildren = (b: ContainerInstance | undefined): boolean => !!b && !!containerType(b.type)?.acceptsChildren;

/** Can box `id` go inside group `groupId`? Not into itself or its own boxes, and not too deep. */
export function canNest(layout: Layout, id: string, groupId: string): boolean {
  if (id === groupId) return false;
  const box = findBox(layout.containers, id)?.box;
  const group = findBox(layout.containers, groupId);
  if (!box || !group || !acceptsChildren(group.box)) return false;
  if (findBox(box.children ?? [], groupId)) return false;
  // findBox depth counts from 0 at the top; the compiler counts from 1.
  return group.depth + 1 + subtreeDepth(box) <= MAX_GROUP_DEPTH;
}

function detach(layout: Layout, id: string): ContainerInstance | null {
  const hit = findBox(layout.containers, id);
  if (!hit) return null;
  hit.list.splice(hit.list.indexOf(hit.box), 1);
  return hit.box;
}

/**
 * Moves a box into a group, before the group's box `before` (null: at the end). Boxes inside a
 * group follow the group, so the box's own page placement is dropped; its tilt stays.
 */
export function moveIntoGroup(layout: Layout, id: string, groupId: string, before: string | null): boolean {
  if (!canNest(layout, id, groupId)) return false;
  const box = detach(layout, id)!;
  const group = findBox(layout.containers, groupId)!.box;
  delete box.placement;
  const kids = (group.children ??= []);
  const at = before ? kids.findIndex((b) => b.id === before) : -1;
  kids.splice(at < 0 ? kids.length : at, 0, box);
  return true;
}

/** Moves a box out of its group onto the page, with a placement for the page's layout mode. */
export function moveToPage(layout: Layout, id: string, placement: Placement | undefined, index = layout.containers.length): boolean {
  const box = detach(layout, id);
  if (!box) return false;
  if (placement) box.placement = placement;
  else delete box.placement;
  layout.containers.splice(Math.max(0, Math.min(index, layout.containers.length)), 0, box);
  return true;
}

/** The group holding a box, or null for a box on the page. */
export function parentOf(layout: Layout, id: string): ContainerInstance | null {
  let found: ContainerInstance | null = null;
  const visit = (parent: ContainerInstance | null, list: ContainerInstance[]) => {
    for (const b of list) {
      if (b.id === id) found = parent;
      if (b.children) visit(b, b.children);
    }
  };
  visit(null, layout.containers);
  return found;
}
