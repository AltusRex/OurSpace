/** Snapshots: named copies of the layout kept in this browser's storage. */
import { readLayoutFile, toLayoutFile } from "../src/layoutfile.js";
import type { Store } from "../playground/store.js";

const KEY = "ourspace.builder.snapshots";
const MAX = 30;

interface Snapshot {
  name: string;
  at: number;
  file: unknown;
}

function read(): Snapshot[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((s) => s && typeof s.name === "string" && typeof s.at === "number") : [];
  } catch {
    return [];
  }
}

function write(list: Snapshot[]): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX)));
    return true;
  } catch {
    return false;
  }
}

export function setupSnapshots(store: Store, say: (msg: string) => void) {
  const list = document.getElementById("snaps") as HTMLUListElement;

  function render() {
    const snaps = read();
    if (!snaps.length) {
      list.replaceChildren(Object.assign(document.createElement("li"), { textContent: "No snapshots yet. Use Take snapshot under File and snapshots." }));
      return;
    }
    list.replaceChildren(
      ...snaps.map((s, i) => {
        const li = document.createElement("li");
        const name = Object.assign(document.createElement("b"), { textContent: s.name });
        const when = Object.assign(document.createElement("small"), { textContent: new Date(s.at).toLocaleString() });
        const restore = Object.assign(document.createElement("button"), { type: "button", textContent: "Restore" });
        restore.addEventListener("click", () => {
          const r = readLayoutFile(JSON.stringify(s.file));
          if (!r.ok || !r.layout) return say(`Couldn't restore "${s.name}": ${r.notes.join(" ")}`);
          store.set(r.layout, "file");
          say(`Restored "${s.name}". Undo brings back what you had.`);
        });
        const del = Object.assign(document.createElement("button"), { type: "button", textContent: "Delete" });
        del.addEventListener("click", () => {
          const next = read();
          next.splice(i, 1);
          write(next);
          render();
        });
        li.append(name, when, restore, del);
        return li;
      }),
    );
  }

  document.getElementById("snap-save")!.addEventListener("click", () => {
    const name = `Snapshot ${new Date().toLocaleString()}`;
    const ok = write([{ name, at: Date.now(), file: toLayoutFile(store.layout) }, ...read()]);
    say(ok ? `Saved "${name}". Find it in the Snapshots tab.` : "This browser wouldn't save the snapshot (storage is full or blocked). Use Save file instead.");
    render();
  });
  render();
}
