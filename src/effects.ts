/**
 * No-code effects: ready-made motion for boxes and the whole page, picked from lists in the
 * editor. Nobody writes code or CSS for them, and they need no script, so they work on every
 * profile, including ones without scripting.
 *
 * Safety: a layout only ever names an effect. The CSS for it is the platform's own (EFFECTS_CSS
 * and effectCss below), built from these fixed tables, so nothing a member types reaches a
 * stylesheet. Nothing here flashes: the fastest colour change is a slow hue cycle. Visitors whose
 * system asks for reduced motion get none of it (BASE_CSS's reduced-motion rule, plus the
 * weather layer is hidden).
 *
 * Effects move boxes with the individual `translate`, `scale` and `rotate` properties. Scripts
 * move boxes with `transform`, so the two add up instead of fighting. A box's tilt lives in
 * `--sc-tilt`, so spinning and wiggling start from it.
 */

export interface BoxEffects {
  /** Plays all the time. */
  idle?: string;
  /** Plays while the pointer is over the box. */
  hover?: string;
  /** Plays once when the profile opens. */
  enter?: string;
  speed?: EffectSpeed;
}

export interface PageEffects {
  /** Things drifting down (or up) over the whole profile. */
  weather?: string;
  amount?: "few" | "some" | "lots";
  /** Hex colour for the weather; each kind has its own default. */
  color?: string;
}

export type EffectSpeed = "slow" | "normal" | "fast";

interface Effect {
  label: string;
  /** The animation for this effect at normal speed, without the keyframes' name prefix. */
  anim: string;
}

const P = "sc-fx-";

export const IDLE_EFFECTS: Record<string, Effect> = {
  float: { label: "Float gently", anim: "float 4s ease-in-out infinite" },
  bounce: { label: "Bounce", anim: "bounce 1.6s ease-in-out infinite" },
  pulse: { label: "Pulse (grow and shrink)", anim: "pulse 2.4s ease-in-out infinite" },
  wiggle: { label: "Wiggle", anim: "wiggle 2.5s ease-in-out infinite" },
  swing: { label: "Swing like a sign", anim: "swing 3s ease-in-out infinite" },
  spin: { label: "Spin slowly", anim: "spin 12s linear infinite" },
  heartbeat: { label: "Heartbeat", anim: "heartbeat 1.8s ease-in-out infinite" },
  glow: { label: "Glow", anim: "glow 2.6s ease-in-out infinite" },
  rainbow: { label: "Rainbow colours", anim: "rainbow 8s linear infinite" },
};

export const HOVER_EFFECTS: Record<string, Effect> = {
  grow: { label: "Grow", anim: "grow .25s ease-out forwards" },
  lift: { label: "Lift up", anim: "lift .25s ease-out forwards" },
  tilt: { label: "Tilt", anim: "tilt .3s ease-out forwards" },
  jiggle: { label: "Jiggle", anim: "wiggle .5s ease-in-out 2" },
  spin: { label: "Spin around once", anim: "spin .8s ease-in-out 1" },
  glow: { label: "Glow", anim: "glow-on .3s ease-out forwards" },
};

export const ENTER_EFFECTS: Record<string, Effect> = {
  fade: { label: "Fade in", anim: "fade-in .9s ease-out both" },
  rise: { label: "Slide up", anim: "rise .8s ease-out both" },
  "from-left": { label: "Slide in from the left", anim: "from-left .8s ease-out both" },
  "from-right": { label: "Slide in from the right", anim: "from-right .8s ease-out both" },
  zoom: { label: "Zoom in", anim: "zoom-in .7s cubic-bezier(.34,1.56,.64,1) both" },
  drop: { label: "Drop in and bounce", anim: "drop-in 1s cubic-bezier(.34,1.56,.64,1) both" },
  "spin-in": { label: "Spin in", anim: "spin-in .9s ease-out both" },
};

export const WEATHER: Record<string, { label: string; glyphs: string[]; color: string; rise?: boolean }> = {
  snow: { label: "Falling snow", glyphs: ["❄", "❅", "•"], color: "#ffffff" },
  hearts: { label: "Floating hearts", glyphs: ["♥", "♡"], color: "#ff4f9a", rise: true },
  stars: { label: "Falling stars", glyphs: ["★", "☆", "✦"], color: "#ffd84a" },
  sparkles: { label: "Sparkles", glyphs: ["✦", "✧", "·"], color: "#fff6a8" },
  petals: { label: "Flower petals", glyphs: ["✿", "❀"], color: "#ffb3d1" },
  bubbles: { label: "Bubbles", glyphs: ["○", "◦"], color: "#9fe3ff", rise: true },
  confetti: { label: "Confetti", glyphs: ["■", "▲", "●"], color: "" },
  leaves: { label: "Autumn leaves", glyphs: ["❦", "❧"], color: "#d9772b" },
};

