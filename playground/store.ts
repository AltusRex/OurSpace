/** The playground's single source of truth: the Layout, with undo/redo. */
import type { ContainerInstance, Layout } from "../src/model.js";

export type Source = "init" | "css" | "html" | "script" | "boxes" | "design" | "inspector" | "history" | "file";
type Listener = (layout: Layout, source: Source) => void;

export class Store {
  layout: Layout;
  private past: string[] = [];
  private future: string[] = [];
  private lastKey = "";
  private lastAt = 0;
  private listeners: Listener[] = [];

  constructor(initial: Layout) {
    this.layout = initial;
  }

  on(fn: Listener) {
    this.listeners.push(fn);
  }

  /**
   * Replace the layout. Edits that share `key` within a second (e.g. typing in one field)
   * collapse into a single undo step.
   */
  set(next: Layout, source: Source, key?: string) {
    const now = Date.now();
    const coalesce = !!key && key === this.lastKey && now - this.lastAt < 1000;
    if (!coalesce) {
      this.past.push(JSON.stringify(this.layout));
      if (this.past.length > 200) this.past.shift();
    }
    this.future = [];
    this.lastKey = key ?? "";
    this.lastAt = now;
    this.layout = next;
    this.emit(source);
  }

  update(fn: (draft: Layout) => void, source: Source, key?: string) {
    const draft = structuredClone(this.layout);
    fn(draft);
    this.set(draft, source, key);
  }

  /** Start over with no undo history (initial load). */
  reset(next: Layout, source: Source) {
    this.past = [];
    this.future = [];
    this.layout = next;
    this.emit(source);
  }

  get canUndo() {
    return this.past.length > 0;
  }
  get canRedo() {
    return this.future.length > 0;
  }
  undo() {
    const prev = this.past.pop();
    if (!prev) return;
    this.future.push(JSON.stringify(this.layout));
    this.layout = JSON.parse(prev);
    this.lastKey = "";
    this.emit("history");
  }
  redo() {
    const next = this.future.pop();
    if (!next) return;
    this.past.push(JSON.stringify(this.layout));
    this.layout = JSON.parse(next);
    this.lastKey = "";
    this.emit("history");
  }

  private emit(source: Source) {
    for (const l of this.listeners) l(this.layout, source);
  }
}

/** Find a box anywhere in the tree, with the list that holds it. */
export function findBox(list: ContainerInstance[], id: string): { box: ContainerInstance; list: ContainerInstance[]; depth: number } | null {
  const visit = (items: ContainerInstance[], depth: number): ReturnType<typeof findBox> => {
    for (const box of items) {
      if (box.id === id) return { box, list: items, depth };
      const hit = box.children ? visit(box.children, depth + 1) : null;
      if (hit) return hit;
    }
    return null;
  };
  return visit(list, 0);
}

export function allIds(list: ContainerInstance[]): Set<string> {
  const ids = new Set<string>();
  const visit = (items: ContainerInstance[]) => items.forEach((b) => (ids.add(b.id), b.children && visit(b.children)));
  visit(list);
  return ids;
}

export function uniqueId(base: string, taken: Set<string>): string {
  const slug = base.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/^[^a-z]+/, "") || "box";
  if (!taken.has(slug)) return slug.slice(0, 32);
  for (let i = 2; ; i++) {
    const id = `${slug.slice(0, 28)}-${i}`;
    if (!taken.has(id)) return id;
  }
}

/** Rewrites box("old") to box("new") in a script, for boxes that were renamed or copied. */
export function renameRefs(src: string, renames: Map<string, string>): string {
  if (!renames.size) return src;
  return src.replace(/\bbox\(\s*(["'])([a-z][a-z0-9-]{0,31})\1\s*\)/g, (m, q: string, name: string) => {
    const to = renames.get(name);
    return to ? `box(${q}${to}${q})` : m;
  });
}

/** Every box in a tree, parents first. */
export function eachBox(list: ContainerInstance[], fn: (b: ContainerInstance) => void) {
  for (const b of list) {
    fn(b);
    if (b.children) eachBox(b.children, fn);
  }
}

/**
 * Gives a copied box (and its children) names nobody uses yet, and points the copy's own
 * scripts at the new names, so a copied game still finds its own star.
 */
export function renameCopy(copy: ContainerInstance, taken: Set<string>): Map<string, string> {
  const renames = new Map<string, string>();
  eachBox([copy], (b) => {
    const next = uniqueId(b.id, taken);
    taken.add(next);
    if (next !== b.id) renames.set(b.id, next);
    b.id = next;
  });
  eachBox([copy], (b) => {
    if (typeof b.script === "string") b.script = renameRefs(b.script, renames);
  });
  return renames;
}
