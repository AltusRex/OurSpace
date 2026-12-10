/**
 * "Steal this!" and "Join this!": copying a box you like from someone else's profile into your
 * own editor, MySpace style.
 *
 * These helpers are pure: they take the owner's layout (the source the editor saved, never the
 * compiled page) and return a copy that is safe to hand to a visitor. The copy is only ever kept
 * in the visitor's private "My boxes" list; it reaches a profile when the visitor places it and
 * saves, and then it is compiled again like any box they made themselves (sanitizer, link
 * filter, media proxy, script rules).
 *
 * Only the owner's own work gets a button: a box with a Lua script, or HTML that didn't come from
 * a template or the Custom box starter (isCustomBox). Stock boxes (a Top 8, comments, a video,
 * an untouched template box) are skipped: the visitor's editor has them already. That's decided
 * from the box's content every time, so it needs no marks in saved layouts.
 *
 * What a copy leaves behind:
 *  - hidden boxes (the owner hid them, so visitors never saw them);
 *  - the owner's uploaded photos and songs (`media:photo-N`, `media:audio-N`), which belong to them;
 *  - the owner's placement, and the "don't steal" switch itself.
 *
 * A box whose scripts host a shared space (`--@space name kind`) is offered as "Join this!"
 * instead: the copy's `--@space` lines become `--@join owner/name`, so it plays on the owner's
 * space rather than opening a new, empty one.
 */
import { EXTRA_HTML_KEY } from "./containers.js";
import type { ContainerInstance, Layout } from "./model.js";
import { mergeSpaceTags, parseSpaceTags, SPACE_NAME, USER_NAME, type HostedSpace } from "./script/spaces.js";

/** Visits every box in a tree, parents first. */
function walk(list: ContainerInstance[] | undefined, fn: (b: ContainerInstance) => void, depth = 0) {
  if (!Array.isArray(list) || depth > 8) return;
  for (const b of list) {
    if (!b || typeof b !== "object") continue;
    fn(b);
    walk(b.children, fn, depth + 1);
  }
}

/**
 * Box types that show the owner's own details (their header, About me words, their song). They
 * are never offered on their own, and a copy of a group blanks their words.
 */
export const PERSONAL_BOX_TYPES: ReadonlySet<string> = new Set(["header", "blurbs", "music-player"]);

/** HTML settings that make a box the owner's own work: a Custom box's content and "Additional HTML". */
const HTML_KEYS = ["html", EXTRA_HTML_KEY] as const;

/**
 * What the editor already gives everyone: the HTML of every template box and of the Custom box
 * starter. A box whose only content is one of these is "stock": the visitor has it already.
 * Templates write `{name}` where the member's name goes, so those become patterns.
 */
export interface StockHtml {
  exact: Set<string>;
  patterns: RegExp[];
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

export function stockHtml(layouts: Pick<Layout, "containers">[], extra: string[] = []): StockHtml {
  const exact = new Set<string>();
  const patterns: RegExp[] = [];
  const add = (v: unknown) => {
    if (typeof v !== "string" || !v.trim()) return;
    const html = squash(v);
    if (!html.includes("{name}")) return void exact.add(html);
    // Any display name, as the editor escaped it (no tags, no line breaks).
    const re = html.split("{name}").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^<>\\n]{1,120}");
    patterns.push(new RegExp(`^${re}$`));
  };
  for (const l of layouts) walk(l.containers, (b) => HTML_KEYS.forEach((k) => add(b.props?.[k])));
  extra.forEach(add);
  return { exact, patterns };
}

const isStock = (html: string, stock: StockHtml) => {
  const v = squash(html);
  return stock.exact.has(v) || stock.patterns.some((re) => re.test(v));
};

/**
 * Whether a box is the owner's own work, worth stealing: it (or a shown box inside it) has a
 * script, or HTML that didn't come from a template. Stock boxes with only settings (a Top 8, a
 * comments box, a video) and untouched template boxes are not: the visitor can add those already.
 */
export function isCustomBox(box: ContainerInstance, stock: StockHtml): boolean {
  const check = (b: ContainerInstance, depth: number): boolean => {
    if (!b || typeof b !== "object" || b.hidden === true || depth > 8) return false;
    if (typeof b.script === "string" && b.script.trim()) return true;
    for (const k of HTML_KEYS) {
      const v = b.props?.[k];
      if (typeof v === "string" && v.trim() && !(k === "html" && PERSONAL_BOX_TYPES.has(b.type)) && !isStock(v, stock)) return true;
    }
    return Array.isArray(b.children) && b.children.some((c) => check(c, depth + 1));
  };
  return check(box, 0);
}

/** The narrowest box that gets a "Steal this!" tag on the page; smaller ones are listed in View source instead. */
export const MIN_TAG_WIDTH = 120;

/**
 * Whether a box is too small for the tag on the page: a free-placement box narrower than
 * MIN_TAG_WIDTH, like a falling snowflake or a sticker. It can still be stolen from View source.
 * (The page's CSS also hides the tag on any free box that renders narrower, as a backstop.)
 */
export function taglessBox(layout: Pick<Layout, "canvas"> | null | undefined, box: ContainerInstance): boolean {
  if ((layout?.canvas as { mode?: unknown } | undefined)?.mode !== "free") return false;
  const w = (box.placement as { w?: unknown } | undefined)?.w;
  return typeof w === "number" && w < MIN_TAG_WIDTH;
}

