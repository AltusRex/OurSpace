/**
 * Checks the profile frame applies to script commands before they touch the page. The engine
 * already validated them, but the frame doesn't trust the worker: these run again on every one.
 */
import type { Command, Ease } from "./engine.js";

/** Styles a script may change on its own boxes, and nothing that can load anything. */
export const SCRIPT_STYLE_PROPS: ReadonlySet<string> = new Set([
  "color",
  "background-color",
  "border-color",
  "border-width",
  "border-style",
  "border-radius",
  "font-size",
  "font-weight",
  "font-style",
  "font-family",
  "text-align",
  "text-decoration",
  "text-shadow",
  "letter-spacing",
  "line-height",
  "box-shadow",
  "filter",
  "cursor",
  "z-index",
  "padding",
  "outline-color",
]);

/** Props whose quick changes count as flashing (see ScriptLimits.flashesPerSecond). */
const FLASHY_PROPS = new Set(["color", "background-color", "border-color", "filter", "box-shadow", "outline-color"]);

const SAFE_VALUE = /^[a-zA-Z0-9#.,%()\s+-]{1,120}$/;
const BAD_VALUE = /url|image|expression|attr|var|env|element|paint|\\|@|javascript/i;
const SAFE_CURSOR = /^(auto|default|pointer|crosshair|move|grab|grabbing|text|wait|help|progress|not-allowed|none|zoom-in|zoom-out)$/;

/** The style value to apply, or null if this prop or value isn't allowed. */
export function safeStyle(prop: string, value: string): string | null {
  const p = prop.trim().toLowerCase();
  const v = value.trim();
  if (!SCRIPT_STYLE_PROPS.has(p) || !SAFE_VALUE.test(v) || BAD_VALUE.test(v)) return null;
  if (p === "cursor" && !SAFE_CURSOR.test(v)) return null;
  if (p === "z-index" && !/^-?\d{1,4}$/.test(v)) return null;
  return v;
}

/** Whether a command changes how a box looks fast enough to count toward the flash limit. */
export function isFlash(cmd: Command): boolean {
  switch (cmd.op) {
    case "show":
    case "hide":
      return true;
    case "fade":
      return cmd.time < 0.3;
    case "style":
      return FLASHY_PROPS.has(cmd.prop.trim().toLowerCase());
    default:
      return false;
  }
}

export const EASE_CSS: Record<Ease, string> = {
  linear: "linear",
  ease: "ease",
  "ease-in": "ease-in",
  "ease-out": "ease-out",
  bounce: "cubic-bezier(.34,1.56,.64,1)",
};

/** Keeps a box's flash times and says whether one more is allowed right now. */
export function allowFlash(times: number[], now: number, perSecond: number): boolean {
  while (times.length && now - times[0] >= 1000) times.shift();
  if (times.length >= perSecond) return false;
  times.push(now);
  return true;
}
