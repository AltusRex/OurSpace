/**
 * SpaceCSS: normal CSS plus friendly aliases, compiled into CSS that is safe to serve.
 *
 * Safety model (defense in depth; each layer assumes the others failed):
 *   1. A real parser (css-tree), never regex. Anything it can't parse is dropped.
 *   2. Allowlists: known properties only, a small set of at-rules, denied functions.
 *   3. Every url() (and the string forms hidden in image-set()/src()) goes through the
 *      re-host hook, so a visitor's browser never contacts a third party.
 *   4. Every top-level selector is scoped under `.sc-root`.
 *   5. Budgets cap size and complexity, so a layout can't freeze a visitor's browser.
 *   6. The output is re-parsed and verified; any surprise fails closed.
 *   7. The output is made safe to embed in a <style> element.
 * The renderer adds two more layers: a CSP and a sandboxed, cookieless iframe.
 */
import { byteLength } from "./util.js";
import * as csstree from "css-tree";
import type { AssetKind } from "./hooks.js";
import { Diagnostics } from "./diagnostics.js";

export interface CssLimits {
  maxSourceBytes: number;
  maxRules: number;
  maxSelectorsPerRule: number;
  maxCompoundsPerSelector: number;
  maxDeclarations: number;
  maxKeyframes: number;
  maxFontFaces: number;
  maxUrls: number;
  maxAtRuleDepth: number;
  maxOutputBytes: number;
}

export const DEFAULT_LIMITS: CssLimits = {
  maxSourceBytes: 128 * 1024,
  maxRules: 3000,
  maxSelectorsPerRule: 64,
  maxCompoundsPerSelector: 16,
  maxDeclarations: 12000,
  maxKeyframes: 100,
  maxFontFaces: 12,
  maxUrls: 300,
  maxAtRuleDepth: 4,
  maxOutputBytes: 256 * 1024,
};

export interface CssEnv {
  /** Asset lookup: internal URL, null (rejected) or undefined (pending, first pass). */
  asset: (url: string, kind: AssetKind) => string | null | undefined;
  mediaOrigin: string;
  /** Container type names usable as selectors, e.g. `top8 { ... }`. */
  containerTypes: ReadonlySet<string>;
  limits: CssLimits;
  diagnostics: Diagnostics;
  /** Label used in diagnostics, e.g. "profile CSS" or "style of #music". */
  source: string;
}

export const ROOT_CLASS = "sc-root";
export const TYPE_CLASS_PREFIX = "sc-t-";
export const ID_PREFIX = "u-";

const ALLOWED_AT_RULES = new Set(["media", "supports", "container", "keyframes", "-webkit-keyframes", "font-face"]);
const GROUPING_AT_RULES = new Set(["media", "supports", "container"]);
const FONT_FACE_DESCRIPTORS = new Set([
  "font-family", "src", "font-weight", "font-style", "font-display", "unicode-range", "font-stretch",
  "ascent-override", "descent-override", "line-gap-override", "size-adjust",
]);
const DENIED_PROPERTIES = /^(-[a-z]+-)?(behavior|binding)$|binding/;
const DENIED_FUNCTIONS = new Set(["expression", "javascript", "vbscript", "-moz-binding", "element", "-moz-element"]);
const URL_STRING_FUNCTIONS = new Set(["image-set", "-webkit-image-set", "src", "url"]);
const SAFE_ID = /^[a-z][a-z0-9-]{0,31}$/;

