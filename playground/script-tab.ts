/**
 * The editor's Script tab, shared by the playground and the live editor: the Lua text box,
 * starter scripts (which bring the boxes they need), and an instant syntax check.
 */
import type { ContainerInstance, Layout } from "../src/model.js";
import { SCRIPT_STARTERS } from "../src/script/starters.js";
import { allIds, type Store } from "./store.js";

export interface ScriptTabOptions {
  /** Returns null or "line N: problem". The playground leaves this out. */
  checkSyntax?: (source: string) => string | null;
}

export function setupScriptTab(store: Store, opts: ScriptTabOptions = {}) {
  const box = document.getElementById("script") as HTMLTextAreaElement | null;
  const status = document.getElementById("script-status");
  const starter = document.getElementById("script-starter") as HTMLSelectElement | null;
  if (!box) return;

  const check = () => {
    if (!status) return;
    const src = box.value;
    if (!src.trim()) {
      status.textContent = "No script. Pick a starter above, or write your own.";
      status.className = "panel-note";
      return;
    }
    const kb = new TextEncoder().encode(src).length / 1024;
    const tag = /^\s*--\s*@interactable\b/m.test(src) ? " Visitors press Play to start it (--@interactable)." : " It starts as soon as the profile opens.";
    const problem = opts.checkSyntax?.(src) ?? null;
    status.textContent = problem ? `Problem on ${problem}` : `${opts.checkSyntax ? "Looks good." : "Saved with your layout."}${tag} ${kb.toFixed(1)} KB.`;
    status.className = problem ? "panel-note bad" : "panel-note";
  };

  store.on((layout, source) => {
    if (source !== "script" && box.value !== (layout.script ?? "")) box.value = layout.script ?? "";
    check();
  });
  box.value = store.layout.script ?? "";
  check();

  box.addEventListener("input", () => store.set({ ...store.layout, script: box.value }, "script", "script-typing"));
  box.addEventListener("keydown", (e) => {
    if (e.key !== "Tab" || e.shiftKey) return;
    e.preventDefault();
    box.setRangeText("  ", box.selectionStart, box.selectionEnd, "end");
    box.dispatchEvent(new Event("input"));
  });

  if (starter) {
    for (const [key, s] of Object.entries(SCRIPT_STARTERS)) starter.append(Object.assign(document.createElement("option"), { value: key, textContent: s.label, title: s.description }));
    starter.addEventListener("change", () => {
      const key = starter.value;
      starter.value = "";
      const s = SCRIPT_STARTERS[key];
      if (!s) return;
      const replaced = starterReplaces(store.layout, key);
      const boxes = replaced.length ? ` This also replaces your ${replaced.map((id) => `"${id}"`).join(", ")} box${replaced.length === 1 ? "" : "es"}.` : "";
      if ((store.layout.script?.trim() || replaced.length) && !confirm(`Replace your script with "${s.label}"?${boxes} You can undo it.`)) return;
      store.set(withStarter(store.layout, key), "file");
    });
  }
}

/** Finds a box anywhere in the layout by id. */
function findById(list: ContainerInstance[], id: string): ContainerInstance | null {
  for (const b of list) {
    if (b.id === id) return b;
    const inner = b.children && findById(b.children, id);
    if (inner) return inner;
  }
  return null;
}

/** Removes boxes with these ids anywhere in the layout. */
function without(list: ContainerInstance[], ids: Set<string>): ContainerInstance[] {
  return list.filter((b) => !ids.has(b.id)).map((b) => (b.children ? { ...b, children: without(b.children, ids) } : b));
}

/**
 * Starter boxes that would replace a box you already have: one with the same name but a
 * different type, or one the starter builds from other boxes (like the game, which holds the
 * star). Boxes you already have with the same name and type are kept, with your changes.
 */
export function starterReplaces(layout: Layout, key: string): string[] {
  const out: string[] = [];
  for (const b of SCRIPT_STARTERS[key]?.boxes ?? []) {
    const mine = findById(layout.containers, b.id);
    const parts = [...allIds(b.children ?? [])].filter((id) => findById(layout.containers, id));
    const sameShape = mine && mine.type === b.type;
    // Parts that exist but aren't inside the box the starter builds them into.
    const loose = parts.filter((id) => !(sameShape && findById(mine.children ?? [], id)));
    if ((mine && !sameShape) || loose.length) out.push(...(mine ? [b.id] : []), ...parts);
  }
  return [...new Set(out)];
}

/** The layout with a starter's script, plus any of its boxes that aren't there yet. */
export function withStarter(layout: Layout, key: string): Layout {
  const s = SCRIPT_STARTERS[key];
  const next: Layout = structuredClone(layout);
  next.containers = without(next.containers, new Set(starterReplaces(layout, key)));
  const taken = allIds(next.containers);
  const free = next.canvas?.mode === "free";
  // On a free canvas, new boxes go below everything that's already there instead of on top of it.
  const bottom = (list: ContainerInstance[]) =>
    Math.max(0, ...list.map((b) => (b.placement && "h" in b.placement && !b.hidden ? b.placement.y + b.placement.h : 0)));
  const adding = s.boxes.filter((b) => !taken.has(b.id));
  const top = Math.min(...adding.map((b) => (b.placement && "y" in b.placement ? b.placement.y : 0)));
  const shift = free && next.containers.length ? bottom(next.containers) + 24 - top : 0;
  for (const b of adding) {
    const copy: ContainerInstance = structuredClone(b);
    if (!free) delete copy.placement;
    else if (copy.placement && "y" in copy.placement) copy.placement.y += shift;
    next.containers.push(copy);
  }
  next.script = s.script;
  return next;
}
