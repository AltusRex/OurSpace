/**
 * "My boxes": boxes you saved to reuse, with their style, children and script. Save one from a
 * box's inspector; add it again from the "Add a box" panel. The live editor keeps them on your
 * account; the playground keeps them in this browser.
 */
import type { ContainerInstance } from "../src/model.js";
import { READY_BOXES } from "../src/script/ready-boxes.js";
import { button, note, section, type Editor } from "./editor.js";
import { findBox, type Store } from "./store.js";
import { snapshotBoxStyles } from "./css-bridge.js";

export interface SavedBox {
  id: string;
  name: string;
  box: ContainerInstance;
}

export interface BoxLibrary {
  list(): Promise<SavedBox[]>;
  save(name: string, box: ContainerInstance): Promise<SavedBox>;
  remove(id: string): Promise<void>;
}

export const MAX_SAVED_BOXES = 50;
export const MAX_SAVED_BOX_BYTES = 64 * 1024;

/**
 * The box as it gets saved: no place on the page (only its size), everything else kept. A saved
 * box is the member's own, so it loses the template mark and can be stolen like any box they add.
 */
export function toSaved(box: ContainerInstance): ContainerInstance {
  const copy = structuredClone(box);
  const p = copy.placement as { w?: number; h?: number } | undefined;
  delete copy.placement;
  if (p && typeof p.w === "number" && typeof p.h === "number") copy.placement = { x: 0, y: 0, w: p.w, h: p.h };
  delete copy.hidden;
  const unmark = (b: ContainerInstance) => {
    delete b.fromTemplate;
    b.children?.forEach(unmark);
  };
  unmark(copy);
  return copy;
}

/** Keeps saved boxes in this browser (the playground has no accounts). */
export function localLibrary(key = "ourspace-my-boxes"): BoxLibrary {
  const read = (): SavedBox[] => {
    try {
      const v = JSON.parse(localStorage.getItem(key) ?? "[]");
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  };
  const write = (list: SavedBox[]) => {
    try {
      localStorage.setItem(key, JSON.stringify(list));
    } catch {
      throw new Error("This browser wouldn't save it (storage may be full or switched off).");
    }
  };
  return {
    list: async () => read(),
    save: async (name, box) => {
      const list = read();
      if (list.length >= MAX_SAVED_BOXES) throw new Error(`You can keep up to ${MAX_SAVED_BOXES} boxes. Delete one first.`);
      const item = { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name, box: toSaved(box) };
      write([...list, item]);
      return item;
    },
    remove: async (id) => write(read().filter((b) => b.id !== id)),
  };
}

/** Keeps saved boxes on the signed-in account (the live editor). */
export function apiLibrary(base = "/api/boxes"): BoxLibrary {
  const call = async (url: string, init?: RequestInit) => {
    const res = await fetch(url, { credentials: "same-origin", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
    const body = (await res.json().catch(() => ({}))) as any;
    if (!res.ok) throw new Error(body?.error ?? `That didn't work (${res.status}).`);
    return body;
  };
  return {
    list: async () => ((await call(base)).boxes ?? []) as SavedBox[],
    save: async (name, box) => (await call(base, { method: "POST", body: JSON.stringify({ name, box: toSaved(box) }) })).box as SavedBox,
    remove: async (id) => void (await call(`${base}/${encodeURIComponent(id)}/delete`, { method: "POST", body: "{}" })),
  };
}

export function setupMyBoxes(store: Store, editor: Editor, lib: BoxLibrary) {
  let saved: SavedBox[] = [];
  let message = "";
  let savedFrom = ""; // the box the last save message is about
  const refresh = async () => {
    try {
      saved = await lib.list();
    } catch (e) {
      message = (e as Error).message;
    }
    editor.renderPanel();
  };

  editor.inspectorExtras.push((b) => {
    const save = button("Save to My boxes", async () => {
      const hit = findBox(store.layout.containers, b.id);
      if (!hit) return;
      const name = prompt("Name this box so you can find it in My boxes:", hit.box.title || hit.box.id)?.trim();
      if (!name) return;
      try {
        const portable = snapshotBoxStyles(store.layout, hit.box);
        if (!portable) throw new Error("Finish Your CSS before saving this box so its visual styles can be preserved.");
        await lib.save(name.slice(0, 60), portable);
        message = `Saved "${name.slice(0, 60)}" to My boxes. Add it again from the "Add a box" panel.`;
      } catch (e) {
        message = (e as Error).message;
      }
      savedFrom = b.id;
      await refresh();
    });
    return section("My boxes", note("Keep a copy of this box, with its style, the boxes inside it and its script, to add again later."), save, ...(message && savedFrom === b.id ? [note(message)] : []));
  });

  // Ready-made boxes with scripts, to use as they are or to learn from.
  editor.paletteExtras.push(() => {
    const grid = document.createElement("div");
    grid.className = "palette";
    for (const r of Object.values(READY_BOXES)) {
      const b = button(r.label, () => editor.insert(r.box));
      b.title = r.description;
      grid.append(b);
    }
    return section("Ready-made boxes", grid, note("Each comes with its own script. Add one, then open its script from the box's settings to see how it works."));
  });

  editor.paletteExtras.push(() => {
    const rows: HTMLElement[] = [];
    if (!saved.length) rows.push(note('Boxes you save with "Save to My boxes" show up here.'));
    for (const item of saved) {
      const row = document.createElement("div");
      row.className = "my-box";
      const add = button(item.name, () => editor.insert(item.box));
      add.title = `Add a copy of "${item.name}"${item.box.script ? " (it has a script)" : ""}`;
      const del = button("✕", async () => {
        if (!confirm(`Delete "${item.name}" from My boxes? Boxes already on your profile stay.`)) return;
        savedFrom = "";
        message = "";
        try {
          await lib.remove(item.id);
        } catch (e) {
          message = (e as Error).message;
        }
        await refresh();
      }, "link");
      del.setAttribute("aria-label", `Delete ${item.name} from My boxes`);
      row.append(add, del);
      rows.push(row);
    }
    if (message && !savedFrom) rows.push(note(message));
    return section("My boxes", ...rows);
  });

  void refresh();
}