/** Declaration-level aliases: friendly shortcuts that expand to real CSS. */
export const DECLARATION_ALIASES: Record<string, (value: string) => string> = {
  glitter: (v) => `background-image: ${v}; background-repeat: repeat`,
  rounded: (v) => `border-radius: ${v}`,
  "text-glow": (v) => `text-shadow: 0 0 4px ${v}, 0 0 10px ${v}`,
  "box-glow": (v) => `box-shadow: 0 0 14px ${v}`,
  blink: (v) => (/^(on|yes|true)$/i.test(v.trim()) ? "animation: sc-blink 1s step-end infinite" : "animation: none"),
  "rainbow-text": (v) =>
    /^(on|yes|true)$/i.test(v.trim())
      ? "background-image: linear-gradient(90deg, red, orange, yellow, green, blue, indigo, violet); -webkit-background-clip: text; background-clip: text; color: transparent"
      : "",
  "scroll-box": (v) => `max-height: ${v}; overflow: auto`,
};

/** Selector aliases besides container types. */
const ROOT_ALIASES = new Set(["body", "html", "profile"]);

interface Ctx {
  topLevel: boolean;
  inKeyframes: boolean;
  inFontFace: boolean;
  atDepth: number;
}

interface Counters {
  rules: number;
  declarations: number;
  keyframes: number;
  fontFaces: number;
  urls: number;
}

export interface CssResult {
  css: string;
  /** True when some URLs were still pending (first pass of collect-then-apply). */
  pending: boolean;
}

/** Compile a full stylesheet. */
export function compileStylesheet(source: string, env: CssEnv): CssResult {
  return compile(source, env, "stylesheet");
}

/** Compile a list of declarations (an inline `style` attribute or a visual-editor style map). */
export function compileDeclarations(source: string, env: CssEnv): CssResult {
  return compile(source, env, "declarationList");
}

function compile(source: string, env: CssEnv, context: "stylesheet" | "declarationList"): CssResult {
  const d = env.diagnostics;
  if (byteLength(source) > env.limits.maxSourceBytes) {
    d.error(env.source, `CSS is larger than ${Math.round(env.limits.maxSourceBytes / 1024)} KB, so it was not applied.`);
    return { css: "", pending: false };
  }
  let ast: csstree.CssNode;
  try {
    ast = csstree.parse(source, {
      context,
      positions: true,
      parseCustomProperty: true,
      onParseError: (e: any) => d.warn(env.source, `Could not read part of the CSS: ${e.message}`, e.line),
    });
  } catch (e: any) {
    d.error(env.source, `Could not read the CSS: ${e.message}`);
    return { css: "", pending: false };
  }

  const counters: Counters = { rules: 0, declarations: 0, keyframes: 0, fontFaces: 0, urls: 0 };
  const state = { pending: false, aborted: false };
  const ctx: Ctx = { topLevel: true, inKeyframes: false, inFontFace: false, atDepth: 0 };

  const children = (ast as any).children as csstree.List<csstree.CssNode>;
  processList(children, ctx, env, counters, state);
  if (state.aborted) return { css: "", pending: false };

  let out = csstree.generate(ast);
  out = escapeForStyleElement(out);
  if (byteLength(out) > env.limits.maxOutputBytes) {
    d.error(env.source, "Compiled CSS is too large, so it was not applied.");
    return { css: "", pending: false };
  }
  if (!state.pending) verifyOutput(out, env, context);
  return { css: out, pending: state.pending };
}

// ---------------------------------------------------------------------------------------------

