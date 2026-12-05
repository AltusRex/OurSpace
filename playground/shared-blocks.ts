/**
 * The shared block library in the live editor: share a box you made so other members can add a
 * copy, and add theirs from the "Add a box" panel. Blocks are compiled again on your profile when
 * you save, like any box you make yourself. (The offline playground has no library.)
 */
import type { ContainerInstance } from "../src/model.js";
import { button, note, section, type Editor } from "./editor.js";
import { findBox, type Store } from "./store.js";
import { snapshotBoxStyles } from "./css-bridge.js";
import { toSaved } from "./my-boxes.js";

export interface SharedBlock {
  id: string;
  name: string;
  description: string;
  author: string;
  script: boolean;
  uses: number;
  mine: boolean;
  box: ContainerInstance;
}

async function call(url: string, init?: RequestInit) {
  const res = await fetch(url, { credentials: "same-origin", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const body = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) throw new Error(body?.error ?? `That didn't work (${res.status}).`);
  return body;
}

export function setupSharedBlocks(store: Store, editor: Editor, base = "/api/library") {
  let blocks: SharedBlock[] = [];
  let query = "";
  let message = "";
  let sharedFrom = "";
  let loaded = false;

  const load = async () => {
    try {
      blocks = ((await call(`${base}?q=${encodeURIComponent(query)}`)).blocks ?? []) as SharedBlock[];
      loaded = true;
    } catch (e) {
      message = (e as Error).message;
    }
    editor.renderPanel();
  };

  const add = (b: { id: string; box: ContainerInstance }) => {
    editor.insert(b.box);
    void call(`${base}/${encodeURIComponent(b.id)}/use`, { method: "POST", body: "{}" }).catch(() => {});
  };

  editor.inspectorExtras.push((b) => {
    const share = button("Share in the block library", async () => {
      const hit = findBox(store.layout.containers, b.id);
      if (!hit) return;
      const name = prompt("Name your block. Every member will see it in the block library:", hit.box.title || hit.box.id)?.trim();
      if (!name) return;
      const description = prompt("Say what it does, in a sentence (optional):", "")?.trim() ?? "";
      try {
        const portable = snapshotBoxStyles(store.layout, hit.box);
        if (!portable) throw new Error("Finish Your CSS before sharing this box so its visual styles go with it.");
        await call(base, { method: "POST", body: JSON.stringify({ name: name.slice(0, 60), description: description.slice(0, 300), box: toSaved(portable) }) });
        message = `Shared "${name.slice(0, 60)}". Members can add it from the block library.`;
        await load();
      } catch (e) {
        message = (e as Error).message;
      }
      sharedFrom = b.id;
      editor.renderPanel();
    });
    return section(
      "Block library",
      note("Share a copy of this box, with its style, the boxes inside it and its script, for any member to add to their profile. Shared blocks are public to members."),
      share,
      ...(message && sharedFrom === b.id ? [note(message)] : []),
    );
  });

  editor.paletteExtras.push(() => {
    const rows: HTMLElement[] = [];
    const search = document.createElement("input");
    search.type = "search";
    search.placeholder = "Search shared blocks";
    search.maxLength = 60;
    search.value = query;
    search.setAttribute("aria-label", "Search the block library");
    search.addEventListener("change", () => {
      query = search.value.trim();
      void load();
    });
    rows.push(search);
    if (loaded && !blocks.length) rows.push(note(query ? "No blocks match that search." : "Nobody has shared a block yet."));
    for (const item of blocks.slice(0, 20)) {
      const row = document.createElement("div");
      row.className = "my-box";
      const b = button(`${item.name}${item.script ? " ⚡" : ""}`, () => add(item));
      b.title = `${item.description ? `${item.description}\n` : ""}By ${item.author}, used by ${item.uses}${item.script ? ". It has a script." : ""}`;
      row.append(b);
      if (item.mine) {
        const del = button("✕", async () => {
          if (!confirm(`Take "${item.name}" out of the block library? Copies already on profiles stay.`)) return;
          sharedFrom = "";
          try {
            await call(`${base}/${encodeURIComponent(item.id)}/delete`, { method: "POST", body: "{}" });
            message = "";
          } catch (e) {
            message = (e as Error).message;
          }
          await load();
        }, "link");
        del.setAttribute("aria-label", `Take ${item.name} out of the block library`);
        row.append(del);
      }
      rows.push(row);
    }
    const more = document.createElement("a");
    more.href = "/library";
    more.target = "_blank";
    more.rel = "noopener";
    more.textContent = "Browse the whole library";
    rows.push(more);
    if (message && !sharedFrom) rows.push(note(message));
    return section("Block library", ...rows);
  });

  void load();
  return {
    /** Adds the block named in the page address (/edit?block=12), once the editor is ready. */
    async addFromAddress() {
      const id = new URLSearchParams(location.search).get("block");
      if (!id || !/^\d{1,12}$/.test(id)) return;
      history.replaceState(null, "", location.pathname);
      try {
        const { block } = await call(`${base}/${id}`);
        if (block?.box) add(block);
      } catch (e) {
        message = (e as Error).message;
        editor.renderPanel();
      }
    },
  };
}