export const WEATHER_AMOUNT = { few: 12, some: 24, lots: 40 } as const;
const SPEED_FACTOR: Record<EffectSpeed, number> = { slow: 1.6, normal: 1, fast: 0.6 };
const HEX = /^#[0-9a-f]{3}([0-9a-f]{3})?$/i;
const CONFETTI = ["#ff4f4f", "#ffb02e", "#ffe14a", "#3ddc84", "#3db4ff", "#b46bff"];

const own = <T>(table: Record<string, T>, key: unknown): key is string => typeof key === "string" && Object.hasOwn(table, key);

/** Keeps only known effect names. Returns null when nothing is left. */
export function normalizeBoxEffects(raw: unknown): BoxEffects | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const out: BoxEffects = {};
  if (own(IDLE_EFFECTS, r.idle)) out.idle = r.idle;
  if (own(HOVER_EFFECTS, r.hover)) out.hover = r.hover;
  if (own(ENTER_EFFECTS, r.enter)) out.enter = r.enter;
  if (!out.idle && !out.hover && !out.enter) return null;
  if (r.speed === "slow" || r.speed === "fast") out.speed = r.speed;
  return out;
}

export function normalizePageEffects(raw: unknown): PageEffects | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!own(WEATHER, r.weather)) return null;
  const out: PageEffects = { weather: r.weather };
  if (r.amount === "few" || r.amount === "lots") out.amount = r.amount;
  if (typeof r.color === "string" && HEX.test(r.color)) out.color = r.color.toLowerCase();
  return out;
}

/** "bounce 1.6s ease-in-out infinite" at the given speed, with the platform prefix. */
function timed(anim: string, speed: EffectSpeed, delay = 0): string {
  const [name, dur, ...rest] = anim.split(" ");
  const secs = Math.round(parseFloat(dur) * SPEED_FACTOR[speed] * 100) / 100;
  return `${P}${name} ${secs}s${delay ? ` ${Math.round(delay * 100) / 100}s` : ""} ${rest.join(" ")}`;
}

/**
 * The CSS for one box's effects. `selector` is the box's own, already-safe selector. Every other
 * part comes from the tables above.
 */
export function effectCss(selector: string, fx: BoxEffects): string {
  const speed = fx.speed ?? "normal";
  const anims: string[] = [];
  let lead = 0;
  if (fx.enter && own(ENTER_EFFECTS, fx.enter)) {
    const e = ENTER_EFFECTS[fx.enter];
    anims.push(timed(e.anim, speed));
    lead = parseFloat(e.anim.split(" ")[1]) * SPEED_FACTOR[speed];
  }
  // The idle effect starts once the entrance is over.
  if (fx.idle && own(IDLE_EFFECTS, fx.idle)) anims.push(timed(IDLE_EFFECTS[fx.idle].anim, speed, lead));
  const rules: string[] = [];
  if (anims.length) rules.push(`${selector}{animation:${anims.join(",")}}`);
  if (fx.hover && own(HOVER_EFFECTS, fx.hover)) {
    // The hover animation replaces the idle one while the pointer is on the box.
    rules.push(`${selector}:hover{animation:${timed(HOVER_EFFECTS[fx.hover].anim, speed === "slow" ? "normal" : speed)}}`);
  }
  return rules.join("\n");
}

/** A small, repeatable spread of numbers, so the same layout always looks the same. */
const spread = (i: number, salt: number) => {
  const x = Math.sin((i + 1) * 12.9898 + salt * 78.233) * 43758.5453;
  return x - Math.floor(x);
};