function processList(
  list: csstree.List<csstree.CssNode>,
  ctx: Ctx,
  env: CssEnv,
  counters: Counters,
  state: { pending: boolean; aborted: boolean },
): void {
  const d = env.diagnostics;
  // Rules added for the document itself, inserted once the walk is over so they aren't scoped.
  const documentRules: Array<[csstree.ListItem<csstree.CssNode>, csstree.Rule]> = [];
  list.forEach((node, item) => {
    if (state.aborted) return;
    const line = (node as any).loc?.start?.line;
    switch (node.type) {
      case "Rule": {
        if (ctx.inFontFace) {
          list.remove(item);
          return;
        }
        if (++counters.rules > env.limits.maxRules) {
          d.error(env.source, `More than ${env.limits.maxRules} rules; the rest were skipped.`, line);
          list.remove(item);
          return;
        }
        if (!ctx.inKeyframes && !processSelectorList(node, ctx, env, line)) {
          list.remove(item);
          return;
        }
        processList(node.block.children, { ...ctx, topLevel: false }, env, counters, state);
        if (!ctx.inKeyframes) {
          const copy = scrollbarForDocument(node);
          if (copy) documentRules.push([item, copy]);
        }
        return;
      }
      case "Atrule":
        if (!processAtrule(node, ctx, env, counters, state, line)) list.remove(item);
        return;
      case "Declaration": {
        if (++counters.declarations > env.limits.maxDeclarations) {
          d.error(env.source, `More than ${env.limits.maxDeclarations} declarations; the rest were skipped.`, line);
          list.remove(item);
          return;
        }
        const replacement = processDeclaration(node, ctx, env, counters, state, line);
        if (replacement === null) list.remove(item);
        else if (replacement !== node) {
          // Alias expanded into several declarations.
          (replacement as csstree.List<csstree.CssNode>).forEach((n) => list.insert(list.createItem(n), item));
          list.remove(item);
        }
        return;
      }
      case "Raw":
        d.warn(env.source, "Skipped something that isn't valid CSS here (nested rules aren't supported yet).", line);
        list.remove(item);
        return;
      default:
        list.remove(item);
    }
  });
  for (const [item, rule] of documentRules) list.insert(list.createItem(rule), item.next);
}

/**
 * The page's scrollbar belongs to the document, which a profile's CSS never reaches (body, html
 * and :root all mean the profile root). So `scrollbar-width` and `scrollbar-color` set on the
 * profile root alone are copied onto the document's root element too, and nothing else is.
 */
const SCROLLBAR_PROPERTIES = new Set(["scrollbar-width", "scrollbar-color"]);
function scrollbarForDocument(rule: csstree.Rule): csstree.Rule | null {
  if (csstree.generate(rule.prelude) !== `.${ROOT_CLASS}`) return null;
  const decls: csstree.CssNode[] = [];
  rule.block.children.forEach((n) => {
    if (n.type === "Declaration" && SCROLLBAR_PROPERTIES.has(n.property.toLowerCase())) decls.push(csstree.clone(n));
  });
  if (!decls.length) return null;
  const copy = csstree.parse("html{}", { context: "rule" }) as csstree.Rule;
  for (const decl of decls) copy.block.children.appendData(decl);
  return copy;
}

