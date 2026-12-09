/**
 * The Layout document: the ONE shared model behind every way of customizing a profile.
 *
 * - The raw-CSS editor edits `css` (plus `html` fields inside containers).
 * - A drag-and-drop editor edits `containers`, `placement`, `style` and `theme`.
 *
 * Both are compiled through the same pipeline (see compile.ts), so there is exactly one
 * security choke point no matter which editor produced the change. Structured edits are
 * turned into CSS text and then validated exactly like hand-written CSS.
 */

import type { BoxEffects, PageEffects } from "./effects.js";

export const LAYOUT_VERSION = 1 as const;

/** Theme tokens. Each becomes a CSS custom property (`--bg`, `--text`, ...) on the profile root. */
export interface Theme {
  [token: string]: string;
}

/**
 * - classic: MySpace two-column flow.
 * - grid: boxes snap to a column grid.
 * - free: boxes sit anywhere at any size (drag-and-drop editor default). On phones, free and
 *   grid layouts fall back to a single column in reading order.
 */
export type CanvasMode = "classic" | "grid" | "free";

export interface Canvas {
  mode: CanvasMode;
  /** Max content width in px (classic) or canvas width in px (grid, free). 320..2400. */
  width?: number;
  /** Grid only: number of columns (1..24) and row height in px (8..400). */
  columns?: number;
  rowHeight?: number;
  /**
   * Classic only. "top" (the default, and how older layouts look): every full-width box sits in
   * one strip above the two columns. "anywhere": the box list is read in order, and each
   * full-width box splits the page into sections, so wide boxes can sit between column boxes.
   */
  fullWidth?: "top" | "anywhere";
  /** Classic only: the left column's share of the width, in percent (20..80). Default 40 (2:3). */
  split?: number;
}

export type ClassicPlacement = { column: "left" | "right" | "full"; order?: number };
export type GridPlacement = { col: number; row: number; colSpan: number; rowSpan: number; layer?: number };
/**
 * Free placement in px, relative to the top-left of the canvas. `rotate` (degrees) is the old
 * place for a free box's tilt; `ContainerInstance.rotate` wins when both are set.
 */
export type FreePlacement = { x: number; y: number; w: number; h: number; z?: number; rotate?: number };
export type Placement = ClassicPlacement | GridPlacement | FreePlacement;

/** Structured style set by a visual editor: CSS property -> value, validated like any CSS. */
export type StyleMap = Record<string, string>;

export interface ContainerInstance {
  /** User-chosen slug, unique per layout: [a-z][a-z0-9-]{0,31}. Exposed to CSS as `#<id>`. */
  id: string;
  /** A type from the container registry (containers.ts). */
  type: string;
  /** Type-specific settings, validated by the container type's schema. */
  props?: Record<string, unknown>;
  placement?: Placement;
  style?: StyleMap;
  /** Optional title shown in the box header; most types have a default. */
  title?: string;
  /** Tilt in degrees, -180..180, around the box's centre. Works in every layout mode. */
  rotate?: number;
  /** No-code effects (src/effects.ts): named motion for this box, picked in the editor. */
  effects?: BoxEffects;
  hidden?: boolean;
  /** The owner switched "Steal this!" off for this box: visitors get no button and no copy. */
  noSteal?: boolean;
  /**
   * The box came with a template (the editor's "Start from" list). Visitors get no "Steal this!"
   * button for it, even when the owner has styled or changed it; boxes the owner adds have no flag.
   */
  fromTemplate?: boolean;
  /**
   * A Lua script attached to this box (see src/script/). It sees this box as `self`, and like
   * the profile script it can move, change and listen to any of the profile's own boxes.
   */
  script?: string;
  /** Child containers, for types that accept children (e.g. `group`). Max depth 3. */
  children?: ContainerInstance[];
}

export interface Layout {
  version: typeof LAYOUT_VERSION;
  theme?: Theme;
  canvas?: Canvas;
  containers: ContainerInstance[];
  /**
   * Set once a saved layout has been checked for `fromTemplate` marks. Older layouts don't have
   * it, so adoptLegacyLayout() treats their boxes as template boxes one time (see src/steal.ts).
   */
  stealMarks?: boolean;
  /** Hand-written SpaceCSS (normal CSS plus aliases). */
  css?: string;
  /**
   * A Lua profile script (see src/script/). It can only move, change and listen to this
   * profile's own boxes, by their ids. Runs in a worker inside the sandboxed profile frame.
   */
  script?: string;
  /** No-code page effects (src/effects.ts), such as falling snow. */
  effects?: PageEffects;
}

/** Per-render data supplied by the platform (never by the layout author). */
export interface ProfileData {
  user: { name: string; picture?: string; headline?: string; mood?: string; status?: string; online?: boolean };
  /**
   * Friends in Top 8 order (ranked first, then the rest). `top` marks the ones the owner picked
   * for their Top 8: once any are picked, the Top friends box shows only those.
   */
  friends?: { name: string; url: string; picture?: string; top?: boolean }[];
  /** How many friends the profile has in all (`friends` may be cut short). */
  friendCount?: number;
  comments?: { author: string; authorUrl: string; picture?: string; date: string; text: string }[];
  /** Best scores from this profile's script game, highest first (High scores box). */
  scores?: { name: string; url: string; score: number }[];
  /**
   * Shared spaces (connected scripts: boards, stores, counters) this profile hosts or has joined. `space` is the full name
   * (host/name); `names` are the names this profile's boxes and scripts may use for it (the short
   * name too, on the host's own profile).
   */
  spaceBoards?: {
    space: string;
    names: string[];
    /** "board" (default), "store" or "counter". */
    kind?: string;
    scores: { name: string; url: string; score: number }[];
    /** A store's entries, newest first (no names: scripts never learn who wrote what). */
    entries?: { key: string; value: string | number | boolean }[];
    /** A counter's number. */
    value?: number;
  }[];
  /** Latest blog entries anyone who can see the profile may read, newest first (Blog box). */
  blog?: { title: string; url: string; date: string; mood?: string }[];
  /** Link to the member's whole blog. */
  blogUrl?: string;
  /** Embed sites an admin switched off: their players show a note instead and never load. */
  embedsOff?: string[];
  /** Platform-generated links for the contact box (add friend, message, ...). */
  actions?: { label: string; url: string }[];
}

export interface Viewer {
  /** Visitor's own "Allow autoplay" setting (on by default on the site). When not true, nothing plays on load. */
  allowAutoplay?: boolean;
  /** Visitor's own "Straighten tilted boxes" setting (Settings, Accessibility): boxes show unturned. */
  straightenBoxes?: boolean;
  /**
   * Show a "Steal this!" (or "Join this!") link on each top-level box, pointing at this address
   * plus the box id: the main site's confirm page, e.g. https://ourspace.example/u/writer/steal/.
   * The page there checks everything again; the link itself changes nothing.
   */
  stealBase?: string;
}