/** The weather layer's HTML. Decorative only: hidden from screen readers and never clickable. */
export function weatherHtml(fx: PageEffects): string {
  if (!fx.weather || !own(WEATHER, fx.weather)) return "";
  const w = WEATHER[fx.weather];
  const n = WEATHER_AMOUNT[fx.amount ?? "some"];
  const color = fx.color && HEX.test(fx.color) ? fx.color : w.color;
  const bits: string[] = [];
  for (let i = 0; i < n; i++) {
    const left = (spread(i, 1) * 100).toFixed(1);
    const dur = (8 + spread(i, 2) * 10).toFixed(1);
    const delay = (-spread(i, 3) * 18).toFixed(1);
    const size = Math.round(10 + spread(i, 4) * 16);
    const sway = Math.round(spread(i, 5) * 60 - 30);
    const c = color || CONFETTI[i % CONFETTI.length];
    bits.push(
      `<span style="left:${left}%;font-size:${size}px;color:${c};--sway:${sway}px;animation-duration:${dur}s;animation-delay:${delay}s">${w.glyphs[i % w.glyphs.length]}</span>`,
    );
  }
  return `<div class="sc-weather${w.rise ? " rise" : ""}" aria-hidden="true">${bits.join("")}</div>`;
}

/** Keyframes and the weather layer, added to every profile's base CSS. */
export const EFFECTS_CSS = `
@keyframes ${P}float{0%,100%{translate:0 0}50%{translate:0 -10px}}
@keyframes ${P}bounce{0%,100%{translate:0 0}30%{translate:0 -18px}50%{translate:0 0}65%{translate:0 -6px}80%{translate:0 0}}
@keyframes ${P}pulse{0%,100%{scale:1}50%{scale:1.05}}
@keyframes ${P}wiggle{0%,100%{rotate:var(--sc-tilt,0deg)}25%{rotate:calc(var(--sc-tilt,0deg) - 3deg)}75%{rotate:calc(var(--sc-tilt,0deg) + 3deg)}}
@keyframes ${P}swing{0%,100%{rotate:calc(var(--sc-tilt,0deg) - 4deg)}50%{rotate:calc(var(--sc-tilt,0deg) + 4deg)}}
@keyframes ${P}spin{from{rotate:var(--sc-tilt,0deg)}to{rotate:calc(var(--sc-tilt,0deg) + 360deg)}}
@keyframes ${P}heartbeat{0%,40%,100%{scale:1}10%,30%{scale:1.06}20%{scale:1.01}}
@keyframes ${P}glow{0%,100%{box-shadow:0 0 0 rgba(255,255,255,0)}50%{box-shadow:0 0 18px 4px var(--accent,#ff66cc)}}
@keyframes ${P}rainbow{from{filter:hue-rotate(0deg)}to{filter:hue-rotate(360deg)}}
@keyframes ${P}grow{to{scale:1.06}}
@keyframes ${P}lift{to{translate:0 -6px;box-shadow:0 10px 18px rgba(0,0,0,.3)}}
@keyframes ${P}tilt{to{rotate:calc(var(--sc-tilt,0deg) + 3deg)}}
@keyframes ${P}glow-on{to{box-shadow:0 0 16px 4px var(--accent,#ff66cc)}}
@keyframes ${P}fade-in{from{opacity:0}to{opacity:1}}
@keyframes ${P}rise{from{opacity:0;translate:0 30px}to{opacity:1;translate:0 0}}
@keyframes ${P}from-left{from{opacity:0;translate:-60px 0}to{opacity:1;translate:0 0}}
@keyframes ${P}from-right{from{opacity:0;translate:60px 0}to{opacity:1;translate:0 0}}
@keyframes ${P}zoom-in{from{opacity:0;scale:.6}to{opacity:1;scale:1}}
@keyframes ${P}drop-in{from{opacity:0;translate:0 -120px}60%{opacity:1;translate:0 8px}to{translate:0 0}}
@keyframes ${P}spin-in{from{opacity:0;scale:.5;rotate:calc(var(--sc-tilt,0deg) - 180deg)}to{opacity:1;scale:1;rotate:var(--sc-tilt,0deg)}}
@keyframes ${P}fall{from{translate:0 -10vh}50%{translate:var(--sway,0) 50vh}to{translate:0 110vh}}
@keyframes ${P}up{from{translate:0 110vh}50%{translate:var(--sway,0) 50vh}to{translate:0 -10vh}}
.sc-weather{position:fixed;inset:0;overflow:hidden;pointer-events:none;z-index:2147483000}
.sc-weather span{position:absolute;top:0;line-height:1;opacity:.85;animation-name:${P}fall;animation-timing-function:linear;animation-iteration-count:infinite;text-shadow:0 0 2px rgba(0,0,0,.25)}
.sc-weather.rise span{animation-name:${P}up}
@media (prefers-reduced-motion:reduce){.sc-weather{display:none}}
`;
