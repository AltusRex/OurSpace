/**
 * Limits for Lua profile scripts. These are the defaults; the site keeps its own copy in the
 * site_settings table so an admin can loosen or tighten them without a code change, and passes
 * them to the profile frame at render time.
 */
export interface ScriptLimits {
  /** All of a profile's scripts together (the profile script and every box's), in bytes. Checked when a profile is saved. */
  maxBytes: number;
  /** How many scripts one profile may have (the profile script plus box scripts). */
  maxScripts: number;
  /** Lua instructions one callback (start-up, a timer, a click) may run before it's stopped. */
  instructionsPerCall: number;
  /** Callbacks that may run out of budget before the whole script is paused. */
  strikes: number;
  /** Timers that may be waiting at once. */
  maxTimers: number;
  /** Shortest timer interval, in seconds (about 30 frames a second). */
  minInterval: number;
  /** Commands (moves, text changes, ...) a script may send per second. Extra ones are dropped. */
  commandsPerSecond: number;
  /** Times per second one box may flash: show/hide, fade, or a colour change. Protects visitors from strobing. */
  flashesPerSecond: number;
  /** Longest text a script may put in a box. */
  maxText: number;
  /** Seconds between high-score submissions from one visit. */
  scoreInterval: number;
  /** Sounds and notes the whole profile may start per second. 0 turns script sound off. */
  soundsPerSecond: number;
  /** Memory one script may keep alive, in MB. Past it the script is stopped for good. */
  maxMemoryMB: number;
}

export const DEFAULT_SCRIPT_LIMITS: ScriptLimits = {
  maxBytes: 32 * 1024,
  maxScripts: 20,
  instructionsPerCall: 200_000,
  strikes: 3,
  maxTimers: 50,
  minInterval: 0.03,
  commandsPerSecond: 600,
  flashesPerSecond: 3,
  maxText: 500,
  scoreInterval: 2,
  soundsPerSecond: 8,
  maxMemoryMB: 16,
};

/** Clamps untrusted limit values (from settings or the page) into ranges that stay safe. */
export function normalizeLimits(raw: Partial<Record<keyof ScriptLimits, unknown>> | null | undefined): ScriptLimits {
  const out = { ...DEFAULT_SCRIPT_LIMITS };
  const clamp = (k: keyof ScriptLimits, min: number, max: number) => {
    const v = Number(raw?.[k]);
    if (Number.isFinite(v)) out[k] = Math.min(max, Math.max(min, v));
  };
  clamp("maxBytes", 1024, 256 * 1024);
  clamp("maxScripts", 1, 100);
  clamp("instructionsPerCall", 10_000, 5_000_000);
  clamp("strikes", 1, 20);
  clamp("maxTimers", 1, 500);
  clamp("minInterval", 0.016, 10);
  clamp("commandsPerSecond", 10, 5000);
  clamp("flashesPerSecond", 1, 10);
  clamp("maxText", 10, 5000);
  clamp("scoreInterval", 0.5, 600);
  clamp("maxMemoryMB", 1, 256);
  clamp("soundsPerSecond", 0, 30);
  return out;
}

/** A script that starts with a `--@interactable` line waits for the visitor to press Play. */
export const isInteractable = (source: string) => /^\s*--\s*@interactable\b/m.test(source);

/** `--@interactable game` puts the Play button on the box named "game". Null when no box is named. */
export const playBox = (source: string): string | null => /^\s*--\s*@interactable[ \t]+([a-z][a-z0-9-]{0,31})\b/m.exec(source)?.[1] ?? null;
