/**
 * Saved layout files, and checking a layout saved by one version when it's opened by another.
 *
 * File shape:
 *   { "format": "ourspace-layout", "savedWith": "0.2.0", "savedAt": "...", "layout": { ... } }
 *
 * `readLayoutFile` accepts that wrapper or a bare Layout, upgrades older shapes, and returns
 * plain-language notes. Running the result through `compileLayout` then reports anything the
 * current version would remove (unknown box types, CSS it no longer accepts, blocked links).
 */
import { LAYOUT_VERSION, type Layout } from "./model.js";
import { SPACECSS_VERSION } from "./version.js";

export const LAYOUT_FILE_FORMAT = "ourspace-layout";
const MAX_FILE_BYTES = 2 * 1024 * 1024;

export interface LayoutFile {
  format: typeof LAYOUT_FILE_FORMAT;
  savedWith: string;
  savedAt: string;
  layout: Layout;
}

export interface ReadResult {
  ok: boolean;
  layout: Layout | null;
  /** Version that saved the file, if it says. */
  savedWith: string | null;
  /** -1 older than this version, 0 same, 1 newer, null unknown. */
  age: -1 | 0 | 1 | null;
  notes: string[];
}

export function toLayoutFile(layout: Layout, now: Date = new Date()): LayoutFile {
  return { format: LAYOUT_FILE_FORMAT, savedWith: SPACECSS_VERSION, savedAt: now.toISOString(), layout };
}

export function readLayoutFile(input: unknown): ReadResult {
  const notes: string[] = [];
  let savedWith: string | null = null;
  let raw: any = input;
  if (typeof raw === "string") {
    if (raw.length > MAX_FILE_BYTES) return fail("This file is larger than 2 MB, so it isn't a layout file.");
    try {
      raw = JSON.parse(raw);
    } catch {
      return fail("This file isn't a layout file (it isn't valid JSON).");
    }
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fail("This file isn't a layout file.");

  let layout: any;
  if (raw.format === LAYOUT_FILE_FORMAT) {
    savedWith = typeof raw.savedWith === "string" ? raw.savedWith : null;
    layout = raw.layout;
  } else if (Array.isArray(raw.containers)) {
    layout = raw;
    notes.push("This is a bare layout without version information, so it was checked as if it were current.");
  } else {
    return fail("This file isn't a layout file.");
  }
  if (!layout || typeof layout !== "object" || !Array.isArray(layout.containers)) return fail("The layout inside this file is damaged.");

  const age = savedWith ? (Math.sign(compareVersions(savedWith, SPACECSS_VERSION)) as -1 | 0 | 1) : null;
  if (age === 1) notes.push(`Saved with a newer version (${savedWith}) than this one (${SPACECSS_VERSION}). Newer features may be skipped.`);
  if (age === -1) notes.push(`Saved with version ${savedWith}; checked and upgraded for ${SPACECSS_VERSION}.`);

  // Migrations. Each step upgrades one older shape and says what it did.
  layout = structuredClone(layout);
  if (layout.version === undefined) layout.version = LAYOUT_VERSION;
  if (layout.version !== LAYOUT_VERSION) notes.push(`Layout format ${String(layout.version)} isn't known; it was read as format ${LAYOUT_VERSION}.`);
  layout.version = LAYOUT_VERSION;
  for (const c of walk(layout.containers)) {
    // 0.1.x grid placements used `layer`; free placements use `z`. Both are still read.
    if (c && c.placement && typeof c.placement === "object" && "layer" in c.placement && "x" in c.placement) {
      c.placement.z ??= c.placement.layer;
      delete c.placement.layer;
    }
  }
  return { ok: true, layout, savedWith, age, notes };

  function fail(msg: string): ReadResult {
    return { ok: false, layout: null, savedWith, age: null, notes: [msg] };
  }
}

function* walk(list: any[]): Generator<any> {
  for (const c of list ?? []) {
    yield c;
    if (Array.isArray(c?.children)) yield* walk(c.children);
  }
}

/** Compare dotted versions numerically: "0.10.0" > "0.9.1". */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  const pb = b.split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}
