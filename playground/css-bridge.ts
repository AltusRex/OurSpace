/** Source-preserving bridge between the inspector and hand-authored CSS. The compiler remains authoritative. */
import * as css from "css-tree";
import type { ContainerInstance, Layout, StyleMap } from "../src/model.js";
import { eachBox, findBox } from "./store.js";

export const VISUAL_PROPERTIES = ["background", "background-color", "background-image", "background-repeat", "background-size", "color", "border", "border-color", "border-width", "border-style", "border-radius", "opacity", "font", "font-family", "font-size", "font-weight", "font-style", "text-align", "text-decoration", "line-height", "letter-spacing", "padding", "padding-top", "padding-right", "padding-bottom", "padding-left", "margin", "margin-top", "margin-right", "margin-bottom", "margin-left", "box-shadow", "text-shadow", "filter"] as const;
export type VisualProperty = typeof VISUAL_PROPERTIES[number];
export type VisualTarget = { box: string } | { page: true };
const ROOTS = new Set(["body", "html", "profile"]);
const SAFE_ID = /^[a-z][a-z0-9-]{0,31}$/;
const THEME_PROPERTY = /^--[a-z][a-z0-9-]{0,31}$/;
const SOURCE_LIMIT = 128 * 1024;

/** css-tree recovers incomplete CSS — that is useful for preview, but unsafe for source splicing. */
function balanced(source: string): boolean {
  const t = css.tokenTypes, stack: number[] = [];
  let ok = true;
  css.tokenize(source, (kind, start, end) => {
    if (kind === t.LeftCurlyBracket) stack.push(t.RightCurlyBracket);
    else if (kind === t.LeftSquareBracket) stack.push(t.RightSquareBracket);
    else if (kind === t.LeftParenthesis || kind === t.Function) stack.push(t.RightParenthesis);
    else if (kind === t.RightCurlyBracket || kind === t.RightSquareBracket || kind === t.RightParenthesis) { if (stack.pop() !== kind) ok = false; }
    else if (kind === t.BadString || kind === t.BadUrl || (kind === t.Comment && !source.slice(start, end).endsWith("*/")) || (kind === t.Url && !source.slice(start, end).endsWith(")"))) ok = false;
    else if (kind === t.String && (end < start + 2 || source[end - 1] !== source[start])) ok = false;
  });
  return ok && stack.length === 0;
}

interface Match { declaration: css.Declaration; rule: css.Rule }
interface Index { rules: css.Rule[]; declarations: Map<string, Match[]>; complex: boolean }
function directTarget(rule: css.Rule, target: VisualTarget): boolean {
  if (rule.prelude.type !== "SelectorList" || rule.prelude.children.size !== 1) return false;
  const selector = rule.prelude.children.first;
  if (!selector || selector.type !== "Selector" || selector.children.size !== 1) return false;
  const node = selector.children.first;
  return !!node && ("box" in target ? node.type === "IdSelector" && node.name === target.box : node.type === "TypeSelector" && ROOTS.has(node.name.toLowerCase()));
}
function indexSource(source: string, target: VisualTarget): Index | null {
  if (new TextEncoder().encode(source).length > SOURCE_LIMIT || ("box" in target && !SAFE_ID.test(target.box))) return null;
  try {
    if (!balanced(source)) return null;
    let ok = true;
    const ast = css.parse(source, { positions: true, parseCustomProperty: true, onParseError: () => { ok = false; } });
    if (!ok || ast.type !== "StyleSheet") return null;
    css.walk(ast, n => { if (n.type === "Raw") ok = false; });
    if (!ok) return null;
    const rules: css.Rule[] = [], declarations = new Map<string, Match[]>();
    let complex = false;
    ast.children.forEach(node => {
      if (node.type !== "Rule" || !directTarget(node, target)) { if (node.type === "Rule" || node.type === "Atrule") complex = true; return; }
      if (!node.block.loc || source[node.block.loc.end.offset - 1] !== "}") { ok = false; return; }
      rules.push(node);
      node.block.children.forEach(d => {
        if (d.type !== "Declaration" || !d.loc || !d.value.loc) { ok = false; return; }
        const key = d.property.startsWith("--") ? d.property : d.property.toLowerCase();
        const list = declarations.get(key) ?? [];
        list.push({ declaration: d, rule: node }); declarations.set(key, list);
      });
    });
    return ok ? { rules, declarations, complex } : null;
  } catch { return null; }
}
function winner(matches: Match[]): Match | undefined {
  return [...matches].reverse().find(m => m.declaration.important === true) ?? matches.at(-1);
}
export function readVisualCss(layout: Layout, target: VisualTarget): { values: StyleMap; direct: Set<string>; editable: boolean; complex: boolean } {
  const fallback = "box" in target ? findBox(layout.containers, target.box)?.box.style ?? {} : Object.fromEntries(Object.entries(layout.theme ?? {}).map(([k, v]) => [`--${k}`, v]));
  const values = { ...fallback }, direct = new Set<string>();
  const index = indexSource(layout.css ?? "", target);
  if (index) for (const [property, matches] of index.declarations) {
    const d = winner(matches)!.declaration;
    values[property] = css.generate(d.value).trim(); direct.add(property);
  }
  return { values, direct, editable: index !== null, complex: index?.complex ?? false };
}

