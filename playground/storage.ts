/** Auto-save in this browser, plus saving and opening layout files with a version check. */
import { compileLayout, type CompileOptions } from "../src/compile.js";
import { readLayoutFile, toLayoutFile } from "../src/layoutfile.js";
import type { Layout } from "../src/model.js";
import { SPACECSS_VERSION } from "../src/version.js";

const KEY = "ourspace.playground.autosave";

export function autosave(layout: Layout) {
  try {
    localStorage.setItem(KEY, JSON.stringify(toLayoutFile(layout)));
  } catch {
    // Private window or storage blocked: auto-save is a convenience only.
  }
}

export function readAutosave(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function clearAutosave() {
  try {
    localStorage.removeItem(KEY);
  } catch {}
}

export function downloadLayout(layout: Layout) {
  const blob = new Blob([JSON.stringify(toLayoutFile(layout), null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `my-layout.ourspace.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export interface CheckReport {
  ok: boolean;
  layout: Layout | null;
  headline: string;
  lines: { level: "info" | "warning" | "error"; text: string }[];
}

/** Read a saved layout and check it against this version of the engine. */
export async function checkLayout(text: string, opts: CompileOptions): Promise<CheckReport> {
  const r = readLayoutFile(text);
  if (!r.ok || !r.layout) return { ok: false, layout: null, headline: "This file can't be opened.", lines: r.notes.map((t) => ({ level: "error", text: t })) };
  const lines: CheckReport["lines"] = r.notes.map((t) => ({ level: "info", text: t }));
  const compiled = await compileLayout(r.layout, opts);
  for (const d of compiled.diagnostics) lines.push({ level: d.level === "error" ? "error" : "warning", text: `${d.source}${d.line ? `, line ${d.line}` : ""}: ${d.message}` });
  const removed = compiled.diagnostics.length;
  const when = r.savedWith ? `Saved with version ${r.savedWith}, checked with ${SPACECSS_VERSION}.` : `Checked with version ${SPACECSS_VERSION}.`;
  const headline = removed ? `${when} ${removed} thing${removed === 1 ? "" : "s"} will be removed or changed.` : `${when} Everything still works.`;
  return { ok: true, layout: r.layout, headline, lines };
}
