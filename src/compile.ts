/**
 * compileLayout: the single save-time pipeline. Takes an untrusted Layout (from either editor),
 * validates it, sanitizes every piece, resolves every URL through the hooks, and returns a
 * CompiledProfile that is safe to store and render many times.
 */
import { effectCss, normalizeBoxEffects, normalizePageEffects, type PageEffects } from "./effects.js";
import { containerType, CONTAINER_TYPE_NAMES, EXTRA_HTML_KEY, EMBED_PROVIDERS, parseEmbedLink, type PropSpec } from "./containers.js";
import { compileDeclarations, compileStylesheet, DEFAULT_LIMITS, ID_PREFIX, ROOT_CLASS, type CssEnv, type CssLimits } from "./css.js";
import { Diagnostics, type Diagnostic } from "./diagnostics.js";
import { ResolveCache, type Hooks } from "./hooks.js";
import { sanitizeUserHtml, type HtmlEnv } from "./html.js";
import { LAYOUT_VERSION, type Canvas, type ContainerInstance, type Layout } from "./model.js";
import { isInteractable } from "./script/limits.js";
import { adoptLegacyLayout } from "./steal.js";

export interface CompileOptions {
  hooks: Hooks;
  /** Origin of the platform media host, e.g. "https://media.ourspace.example". */
  mediaOrigin: string;
  /** Wraps approved outbound links, e.g. (u) => `https://ourspace.example/out?u=${encodeURIComponent(u)}`. */
  outbound?: (finalUrl: string) => string;
  limits?: Partial<CssLimits>;
  maxContainers?: number;
  /** All of a profile's scripts together, in bytes (default 32 KB). */
  maxScriptBytes?: number;
  /** How many scripts one profile may have: the profile script plus box scripts (default 20). */
  maxScripts?: number;
  /** Embed sites an admin switched off (keys of EMBED_PROVIDERS). Saving warns; the content Worker hides them. */
  embedsOff?: readonly string[];
}

/** A normalized container: every prop is safe to print (after escaping text). */
export interface CompiledContainer {
  id: string;
  type: string;
  title: string | null;
  props: Record<string, unknown>;
  children: CompiledContainer[];
  column?: "left" | "right" | "full";
  /** The owner switched "Steal this!" off for this box. */
  noSteal?: boolean;
  /** The box came with a template, so it has no "Steal this!" button. */
  fromTemplate?: boolean;
}

export interface CompiledProfile {
  version: typeof LAYOUT_VERSION;
  canvas: CompiledCanvas;
  containers: CompiledContainer[];
  /** The layout had been checked for template marks, so its boxes are up to date. */
  stealMarks?: boolean;
  /** Compiled, scoped CSS: theme + visual-editor styles + placement + user CSS, in that order. */
  css: string;
  /** Third-party origins that embeds may frame (used for the CSP frame-src). */
  frameOrigins: string[];
  /** The profile's Lua script, if it has one. Rendered as data, never as HTML or JavaScript. */
  script?: string;
  /** The script starts with `--@interactable`: visitors press Play to start it. */
  interactable?: boolean;
  /** Scripts attached to boxes, in page order. Each sees its box as `self`. Same rules as `script`. */
  boxScripts?: BoxScript[];
  /** Page effects (weather), already checked against the platform's list. */
  effects?: PageEffects;
  diagnostics: Diagnostic[];
}

export interface BoxScript {
  box: string;
  script: string;
}

const SAFE_ID = /^[a-z][a-z0-9-]{0,31}$/;
const SAFE_TOKEN = /^[a-z][a-z0-9-]{0,31}$/;
const MAX_DEPTH = 3;
const MIN_FREE_SIZE = 24;
const MAX_FREE_HEIGHT = 4000;
const MAX_FREE_TOP = 20000;