/** Every script in a box tree. */
export function boxScripts(box: ContainerInstance): string[] {
  const out: string[] = [];
  walk([box], (b) => {
    if (typeof b.script === "string" && b.script.trim()) out.push(b.script);
  });
  return out;
}

/** The spaces a box tree's scripts host (`--@space`). Empty for an ordinary box. */
export const hostedSpaces = (box: ContainerInstance): HostedSpace[] => mergeSpaceTags(boxScripts(box)).hosts;

/**
 * The top-level boxes a visitor may steal: shown, not switched off by the owner, not one of the
 * owner's personal boxes, and the owner's own work (see isCustomBox).
 */
export function stealableBoxes(layout: Pick<Layout, "containers"> | null | undefined, stock: StockHtml): ContainerInstance[] {
  const list = Array.isArray(layout?.containers) ? layout!.containers : [];
  return list.filter(
    (b) => b && typeof b === "object" && typeof b.id === "string" && b.hidden !== true && b.noSteal !== true && !PERSONAL_BOX_TYPES.has(b.type) && isCustomBox(b, stock),
  );
}

export interface StolenBox {
  box: ContainerInstance;
  /** "join" when the box hosts a shared space and the copy joins it; "steal" otherwise. */
  mode: "steal" | "join";
  /** The spaces the copy joins, as `owner/name` (join mode only). */
  joins: string[];
  /** How many of the owner's uploaded photos or songs were left out. */
  droppedUploads: number;
}

const UPLOAD_REF = /media:(?:photo|audio)-\d+/g;

/**
 * The copy a visitor gets of one of `owner`'s boxes. `owner` is the owner's username, which goes
 * into `--@join` lines; anything that isn't a valid username is refused.
 */
export function stealCopy(box: ContainerInstance, owner: string): StolenBox {
  if (!USER_NAME.test(owner)) throw new Error("Not a username.");
  // A deep copy without anything that can't be JSON, and without the owner's uploads.
  let droppedUploads = 0;
  const text = JSON.stringify(box).replace(UPLOAD_REF, () => {
    droppedUploads++;
    return "";
  });
  const copy = JSON.parse(text) as ContainerInstance;

  // Hidden boxes inside it stay behind; so do the owner's switch and position.
  const prune = (b: ContainerInstance) => {
    delete b.hidden;
    delete b.noSteal;
    // Marks older editors added; they mean nothing on the visitor's profile.
    delete (b as { fromTemplate?: unknown }).fromTemplate;
    // The owner's About me words stay theirs, even inside a group.
    if (b.type === "blurbs" && b.props) for (const k of ["aboutMe", "meet"]) if (k in b.props) b.props[k] = "";
    if (Array.isArray(b.children)) {
      b.children = b.children.filter((ch) => ch && typeof ch === "object" && ch.hidden !== true);
      b.children.forEach(prune);
    }
  };
  prune(copy);
  const p = copy.placement as { w?: unknown; h?: unknown } | undefined;
  delete copy.placement;
  if (p && typeof p.w === "number" && typeof p.h === "number") copy.placement = { x: 0, y: 0, w: p.w, h: p.h };

  const hosts = hostedSpaces(copy).filter((h) => SPACE_NAME.test(h.name));
  if (!hosts.length) return { box: copy, mode: "steal", joins: [], droppedUploads };

  const names = new Set(hosts.map((h) => h.name));
  const full = (name: string) => `${owner}/${name}`;
  walk([copy], (b) => {
    if (typeof b.script === "string") b.script = memberScript(b.script, owner, names);
    // Boxes that show a space by its short name (a High scores box's "Shared board") point at the owner's.
    if (b.props && typeof b.props.space === "string" && names.has(b.props.space.toLowerCase())) b.props.space = full(b.props.space.toLowerCase());
  });
  return { box: copy, mode: "join", joins: hosts.map((h) => full(h.name)), droppedUploads };
}

/**
 * The member version of a host script: each `--@space name kind` line it hosts becomes
 * `--@join owner/name`, and `space("name")` calls name the owner's space in full. Lines that
 * aren't tags (comments mentioning "--@space" in the middle) are left alone.
 */
export function memberScript(source: string, owner: string, names: Set<string>): string {
  if (!USER_NAME.test(owner)) throw new Error("Not a username.");
  let header = false; // the note goes under the first tag, so a leading --@interactable stays first
  const out = source.replace(/^([ \t]*)--[ \t]*@space[ \t]+(\S+)[^\n]*$/gm, (line, indent: string, name: string) => {
    const n = name.toLowerCase();
    if (!names.has(n)) return line;
    const note = header ? "" : `\n${indent}-- Joined from ${owner}'s profile with "Join this!". You need to be friends with ${owner} for it to work.`;
    header = true;
    return `${indent}--@join ${owner}/${n}${note}`;
  });
  const calls = out.replace(/\bspace\(\s*(["'])([a-z][a-z0-9-]{0,31})\1\s*\)/g, (call, q: string, name: string) => (names.has(name) ? `space(${q}${owner}/${name}${q})` : call));
  return calls;
}

/** True when the copy's scripts only join (the check the tests and the server both rely on). */
export const copyHostsNothing = (box: ContainerInstance): boolean => boxScripts(box).every((s) => parseSpaceTags(s).hosts.length === 0);
