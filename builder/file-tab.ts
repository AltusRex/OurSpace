/**
 * The File tab: the whole .ourspace.json as one editable text, applied through the same check
 * as opening a file. While you type it is left alone; edits elsewhere refresh it only when it
 * has no unapplied changes, so nothing you typed is overwritten.
 */
import type { CompileOptions } from "../src/compile.js";
import { toLayoutFile } from "../src/layoutfile.js";
import type { Layout } from "../src/model.js";
import { checkLayout } from "../playground/storage.js";
import type { Store } from "../playground/store.js";

const text = (layout: Layout) => JSON.stringify(toLayoutFile(layout), null, 2);

export function setupFileTab(store: Store, opts: CompileOptions, onApplied: () => void) {
  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const area = $<HTMLTextAreaElement>("file-source");
  const state = $("file-state");
  let dirty = false;

  const refresh = () => {
    if (dirty) return;
    area.value = text(store.layout);
    area.classList.remove("bad");
  };
  const mark = (msg: string, bad = false) => {
    state.textContent = msg;
    area.classList.toggle("bad", bad);
  };

  store.on(refresh);
  refresh();

  area.addEventListener("input", () => {
    dirty = true;
    try {
      JSON.parse(area.value);
      mark("Changed. Press Apply to use it.");
    } catch (e) {
      mark(`Not valid JSON yet: ${(e as Error).message}`, true);
    }
  });

  $("file-apply").addEventListener("click", async () => {
    const report = await checkLayout(area.value, opts);
    if (!report.ok || !report.layout) {
      mark(`Can't apply: ${report.lines.map((l) => l.text).join(" ") || report.headline}`, true);
      return;
    }
    dirty = false;
    store.set(report.layout, "file");
    onApplied();
    const notes = report.lines.length;
    mark(notes ? `Applied. ${notes} note${notes === 1 ? "" : "s"}: see Checks.` : "Applied.");
  });

  $("file-reset").addEventListener("click", () => {
    dirty = false;
    refresh();
    mark("Back to what's in the editor.");
  });

  $("file-copy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(area.value);
      mark("Copied.");
    } catch {
      area.select();
      mark("Press Ctrl+C to copy.");
    }
  });
}