export async function compileLayout(input: unknown, opts: CompileOptions): Promise<CompiledProfile> {
  const cache = new ResolveCache(opts.hooks, opts.mediaOrigin);
  // Pass 1 collects every URL and link; pass 2 runs with everything resolved.
  let result = runPass(input, opts, cache);
  if (result.pending) {
    await cache.flush();
    result = runPass(input, opts, cache);
    if (result.pending) throw new Error("SpaceCSS internal error: URLs still pending after resolution");
  }
  return result.profile;
}

function runPass(input: unknown, opts: CompileOptions, cache: ResolveCache): { profile: CompiledProfile; pending: boolean } {
  const d = new Diagnostics();
  let pending = false;
  const limits = { ...DEFAULT_LIMITS, ...(opts.limits ?? {}) };
  const cssEnv = (source: string): CssEnv => ({
    asset: (u, k) => cache.asset(u, k),
    mediaOrigin: opts.mediaOrigin,
    containerTypes: CONTAINER_TYPE_NAMES,
    limits,
    diagnostics: d,
    source,
  });
  const htmlEnv = (source: string): HtmlEnv => ({
    css: cssEnv(source),
    link: (u) => cache.link(u),
    outbound: opts.outbound ?? ((u) => u),
    onPending: () => (pending = true),
  });

  const layout = validateShape(input, d);
  const canvas = normalizeCanvas(layout.canvas, d);
  const cssParts: string[] = [];
  const frameOrigins = new Set<string>();
  const seenIds = new Set<string>();
  let count = 0;
  const rawBoxScripts: { box: string; script: unknown }[] = [];
  let freeCursor = 0;
  const freeBoxes: { id: string; x: number; y: number }[] = [];
  const maxContainers = opts.maxContainers ?? 80;

  // Theme tokens -> custom properties on the root.
  const themeDecls: string[] = [];
  for (const [token, value] of Object.entries(layout.theme ?? {})) {
    if (!SAFE_TOKEN.test(token) || typeof value !== "string" || /[;{}]/.test(value)) {
      d.warn("theme", `Theme setting "${String(token).slice(0, 40)}" was skipped.`);
      continue;
    }
    const r = compileDeclarations(`--${token}: ${value}`, cssEnv(`theme "${token}"`));
    if (r.pending) pending = true;
    if (r.css) themeDecls.push(r.css);
  }
  if (themeDecls.length) cssParts.push(`.${ROOT_CLASS}{${themeDecls.join(";")}}`);

  const normalize = (c: ContainerInstance, depth: number, parentIsGroup: boolean): CompiledContainer | null => {
    const label = `box #${typeof c?.id === "string" ? c.id.slice(0, 32) : "?"}`;
    if (!c || typeof c !== "object") return null;
    if (++count > maxContainers) {
      d.error("layout", `A profile can have at most ${maxContainers} boxes; the rest were skipped.`);
      return null;
    }
    if (typeof c.id !== "string" || !SAFE_ID.test(c.id)) {
      d.warn("layout", `A box has an invalid id "${String(c.id).slice(0, 40)}" and was skipped. Use lowercase letters, numbers and dashes.`);
      return null;
    }
    if (seenIds.has(c.id)) {
      d.warn("layout", `Two boxes use the id "${c.id}"; the second was skipped.`);
      return null;
    }
    seenIds.add(c.id);
    const type = containerType(c.type);
    if (!type) {
      d.warn(label, `Unknown box type "${String(c.type).slice(0, 40)}"; skipped.`);
      return null;
    }
    if (c.hidden === true) return null;

    const props = normalizeProps(type.props, c.props ?? {}, label, d, cache, htmlEnv(label), () => (pending = true));
    if (c.type === "embed") {
      // A pasted link decides the site, type and id; a bare id uses the chosen site and type.
      const id = typeof props.id === "string" ? props.id.trim() : "";
      const ref = /[/:]/.test(id) ? parseEmbedLink(id) : null;
      if (ref) {
        props.provider = ref.provider;
        props.kind = ref.kind;
        props.id = ref.id;
      } else {
        props.id = id;
      }
      const prov = EMBED_PROVIDERS[props.provider as string];
      if (opts.embedsOff?.includes(props.provider as string)) {
        d.warn(label, `${prov.label} players are switched off on OurSpace right now. This one is saved, but visitors see a note instead until an admin turns ${prov.label} back on.`);
      }
      const kinds = Object.keys(prov.kinds);
      const kind = kinds.includes(props.kind as string) ? (props.kind as string) : kinds[0];
      props.kind = kind;
      if (id && (ref || prov.kinds[kind].test(id))) {
        props.src = prov.url(kind, props.id as string);
        frameOrigins.add(prov.origin);
      } else if (id) {
        d.warn(label, /[/:]/.test(id) ? `That link isn't a ${Object.values(EMBED_PROVIDERS).map((p) => p.label).join(", ")} link this box can play.` : `"${id.slice(0, 40)}" isn't a valid ${prov.label} ${kind} id.`);
      }
    }

    // Visual-editor style map: each entry compiled on its own, so a value can't break out.
    if (c.style && typeof c.style === "object") {
      const decls: string[] = [];
      for (const [prop, value] of Object.entries(c.style)) {
        if (typeof value !== "string" || !/^-{0,2}[a-z][a-z0-9-]*$/i.test(prop) || /[;{}]/.test(value)) {
          d.warn(label, `Style "${prop.slice(0, 40)}" was skipped.`);
          continue;
        }
        const r = compileDeclarations(`${prop}: ${value}`, cssEnv(`${label} style`));
        if (r.pending) pending = true;
        if (r.css) decls.push(r.css);
      }
      if (decls.length) cssParts.push(`.${ROOT_CLASS} #${ID_PREFIX}${c.id}{${decls.join(";")}}`);
    }

    // Tilt, in any layout mode. The CSS rotate property (not transform) so a script's moves
    // and spins add to it instead of replacing it.
    const rot = clampInt(c.rotate ?? (canvas.mode === "free" && !parentIsGroup ? (c.placement as any)?.rotate : 0) ?? 0, -180, 180, 0);
    if (rot) cssParts.push(`.${ROOT_CLASS} #${ID_PREFIX}${c.id}{rotate:${rot}deg}`, `.${ROOT_CLASS} #${ID_PREFIX}${c.id}{--sc-tilt:${rot}deg}`);

    // No-code effects: only known names survive, and the CSS comes from the platform's tables.
    if (c.effects !== undefined) {
      const fx = normalizeBoxEffects(c.effects);
      if (fx) cssParts.push(effectCss(`.${ROOT_CLASS} #${ID_PREFIX}${c.id}`, fx));
      else if (c.effects && typeof c.effects === "object" && Object.keys(c.effects).length) d.warn(label, "That effect isn't one OurSpace knows; it was skipped.");
    }

    // Placement.
    let column: CompiledContainer["column"];
    const pl = c.placement as any;
    if (canvas.mode === "grid" && !parentIsGroup && pl && typeof pl === "object" && "col" in pl) {
      const col = clampInt(pl.col, 1, canvas.columns, 1);
      const span = clampInt(pl.colSpan, 1, canvas.columns - col + 1, 1);
      const row = clampInt(pl.row, 1, 500, 1);
      const rspan = clampInt(pl.rowSpan, 1, 200, 1);
      const z = clampInt(pl.layer ?? 0, 0, 50, 0);
      cssParts.push(`.${ROOT_CLASS} #${ID_PREFIX}${c.id}{grid-column:${col}/span ${span};grid-row:${row}/span ${rspan};z-index:${z}}`);
    } else if (canvas.mode === "free" && !parentIsGroup) {
      const f = pl && typeof pl === "object" && "x" in pl ? pl : { x: 0, y: freeCursor, w: Math.min(canvas.width, 400), h: 200 };
      const w = clampInt(f.w, MIN_FREE_SIZE, canvas.width, 300);
      const x = clampInt(f.x, 0, canvas.width - w, 0);
      const h = clampInt(f.h, MIN_FREE_SIZE, MAX_FREE_HEIGHT, 200);
      const y = clampInt(f.y, 0, MAX_FREE_TOP, 0);
      const z = clampInt(f.z ?? 0, 0, 100, 0);
      freeCursor = Math.max(freeCursor, y + h + 16);
      freeBoxes.push({ id: c.id, x, y });
      cssParts.push(
        `.${ROOT_CLASS} #${ID_PREFIX}${c.id}{left:${x}px;top:${y}px;width:${w}px;height:${h}px;z-index:${z}}`,
      );
    } else if (canvas.mode === "classic" && !parentIsGroup) {
      column = pl?.column === "right" || pl?.column === "full" ? pl.column : "left";
    }

    if (c.type === "group") {
      cssParts.push(
        `.${ROOT_CLASS} #${ID_PREFIX}${c.id}>.content>.group-inner{display:flex;flex-direction:${props.direction};gap:${props.gap}px}`,
      );
    }

    let children: CompiledContainer[] = [];
    if (Array.isArray(c.children) && c.children.length) {
      if (!type.acceptsChildren) d.warn(label, `A ${type.label} can't hold other boxes; its children were skipped.`);
      else if (depth >= MAX_DEPTH) d.warn(label, `Groups can be nested at most ${MAX_DEPTH} deep.`);
      else children = c.children.map((ch) => normalize(ch, depth + 1, true)).filter((x): x is CompiledContainer => !!x);
    }

    let title: string | null = null;
    if (typeof c.title === "string") title = c.title.slice(0, 120);
    else if (!type.untitled) title = type.defaultTitle;

    if (typeof c.script === "string" && c.script.trim()) rawBoxScripts.push({ box: c.id, script: c.script });
    return {
      id: c.id,
      type: c.type,
      title,
      props,
      children,
      ...(column ? { column } : {}),
      ...(c.noSteal === true ? { noSteal: true } : {}),
      ...(c.fromTemplate === true ? { fromTemplate: true } : {}),
    };
  };

  const prepared = adoptLegacyLayout(layout);
  const containers = prepared.containers
    .map((c) => normalize(c, 1, false))
    .filter((x): x is CompiledContainer => !!x);

  // Classic mode keeps the author's order within each column; `order` can override.
  if (canvas.mode === "classic") {
    const orderOf = new Map(prepared.containers.map((c, i) => [c?.id, typeof (c?.placement as any)?.order === "number" ? (c.placement as any).order : i]));
    containers.sort((a, b) => (orderOf.get(a.id) ?? 0) - (orderOf.get(b.id) ?? 0));
  }

  // Free mode: reading order (top to bottom, then left to right) is what phones and screen
  // readers get, so the DOM follows it.
  if (canvas.mode === "free") {
    const pos = new Map(freeBoxes.map((b) => [b.id, b]));
    containers.sort((a, b) => {
      const pa = pos.get(a.id)!, pb = pos.get(b.id)!;
      return pa.y - pb.y || pa.x - pb.x;
    });
    canvas.height = Math.max(200, freeCursor);
  }

  // User CSS last, so it can override everything above.
  if (typeof layout.css === "string" && layout.css.trim()) {
    const r = compileStylesheet(layout.css, cssEnv("profile CSS"));
    if (r.pending) pending = true;
    if (r.css) cssParts.push(r.css);
  }

  // The script is stored as text. It only ever reaches visitors as a data attribute that the
  // script runtime reads, so nothing in it can become HTML or JavaScript.
  // Every script on the profile shares one size budget and one count limit.
  let budget = opts.maxScriptBytes ?? 32 * 1024;
  let slots = opts.maxScripts ?? 20;
  const take = (raw: unknown, where: string): string | null => {
    const src = normalizeScript(typeof raw === "string" ? raw : "", Math.max(0, budget), d, where);
    if (!src) return null;
    if (slots <= 0) {
      d.error("script", `A profile can have at most ${opts.maxScripts ?? 20} scripts; ${where} wasn't saved.`);
      return null;
    }
    slots--;
    budget -= new TextEncoder().encode(src).length;
    return src;
  };
  const script = take(layout.script, "the profile script");
  const pageEffects = normalizePageEffects(layout.effects);
  if (layout.effects && !pageEffects && Object.keys(layout.effects).length) d.warn("effects", "That page effect isn't one OurSpace knows; it was skipped.");
  const boxScripts: BoxScript[] = [];
  for (const b of rawBoxScripts) {
    const src = take(b.script, `the script on box "${b.box}"`);
    if (src) boxScripts.push({ box: b.box, script: src });
  }

  return {
    pending,
    profile: {
      version: LAYOUT_VERSION,
      canvas,
      containers,
      ...(prepared.stealMarks ? { stealMarks: true } : {}),
      css: cssParts.join("\n"),
      frameOrigins: [...frameOrigins].sort(),
      ...(script ? { script, interactable: isInteractable(script) } : {}),
      ...(boxScripts.length ? { boxScripts } : {}),
      ...(pageEffects ? { effects: pageEffects } : {}),
      diagnostics: d.items,
    },
  };
}

