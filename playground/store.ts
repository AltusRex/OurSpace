/** The playground's single source of truth: the Layout, with undo/redo. */
import type { ContainerInstance, Layout } from "../src/model.js";

export type Source = "init" | "css" | "script" | "boxes" | "design" | "inspector" | "history" | "file";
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