function processAtrule(
  node: csstree.Atrule,
  ctx: Ctx,
  env: CssEnv,
  counters: Counters,
  state: { pending: boolean; aborted: boolean },
  line?: number,
): boolean {
  const d = env.diagnostics;
  const name = csstree.keyword(node.name).basename === "keyframes" ? node.name.toLowerCase() : node.name.toLowerCase();
  if (!ALLOWED_AT_RULES.has(name) || ctx.inKeyframes || ctx.inFontFace) {
    d.warn(env.source, `@${node.name} isn't allowed and was removed.`, line);
    return false;
  }
  if (!node.block) return false;
  if (ctx.atDepth >= env.limits.maxAtRuleDepth) {
    d.warn(env.source, `@${node.name} is nested too deeply and was removed.`, line);
    return false;
  }
  if (node.prelude && containsNode(node.prelude, (n) => n.type === "Url" || n.type === "Raw" && /url\s*\(/i.test((n as any).value))) {
    d.warn(env.source, `@${node.name} condition can't contain url().`, line);
    return false;
  }
  if (GROUPING_AT_RULES.has(name)) {
    processList(node.block.children, { ...ctx, atDepth: ctx.atDepth + 1, topLevel: true }, env, counters, state);
    return true;
  }
  if (name === "keyframes" || name === "-webkit-keyframes") {
    if (++counters.keyframes > env.limits.maxKeyframes) {
      d.warn(env.source, `More than ${env.limits.maxKeyframes} animations; the rest were removed.`, line);
      return false;
    }
    processList(node.block.children, { ...ctx, inKeyframes: true, topLevel: false, atDepth: ctx.atDepth + 1 }, env, counters, state);
    return true;
  }
  if (name === "font-face") {
    if (++counters.fontFaces > env.limits.maxFontFaces) {
      d.warn(env.source, `More than ${env.limits.maxFontFaces} custom fonts; the rest were removed.`, line);
      return false;
    }
    processList(node.block.children, { ...ctx, inFontFace: true, topLevel: false, atDepth: ctx.atDepth + 1 }, env, counters, state);
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------------------------
// Selectors

function processSelectorList(rule: csstree.Rule, ctx: Ctx, env: CssEnv, line?: number): boolean {
  const d = env.diagnostics;
  if (rule.prelude.type !== "SelectorList") {
    d.warn(env.source, "Skipped a rule whose selector couldn't be read.", line);
    return false;
  }
  if (!ctx.topLevel) {
    d.warn(env.source, "Nested rules aren't supported yet; skipped.", line);
    return false;
  }
  const selectors = rule.prelude.children;
  if (selectors.size > env.limits.maxSelectorsPerRule) {
    d.warn(env.source, `A rule has more than ${env.limits.maxSelectorsPerRule} selectors; skipped.`, line);
    return false;
  }
  let ok = true;
  selectors.forEach((sel, item) => {
    if (sel.type !== "Selector") {
      selectors.remove(item);
      return;
    }
    if (!rewriteSelector(sel, env, line)) selectors.remove(item);
  });
  if (selectors.isEmpty) ok = false;
  return ok;
}

function rewriteSelector(sel: csstree.Selector, env: CssEnv, line?: number): boolean {
  const d = env.diagnostics;
  let bad: string | null = null;
  let compounds = 1;

  csstree.walk(sel, {
    enter(node: csstree.CssNode, item: csstree.ListItem<csstree.CssNode>, list: csstree.List<csstree.CssNode>) {
      if (bad) return;
      switch (node.type) {
        case "Combinator":
          compounds++;
          break;
        case "NestingSelector":
          bad = "`&` only works inside nested rules, which aren't supported yet";
          break;
        case "TypeSelector": {
          const n = node.name.toLowerCase();
          if (n.includes("|")) {
            bad = "namespaced selectors aren't allowed";
          } else if (ROOT_ALIASES.has(n)) {
            if (list && item) list.replace(item, list.createItem(cls(ROOT_CLASS)));
          } else if (env.containerTypes.has(n)) {
            if (list && item) list.replace(item, list.createItem(cls(TYPE_CLASS_PREFIX + n)));
          }
          break;
        }
        case "IdSelector": {
          const n = node.name;
          if (!SAFE_ID.test(n)) {
            bad = `#${n} isn't a valid box id (use lowercase letters, numbers and dashes)`;
          } else {
            node.name = ID_PREFIX + n;
          }
          break;
        }
        case "PseudoClassSelector": {
          const n = node.name.toLowerCase();
          if (n === "root" && list && item) list.replace(item, list.createItem(cls(ROOT_CLASS)));
          break;
        }
        case "AttributeSelector": {
          // Selectors can't exfiltrate anything inside the sandbox (no inputs, no network beyond
          // re-hosted media), but keep attribute matching to harmless attributes anyway.
          const attr = node.name.name.toLowerCase();
          if (attr === "value" || attr.startsWith("on")) bad = `[${attr}] selectors aren't allowed`;
          break;
        }
      }
    },
  } as any);

  if (bad) {
    d.warn(env.source, `Skipped selector: ${bad}.`, line);
    return false;
  }
  if (compounds > env.limits.maxCompoundsPerSelector) {
    d.warn(env.source, "Skipped a selector that is too long.", line);
    return false;
  }

  // Scope: unless the first compound already targets the root, prefix `.sc-root `.
  const first = firstCompound(sel);
  const startsAtRoot = first.some((n) => n.type === "ClassSelector" && n.name === ROOT_CLASS);
  if (!startsAtRoot) {
    const children = sel.children;
    children.prepend(children.createItem({ type: "Combinator", name: " " } as csstree.Combinator));
    children.prepend(children.createItem(cls(ROOT_CLASS)));
  }
  return true;
}

function firstCompound(sel: csstree.Selector): csstree.CssNode[] {
  const out: csstree.CssNode[] = [];
  for (const n of sel.children.toArray()) {
    if (n.type === "Combinator") break;
    out.push(n);
  }
  return out;
}

function cls(name: string): csstree.ClassSelector {
  return { type: "ClassSelector", name } as csstree.ClassSelector;
}

// ---------------------------------------------------------------------------------------------
// Declarations

function processDeclaration(
  decl: csstree.Declaration,
  ctx: Ctx,
  env: CssEnv,
  counters: Counters,
  state: { pending: boolean; aborted: boolean },
  line?: number,
  fromAlias = false,
): csstree.Declaration | csstree.List<csstree.CssNode> | null {
  const d = env.diagnostics;
  const prop = decl.property.toLowerCase();
  const isCustom = prop.startsWith("--");

  if (prop.includes("\\")) {
    d.warn(env.source, "Skipped a property name containing escapes.", line);
    return null;
  }

  // Aliases expand into real declarations, which are then checked like any other.
  if (!isCustom && !ctx.inFontFace && !ctx.inKeyframes && !fromAlias && DECLARATION_ALIASES[prop]) {
    const valueText = csstree.generate(decl.value) + (decl.important ? " !important" : "");
    const expanded = DECLARATION_ALIASES[prop](csstree.generate(decl.value));
    if (!expanded) return null;
    const list = csstree.parse(expanded, { context: "declarationList", parseCustomProperty: true }) as csstree.DeclarationList;
    const out = new csstree.List<csstree.CssNode>();
    list.children.forEach((n) => {
      if (n.type !== "Declaration") return;
      if (decl.important) n.important = true;
      const r = processDeclaration(n, ctx, env, counters, state, line, true);
      if (r && !(r instanceof csstree.List)) out.appendData(r);
    });
    void valueText;
    return out;
  }

  if (ctx.inFontFace) {
    if (!FONT_FACE_DESCRIPTORS.has(prop)) {
      d.warn(env.source, `"${decl.property}" isn't allowed inside @font-face.`, line);
      return null;
    }
  } else if (!isCustom) {
    if (DENIED_PROPERTIES.test(prop)) {
      d.warn(env.source, `"${decl.property}" isn't allowed.`, line);
      return null;
    }
    const known = (csstree.lexer as any).getProperty(prop);
    if (!known) {
      d.warn(env.source, `"${decl.property}" isn't a CSS property we recognize, so it was skipped.`, line);
      return null;
    }
  }

  if (decl.value.type === "Raw") {
    d.warn(env.source, `The value of "${decl.property}" couldn't be read, so it was skipped.`, line);
    return null;
  }

  // Walk the value: check functions, collect and rewrite URLs.
  let problem: string | null = null;
  let usesVar = false;
  const kind: AssetKind = ctx.inFontFace && prop === "src" ? "font" : prop === "cursor" ? "cursor" : "image";

  const rewriteUrl = (raw: string, set: (v: string) => void) => {
    const url = raw.trim();
    if (url.startsWith("#")) {
      // Same-document fragment, e.g. an SVG filter reference: no network access.
      if (!/^#[A-Za-z][\w-]*$/.test(url)) problem = "invalid fragment reference";
      return;
    }
    if (++counters.urls > env.limits.maxUrls) {
      problem = `more than ${env.limits.maxUrls} images and fonts`;
      return;
    }
    if (!/^(https?:\/\/|media:)/i.test(url)) {
      problem = `url(${truncate(url)}) isn't an http(s) address`;
      return;
    }
    const resolved = env.asset(url, kind);
    if (resolved === undefined) {
      state.pending = true;
      set(env.mediaOrigin.replace(/\/?$/, "/") + "pending");
    } else if (resolved === null) {
      problem = `url(${truncate(url)}) couldn't be copied to our media server`;
    } else {
      set(resolved);
    }
  };

  csstree.walk(decl.value, {
    enter(node: csstree.CssNode) {
      if (problem) return;
      switch (node.type) {
        case "Raw":
          if (!isCustom || /[\\(]/.test(node.value)) problem = "part of the value couldn't be read";
          break;
        case "Url":
          rewriteUrl(node.value, (v) => (node.value = v));
          break;
        case "Function": {
          const fname = decodeIdent(node.name).toLowerCase();
          if (fname !== node.name.toLowerCase()) {
            problem = "escaped function names aren't allowed";
            break;
          }
          if (DENIED_FUNCTIONS.has(fname)) {
            problem = `${fname}() isn't allowed`;
            break;
          }
          if (fname === "var" || fname === "env") usesVar = true;
          if (fname === "attr" && prop !== "content") {
            problem = "attr() only works in `content`";
            break;
          }
          if (URL_STRING_FUNCTIONS.has(fname)) {
            node.children.forEach((child) => {
              if (child.type === "String") rewriteUrl(child.value, (v) => (child.value = v));
            });
          }
          break;
        }
        case "Identifier":
          if (node.name.includes("\\") && /url|expression/i.test(decodeIdent(node.name))) problem = "escaped identifiers aren't allowed";
          break;
      }
    },
  } as any);

  if (problem) {
    d.warn(env.source, `Skipped "${decl.property}": ${problem}.`, line);
    return null;
  }

  // Validate the value against the CSS grammar when we can (var() makes it unknowable until runtime).
  if (!isCustom && !ctx.inFontFace && !usesVar) {
    const match = csstree.lexer.matchProperty(prop, decl.value) as any;
    if (match.error) {
      d.warn(env.source, `"${csstree.generate(decl.value)}" isn't a valid value for "${decl.property}", so it was skipped.`, line);
      return null;
    }
  }
  return decl;
}

// ---------------------------------------------------------------------------------------------
// Output hardening

/** Make CSS text safe to place inside <style>…</style>: no `<` can appear, so no `</style`. */
export function escapeForStyleElement(css: string): string {
  return css.replace(/</g, "\\3c ");
}

/** Re-parse compiled output; every URL must be internal or a fragment. Fails closed. */
function verifyOutput(css: string, env: CssEnv, context: "stylesheet" | "declarationList"): void {
  const ast = csstree.parse(css, { context, parseCustomProperty: true });
  const origin = env.mediaOrigin.replace(/\/?$/, "/");
  csstree.walk(ast, (node) => {
    if (node.type === "Url" && !node.value.startsWith(origin) && !node.value.startsWith("#")) {
      throw new Error(`SpaceCSS internal check failed: external url survived (${truncate(node.value)})`);
    }
    if (node.type === "Atrule" && !ALLOWED_AT_RULES.has(node.name.toLowerCase())) {
      throw new Error(`SpaceCSS internal check failed: @${node.name} survived`);
    }
  });
  if (/<\/?style/i.test(css)) throw new Error("SpaceCSS internal check failed: style tag in output");
}

function containsNode(root: csstree.CssNode, pred: (n: csstree.CssNode) => boolean): boolean {
  let found = false;
  csstree.walk(root, (n) => {
    if (!found && pred(n)) found = true;
  });
  return found;
}

function decodeIdent(name: string): string {
  try {
    return (csstree as any).ident.decode(name);
  } catch {
    return name;
  }
}

function truncate(s: string, n = 60): string {
  return s.length > n ? s.slice(0, n) + "…" : s;
}
