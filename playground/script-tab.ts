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
      if (store.layout.script?.trim() && !confirm(`Replace your script with "${s.label}"? You can undo it.`)) return;
      store.set(withStarter(store.layout, key), "file");
    });
  }
}

/** The layout with a starter's script, plus any of its boxes that aren't there yet. */
export function withStarter(layout: Layout, key: string): Layout {
  const s = SCRIPT_STARTERS[key];
  const next: Layout = structuredClone(layout);
  const taken = allIds(next.containers);
  const free = next.canvas?.mode === "free";
  for (const b of s.boxes) {
    if (taken.has(b.id)) continue;
    const copy: ContainerInstance = structuredClone(b);
    if (!free) delete copy.placement;
    next.containers.push(copy);
  }
  next.script = s.script;
  return next;
}