function normalizeProps(
  specs: PropSpec[],
  raw: Record<string, unknown>,
  label: string,
  d: Diagnostics,
  cache: ResolveCache,
  html: HtmlEnv,
  onPending: () => void,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const spec of specs) {
    const v = raw[spec.key];
    if (spec.key === EXTRA_HTML_KEY && (typeof v !== "string" || !v.trim())) continue;
    switch (spec.kind) {
      case "text": {
        let s = typeof v === "string" ? v.slice(0, spec.maxLength) : spec.default ?? "";
        if (spec.pattern && s && !spec.pattern.test(s)) {
          d.warn(label, `${spec.label}: ${spec.patternHint ?? "invalid value"}.`);
          s = spec.default ?? "";
        }
        out[spec.key] = s;
        break;
      }
      case "html":
        out[spec.key] = typeof v === "string" ? sanitizeUserHtml(v, html, `${label} ${spec.label}`) : spec.default ?? "";
        break;
      case "number":
        out[spec.key] = clampInt(v, spec.min, spec.max, spec.default);
        break;
      case "boolean":
        out[spec.key] = typeof v === "boolean" ? v : spec.default;
        break;
      case "select":
        out[spec.key] = typeof v === "string" && spec.options.includes(v) ? v : spec.default;
        break;
      case "media": {
        out[spec.key] = null;
        if (typeof v !== "string" || !v) {
          if (spec.required) d.warn(label, `${spec.label} isn't set yet.`);
          break;
        }
        if (!/^(https?:\/\/|media:)/i.test(v)) {
          d.warn(label, `${spec.label} must be an uploaded file or an http(s) address.`);
          break;
        }
        const r = cache.asset(v, spec.assetKind);
        if (r === undefined) onPending();
        else if (r === null) d.warn(label, `${spec.label} couldn't be copied to our media server.`);
        else out[spec.key] = r;
        break;
      }
      case "link":
        out[spec.key] = typeof v === "string" && v ? checkOneLink(v, label, spec.label, d, cache, html, onPending) : null;
        break;
      case "links": {
        const items = Array.isArray(v) ? v.slice(0, spec.max) : [];
        const kept: { label: string; href: string }[] = [];
        for (const it of items) {
          const l = it as any;
          if (!l || typeof l.url !== "string") continue;
          const text = typeof l.label === "string" && l.label.trim() ? l.label.slice(0, 80) : l.url.slice(0, 80);
          const href = checkOneLink(l.url, label, text, d, cache, html, onPending);
          if (href) kept.push({ label: text, href });
        }
        out[spec.key] = kept;
        break;
      }
    }
  }
  return out;
}

