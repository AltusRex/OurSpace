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
 * What a copy leaves behind:
 *  - hidden boxes (the owner hid them, so visitors never saw them);
 *  - the owner's uploaded photos and songs (`media:photo-N`, `media:audio-N`), which belong to them;
 *  - the owner's placement, and the "don't steal" switch itself.
 *
 * A box whose scripts host a shared space (`--@space name kind`) is offered as "Join this!"
 * instead: the copy's `--@space` lines become `--@join owner/name`, so it plays on the owner's
 * space rather than opening a new, empty one.
 */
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
 * Boxes that came with a template, and boxes of a type the templates use, get no "Steal this!"
 * button. A layout saved before the marks existed is adopted once: every box in it counts as a
 * template box, except a Custom box the member added (the editor names those "box", "box-2", ...).
 */
const ADDED_CUSTOM_BOX = /^box(-[2-9]\d*)?$/;

/** A box the member added with the editor's "Custom box" button. */
const addedCustomBox = (b: { id: string; type: string }) => b.type === "box" && ADDED_CUSTOM_BOX.test(b.id);

/**
 * Marks every box in an older saved layout as a template box, except the Custom boxes the member
 * added. Boxes inside groups are marked too. The layout remembers it was adopted.
 */
export function adoptLegacyLayout(layout: Layout): Layout {
  if (layout?.stealMarks === true || !Array.isArray(layout?.containers)) return layout;
  return { ...layout, stealMarks: true, containers: adoptLegacyBoxes(layout.containers) };
}

/** The same, for a list of boxes (a compiled profile keeps no layout fields). */
export function adoptLegacyBoxes<T extends { id: string; type: string; fromTemplate?: boolean; children?: T[] }>(containers: T[]): T[] {
  const mark = (b: T): T => ({ ...b, fromTemplate: true, ...(b.children ? { children: b.children.map(mark) } : {}) }) as T;
  return containers.map((b) => (b && typeof b === "object" && !addedCustomBox(b) ? mark(b) : b));
}

/**
 * Box types that never get a "Steal this!" button: the profile's default header, About me and
 * music player boxes. They show the owner's own name, photo, words and song, so no copy is
 * offered for them, even when the owner has styled the box.
 */
export const DEFAULT_BOX_TYPES: ReadonlySet<string> = new Set(["header", "blurbs", "music-player"]);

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
 * Whether a top-level box may be stolen: it exists, isn't one of the default box types, isn't
 * hidden, and its owner didn't switch stealing off for it.
 */
export function stealableBoxes(layout: Pick<Layout, "containers" | "stealMarks"> | null | undefined): ContainerInstance[] {
  const list = Array.isArray(layout?.containers) ? (layout!.stealMarks === true ? layout!.containers : adoptLegacyBoxes(layout!.containers)) : [];
  return list.filter(
    (b) =>
      b &&
      typeof b === "object" &&
      typeof b.id === "string" &&
      !DEFAULT_BOX_TYPES.has(b.type) &&
      b.fromTemplate !== true &&
      b.hidden !== true &&
      b.noSteal !== true,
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

  // Hidden boxes inside it stay behind; so do the owner's switch, the template mark and the position.
  const prune = (b: ContainerInstance) => {
    delete b.hidden;
    delete b.noSteal;
    delete b.fromTemplate;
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