/** A single declaration only. Accept familiar CSS values, never allow insertion of another rule. */
function validValue(property: string, value: string): boolean {
  if (!value.trim() || value.length > 2048 || !balanced(value)) return false;
  try {
    let ok = true;
    const ast = css.parse(`${property}:${value}`, { context: "declarationList", parseCustomProperty: true, onParseError: () => { ok = false; } });
    if (!ok || ast.type !== "DeclarationList" || ast.children.size !== 1) return false;
    const d = ast.children.first;
    if (!d || d.type !== "Declaration" || d.property !== property || d.important || d.value.type !== "Value" || d.value.children.size === 0) return false;
    css.walk(d, n => { if (n.type === "Raw") ok = false; });
    return ok;
  } catch { return false; }
}

/** Modify the chosen declaration in-place; preserve every other byte of authored CSS. */
export function updateVisualCss(layout: Layout, target: VisualTarget, property: string, value: string | null): boolean {
  const box = "box" in target ? findBox(layout.containers, target.box)?.box : undefined;
  if ("box" in target ? !box || !VISUAL_PROPERTIES.includes(property as VisualProperty) : !THEME_PROPERTY.test(property)) return false;
  const source = layout.css ?? "", index = indexSource(source, target);
  if (!index || (value !== null && !validValue(property, value))) return false;
  const matches = index.declarations.get(property) ?? [];
  let result = source;
  if (value === null) {
    // Reset all declarations for this property on direct rules, not complex/shared selectors.
    for (const m of [...matches].reverse()) {
      const { start, end } = m.declaration.loc!;
      result = result.slice(0, start.offset) + result.slice(end.offset + (result[end.offset] === ";" ? 1 : 0));
    }
  } else if (matches.length) {
    const d = winner(matches)!.declaration, { start, end } = d.loc!;
    result = source.slice(0, start.offset) + `${property}: ${value.trim()}${d.important ? " !important" : ""}` + source.slice(end.offset);
  } else if (index.rules.length) {
    const rule = index.rules.at(-1)!, at = rule.block.loc!.end.offset - 1;
    const before = source.slice(0, at), tail = before.trimEnd();
    result = `${before}${tail.endsWith("{") || tail.endsWith(";") ? "" : ";"}\n  ${property}: ${value.trim()};\n${source.slice(at)}`;
  } else {
    const selector = "box" in target ? `#${target.box}` : "profile";
    result = `${source}${source && !source.endsWith("\n") ? "\n" : ""}${selector} {\n  ${property}: ${value.trim()};\n}\n`;
  }
  if (!indexSource(result, target)) return false;
  layout.css = result;
  // A touched legacy property is migrated out of the old map, so deleting source later does not resurrect it.
  if (box?.style) { delete box.style[property]; if (!Object.keys(box.style).length) delete box.style; }
  else if (!("box" in target) && layout.theme) delete layout.theme[property.slice(2)];
  return true;
}

/** Rename only exact standalone selectors; advanced source remains untouched. */
export function renameDirectCss(source: string, from: string, to: string): string | null {
  if (!SAFE_ID.test(to)) return null;
  const index = indexSource(source, { box: from }); if (!index) return null;
  let result = source;
  for (const rule of [...index.rules].reverse()) {
    const { start, end } = rule.prelude.loc!;
    result = result.slice(0, start.offset) + `#${to}` + result.slice(end.offset);
  }
  return result;
}

/** Duplicate exact rules along with their box; never copy a shared selector or conditional rule. */
export function duplicateDirectCss(source: string, renames: Map<string, string>): string | null {
  const copies: string[] = [];
  for (const [from, to] of renames) {
    if (!SAFE_ID.test(to)) return null;
    const index = indexSource(source, { box: from }); if (!index) return null;
    for (const rule of index.rules) copies.push(`#${to}${source.slice(rule.prelude.loc!.end.offset, rule.loc!.end.offset)}`);
  }
  const result = copies.length ? `${source}${source && !source.endsWith("\n") ? "\n" : ""}${copies.join("\n")}\n` : source;
  return new TextEncoder().encode(result).length <= SOURCE_LIMIT ? result : null;
}

/** My boxes stores portable container data; snapshot supported direct CSS into legacy style maps. */
export function snapshotBoxStyles(layout: Layout, box: ContainerInstance): ContainerInstance | null {
  const copy = structuredClone(box);
  let ok = true;
  eachBox([copy], b => {
    const index = indexSource(layout.css ?? "", { box: b.id }); if (!index) { ok = false; return; }
    const matches = VISUAL_PROPERTIES.map(prop => ({ prop, match: winner(index.declarations.get(prop) ?? []) })).filter(x => x.match !== undefined).sort((a,b) => a.match!.declaration.loc!.start.offset - b.match!.declaration.loc!.start.offset);
    for (const { prop, match } of matches) {
      if (!match) continue;
      const value = css.generate(match.declaration.value).trim();
      if (value) { b.style ??= {}; delete b.style[prop]; b.style[prop] = value + (match.declaration.important ? " !important" : ""); }
    }
  });
  return ok ? copy : null;
}

/** Exact top-level direct-rule range; navigation never rewrites authored CSS. */
export function directCssRange(source: string, target: VisualTarget): { start: number; end: number } | null {
  const rule = indexSource(source, target)?.rules.at(-1);
  return rule?.loc ? { start: rule.loc.start.offset, end: rule.loc.end.offset } : null;
}