function checkOneLink(
  url: string,
  label: string,
  what: string,
  d: Diagnostics,
  cache: ResolveCache,
  html: HtmlEnv,
  onPending: () => void,
): string | null {
  if (!/^https?:\/\//i.test(url)) {
    d.warn(label, `${what}: links must start with http:// or https://.`);
    return null;
  }
  const v = cache.link(url);
  if (v === undefined) {
    onPending();
    return null;
  }
  if (!v.ok) {
    d.warn(label, `${what}: link removed (${v.reason}).`);
    return null;
  }
  return html.outbound(v.finalUrl);
}

/** Whether a layout (as sent by an editor) has any script: the profile script or one on a box. */
export function layoutHasScript(layout: unknown): boolean {
  const l = layout as Partial<Layout> | null;
  const filled = (s: unknown) => typeof s === "string" && s.trim() !== "";
  const inBoxes = (list: unknown, depth = 0): boolean =>
    Array.isArray(list) && depth < 8 && list.some((c) => c && typeof c === "object" && (filled((c as ContainerInstance).script) || inBoxes((c as ContainerInstance).children, depth + 1)));
  return !!l && (filled(l.script) || inBoxes(l.containers));
}

function validateShape(input: unknown, d: Diagnostics): Layout {
  const l = (input ?? {}) as any;
  if (l.version !== undefined && l.version !== LAYOUT_VERSION) d.warn("layout", `Layout version ${String(l.version)} was read as version ${LAYOUT_VERSION}.`);
  return {
    version: LAYOUT_VERSION,
    theme: l.theme && typeof l.theme === "object" && !Array.isArray(l.theme) ? l.theme : {},
    canvas: l.canvas && typeof l.canvas === "object" ? l.canvas : undefined,
    containers: Array.isArray(l.containers) ? l.containers : [],
    ...(l.stealMarks === true ? { stealMarks: true } : {}),
    css: typeof l.css === "string" ? l.css : "",
    script: typeof l.script === "string" ? l.script : "",
    effects: l.effects && typeof l.effects === "object" && !Array.isArray(l.effects) ? l.effects : undefined,
  };
}

function normalizeScript(raw: string | undefined, maxBytes: number, d: Diagnostics, where = "the profile script"): string | null {
  // Control characters other than tabs and newlines have no business in a script.
  const script = (raw ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
  if (!script.trim()) return null;
  const bytes = new TextEncoder().encode(script).length;
  if (bytes > maxBytes) {
    d.error("script", `There isn't room for ${where}: it's ${Math.ceil(bytes / 1024)} KB, and ${Math.max(0, Math.floor(maxBytes / 1024))} KB of the profile's script space is left. It wasn't saved.`);
    return null;
  }
  return script;
}

export interface CompiledCanvas extends Required<Canvas> {
  /** Free mode: canvas height in px, derived from the lowest box. 0 otherwise. */
  height: number;
}

function normalizeCanvas(c: Canvas | undefined, _d: Diagnostics): CompiledCanvas {
  const mode = c?.mode === "grid" || c?.mode === "free" ? c.mode : "classic";
  return {
    mode,
    height: 0,
    width: clampInt(c?.width, 320, 2400, mode === "classic" ? 800 : 960),
    columns: clampInt(c?.columns, 1, 24, 12),
    rowHeight: clampInt(c?.rowHeight, 8, 400, 40),
    fullWidth: c?.fullWidth === "anywhere" ? "anywhere" : "top",
    split: clampInt(c?.split, 20, 80, 40),
  };
}

function clampInt(v: unknown, min: number, max: number, dflt: number): number {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : dflt;
  return Math.min(max, Math.max(min, n));
}
