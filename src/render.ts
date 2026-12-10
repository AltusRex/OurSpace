/**
 * Per-view rendering. Cheap and synchronous: everything risky already happened in compileLayout.
 *
 * The output is a full HTML document meant to be served from a SEPARATE user-content origin
 * (e.g. https://u.ourspace.example/<user>) and framed by the main site with:
 *
 *   <iframe src="https://u.ourspace.example/<user>"
 *           sandbox="allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation"
 *           referrerpolicy="no-referrer"></iframe>
 *
 * No `allow-scripts`, no `allow-same-origin`: the profile can't run code or read cookies even
 * if every other layer failed. The platform bar (nav, report, block, mute) lives OUTSIDE the
 * iframe, so no layout can cover or fake it. Serve the document with `profileHeaders()` too.
 */
import type { CompiledContainer, CompiledProfile } from "./compile.js";
import { containerType, EXTRA_HTML_KEY, esc } from "./containers.js";
import { ID_PREFIX, ROOT_CLASS, TYPE_CLASS_PREFIX } from "./css.js";
import type { ProfileData, Viewer } from "./model.js";
import type { ScriptLimits } from "./script/limits.js";
import { EFFECTS_CSS, weatherHtml } from "./effects.js";
import { parseSpaceTags } from "./script/spaces.js";

export interface RenderOptions {
  mediaOrigin: string;
  viewer?: Viewer;
  /**
   * Run the profile's Lua script, if it has one: the exact URL of the script runtime and the
   * limits to run it under. Leave out to render the profile without its script.
   */
  script?: ScriptRender | null;
}

export interface ScriptRender {
  runtimeUrl: string;
  limits: ScriptLimits;
}

/** Whether the profile has any script: the profile script or one on a box. */
export const hasScripts = (profile: Pick<CompiledProfile, "script" | "boxScripts">): boolean => !!profile.script || !!profile.boxScripts?.length;

/** The runtime URL when this profile's scripts will run, else null. */
const scriptRuntime = (profile: Pick<CompiledProfile, "script" | "boxScripts">, script?: ScriptRender | null): string | null =>
  hasScripts(profile) && script ? script.runtimeUrl : null;

export function contentSecurityPolicy(profile: CompiledProfile, mediaOrigin: string, script?: ScriptRender | null): string {
  const media = new URL(mediaOrigin).origin;
  const frames = profile.frameOrigins.length ? profile.frameOrigins.join(" ") : "'none'";
  const runtime = scriptRuntime(profile, script);
  return [
    "default-src 'none'",
    `img-src ${media}`,
    `media-src ${media}`,
    `font-src ${media}`,
    "style-src 'unsafe-inline'",
    `frame-src ${frames}`,
    // A scripted profile loads exactly one file, the runtime, which starts the script in a
    // worker made from a blob. Neither can fetch anything: connect-src stays 'none'.
    runtime ? `script-src ${runtime.split("?")[0]}` : "script-src 'none'",
    ...(runtime ? ["worker-src blob:"] : []),
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
}

const BASE_SANDBOX = "allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation";

/**
 * Sandbox flags for the profile frame (both the main site's iframe attribute and the CSP header).
 *
 * A nested frame can never get more sandbox permissions than its parent. Third-party players
 * (YouTube, Spotify, ...) need scripts and their own origin inside their frame, so a profile
 * that contains an embed must allow them on the profile frame too, or the players stay blank.
 * The profile document itself still can't run a single script: its CSP is `script-src 'none'`
 * whatever the sandbox says, it lives on the cookieless user-content origin, and all of its
 * HTML went through the sanitizer. Profiles without embeds keep the full script-free sandbox.
 */
export function profileSandbox(profile: Pick<CompiledProfile, "frameOrigins">, scripted = false): string {
  if (profile.frameOrigins.length) return `${BASE_SANDBOX} allow-scripts allow-same-origin allow-presentation`;
  // A script alone gets scripts but keeps the opaque origin: no storage, no same-origin anything.
  return scripted ? `${BASE_SANDBOX} allow-scripts` : BASE_SANDBOX;
}

/** HTTP headers for the user-content origin. `frame-ancestors` and `sandbox` only work as headers. */
export function profileHeaders(profile: CompiledProfile, mediaOrigin: string, mainSiteOrigin: string, script?: ScriptRender | null): Record<string, string> {
  const scripted = scriptRuntime(profile, script) !== null;
  return {
    "Content-Security-Policy": `${contentSecurityPolicy(profile, mediaOrigin, script)}; frame-ancestors ${mainSiteOrigin}; sandbox ${profileSandbox(profile, scripted)}`,
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-site",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "Cache-Control": "private, max-age=60",
  };
}

/** A shared space as the profile's scripts get it: no links, and no names except a board's. */
function spaceForScript(b: NonNullable<ProfileData["spaceBoards"]>[number]) {
  const data =
    b.kind === "store"
      ? { kind: "store", entries: (b.entries ?? []).map((e) => ({ key: e.key, value: e.value })) }
      : b.kind === "counter"
        ? { kind: "counter", value: b.value ?? 0 }
        : { kind: "board", top: b.scores.map((r) => ({ name: r.name, score: r.score })) };
  return { names: b.names, data };
}

export function renderProfileDocument(profile: CompiledProfile, data: ProfileData, opts: RenderOptions): string {
  const viewer = opts.viewer ?? {};
  const body = renderBody(profile, data, viewer);
  const runtime = scriptRuntime(profile, opts.script);
  // Scripts travel as escaped data attributes: the runtime reads them as text.
  const script = runtime
    ? `\n<div id="sc-script" hidden data-src="${esc(profile.script ?? "")}" data-interactable="${profile.interactable ? "1" : "0"}" data-boxes="${esc(
        JSON.stringify(profile.boxScripts ?? []),
      )}" data-limits="${esc(
        JSON.stringify(opts.script!.limits),
      )}" data-boards="${esc(JSON.stringify((data.spaceBoards ?? []).map(spaceForScript)))}"></div>\n<script src="${esc(runtime)}" defer></script>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${esc(contentSecurityPolicy(profile, opts.mediaOrigin, opts.script))}">
<meta name="referrer" content="no-referrer">
<title>${esc(data.user.name)}</title>
<style>${BASE_CSS}</style>
<style>${profile.css}</style>${viewer.straightenBoxes ? `\n<style>.sc-root .sc-box{rotate:none!important}</style>` : ""}${stealBaseOf(viewer) && viewer.stealIds?.length ? `\n<style>${STEAL_CSS}</style>` : ""}
</head>
<body>
${body}${profile.effects ? weatherHtml(profile.effects) : ""}${script}
</body>
</html>`;
}

/** Where a "Steal this!" link may point: an http(s) address ending in a slash, with nothing to escape. */
const STEAL_BASE = /^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?\/u\/[a-z0-9_]{3,20}\/steal\/$/;

const stealBaseOf = (viewer: Viewer): string | null => (typeof viewer.stealBase === "string" && STEAL_BASE.test(viewer.stealBase) ? viewer.stealBase : null);

/** The "Steal this!" button styles: only in pages that show the buttons, after the owner's CSS. */
export const STEAL_CSS = `.sc-root .sc-box>.sc-steal{position:absolute;top:0;right:0;z-index:50;display:block;box-sizing:border-box;margin:0!important;padding:1px 7px!important;border:1px solid rgba(255,255,255,.28)!important;border-top:0!important;border-right:0!important;border-radius:0 0 0 8px!important;background:rgba(18,18,24,.62)!important;color:#fff!important;font-family:Verdana,Arial,sans-serif!important;font-size:10px!important;font-weight:700!important;font-style:normal!important;line-height:15px!important;letter-spacing:0!important;text-align:left!important;text-decoration:none!important;text-transform:none!important;text-shadow:none!important;white-space:nowrap!important;opacity:.45;transition:opacity .12s ease,background-color .12s ease;box-shadow:none!important;rotate:none!important;scale:none!important;zoom:1!important;transform:none!important;width:auto!important;height:auto!important;min-width:0!important;min-height:0!important;max-width:none!important;max-height:none!important;overflow:visible!important;pointer-events:auto!important}
.sc-root .sc-box>.sc-steal.join{background:rgba(6,84,36,.72)!important}
.sc-root .sc-box:hover>.sc-steal,.sc-root .sc-box:focus-within>.sc-steal{opacity:.95}
.sc-root .sc-box>.sc-steal:hover,.sc-root .sc-box>.sc-steal:focus-visible{opacity:1;background:rgba(18,18,24,.92)!important}
.sc-root .sc-box>.sc-steal:focus-visible{outline:2px solid #fff;outline-offset:-2px}
.sc-classic .sc-box:has(>.sc-steal),.sc-grid>.sc-box:has(>.sc-steal){position:relative}
.sc-free>.sc-box:has(>.sc-steal){container-type:inline-size}
@container (max-width:119px){.sc-root .sc-box>.sc-steal{display:none!important}}
@media (max-width:640px){.sc-free>.sc-box:has(>.sc-steal){position:relative!important}}
@media (hover:none){.sc-root .sc-box>.sc-steal{opacity:.8}}`;

export function renderBody(profile: CompiledProfile, data: ProfileData, viewer: Viewer): string {
  // "Steal this!" links on top-level boxes, for visitors. Boxes whose scripts host a shared space
  // say "Join this!" instead. The link only opens the main site's confirm page.
  const stealBase = stealBaseOf(viewer);
  const hostIds = new Set((profile.boxScripts ?? []).filter((s) => parseSpaceTags(s.script).hosts.length > 0).map((s) => s.box));
  const hosts = (c: CompiledContainer): boolean => hostIds.has(c.id) || c.children.some(hosts);
  const stealLink = (c: CompiledContainer): string => {
    if (!stealBase || c.noSteal || !viewer.stealIds?.includes(c.id)) return "";
    const join = hosts(c);
    const label = join ? "Join this!" : "Steal this!";
    const what = c.title ? `${label} Copy “${c.title.replace(/\{name\}/g, data.user.name).slice(0, 60)}” to your editor` : `${label} Copy this box to your editor`;
    return `<a class="sc-steal${join ? " join" : ""}" href="${esc(stealBase + c.id)}" target="_top" title="${esc(what)}">${label}</a>`;
  };
  const top = (c: CompiledContainer): string => box(c, true);
  const box = (c: CompiledContainer, topLevel = false): string => {
    const type = containerType(c.type);
    if (!type) return "";
    const children = c.children.map((ch) => box(ch)).join("");
    const inner = type.render(c.props as Record<string, any>, { data, viewer, children });
    const extra = type.props.some(spec => spec.key === EXTRA_HTML_KEY && spec.kind === "html") && typeof c.props[EXTRA_HTML_KEY] === "string" && c.props[EXTRA_HTML_KEY] ? `<div class="sc-extra-html extra-html">${c.props[EXTRA_HTML_KEY]}</div>` : "";
    const title = c.title ? c.title.replace(/\{name\}/g, data.user.name) : "";
    return `<section class="sc-box box ${TYPE_CLASS_PREFIX}${c.type}" id="${ID_PREFIX}${c.id}" data-type="${c.type}">${
      title ? `<h2 class="title">${esc(title)}</h2>` : ""
    }<div class="content">${inner}${extra}</div>${topLevel ? stealLink(c) : ""}</section>`;
  };

  if (profile.canvas.mode === "free") {
    return `<div class="${ROOT_CLASS} profile mode-free"><main class="sc-layout sc-free" style="--sc-width:${profile.canvas.width}px;--sc-height:${profile.canvas.height}px">${profile.containers
      .map(top)
      .join("")}</main></div>`;
  }
  if (profile.canvas.mode === "grid") {
    return `<div class="${ROOT_CLASS} profile mode-grid"><main class="sc-layout sc-grid" style="--sc-cols:${profile.canvas.columns};--sc-row:${profile.canvas.rowHeight}px;--sc-width:${profile.canvas.width}px">${profile.containers
      .map(top)
      .join("")}</main></div>`;
  }
  const { split, fullWidth, width } = profile.canvas;
  // The column split only shows up in the page when it differs from the default 2:3.
  const splitVars = split !== 40 ? `;--sc-left:${split}fr;--sc-right:${100 - split}fr` : "";
  const columnOf = (c: CompiledContainer) => c.column ?? "left";
  const col = (list: CompiledContainer[], name: "left" | "right" | "full") =>
    list
      .filter((c) => columnOf(c) === name)
      .map(top)
      .join("");
  if (fullWidth === "anywhere") {
    // Page order: each run of full-width boxes is a strip, each run of column boxes a section.
    const parts: string[] = [];
    let run: CompiledContainer[] = [];
    let runFull = false;
    const flush = () => {
      if (!run.length) return;
      parts.push(
        runFull
          ? `<div class="sc-full">${run.map(top).join("")}</div>`
          : `<div class="sc-cols"><div class="column left">${col(run, "left")}</div><div class="column right">${col(run, "right")}</div></div>`,
      );
      run = [];
    };
    for (const c of profile.containers) {
      const full = columnOf(c) === "full";
      if (run.length && full !== runFull) flush();
      runFull = full;
      run.push(c);
    }
    flush();
    return `<div class="${ROOT_CLASS} profile mode-classic"><main class="sc-layout sc-classic sc-sections" style="--sc-width:${width}px${splitVars}">${parts.join("")}</main></div>`;
  }
  const all = profile.containers;
  return `<div class="${ROOT_CLASS} profile mode-classic"><main class="sc-layout sc-classic" style="--sc-width:${width}px${splitVars}"><div class="sc-full">${col(
    all,
    "full",
  )}</div><div class="column left">${col(all, "left")}</div><div class="column right">${col(all, "right")}</div></main></div>`;
}

/** Platform default look, driven by theme tokens. Users override any of it.
 * `.sc-root` clips what spills past its bottom (an empty group's hidden children, say), so the
 * page never ends in a band of plain page colour below the profile's own background. */
export const BASE_CSS = `
*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;padding:0}
body{background:var(--page-bg,#e5e5e5)}
.sc-root{--bg:#e5e5e5;--text:#000;--link:#039;--accent:#f60;--box-bg:#fff;--box-border:#6699cc;--title-bg:#6699cc;--title-text:#fff;--label-bg:#b1d0f0;--font:Verdana,Arial,sans-serif;
  min-height:100vh;background:var(--bg);color:var(--text);font:12px/1.4 var(--font);padding:12px;overflow-y:clip}
.sc-root a{color:var(--link)}
.sc-layout{max-width:var(--sc-width);margin:0 auto}
.sc-classic{display:grid;grid-template-columns:minmax(0,var(--sc-left,2fr)) minmax(0,var(--sc-right,3fr));grid-template-areas:"full full" "left right";gap:12px}
.sc-classic.sc-sections{display:flex;flex-direction:column}
.sc-cols{display:grid;grid-template-columns:minmax(0,var(--sc-left,2fr)) minmax(0,var(--sc-right,3fr));gap:12px}
.sc-sections>.sc-full,.sc-cols>.column.left,.sc-cols>.column.right{grid-area:auto}
.sc-full{grid-area:full;display:flex;flex-direction:column;gap:12px}
.sc-full:empty{display:none}
.column.left{grid-area:left;display:flex;flex-direction:column;gap:12px}
.column.right{grid-area:right;display:flex;flex-direction:column;gap:12px}
.sc-grid{display:grid;grid-template-columns:repeat(var(--sc-cols),minmax(0,1fr));grid-auto-rows:minmax(var(--sc-row),auto);gap:8px}
.sc-free{position:relative;width:var(--sc-width);max-width:none;height:var(--sc-height)}
.mode-free{overflow-x:auto}
.sc-free>.box{position:absolute;display:flex;flex-direction:column}
.sc-free>.box>.content{flex:1;min-height:0;overflow:auto}
.box{background:var(--box-bg);border:1px solid var(--box-border);overflow:hidden;min-width:0}
.box>.title{margin:0;padding:3px 6px;background:var(--title-bg);color:var(--title-text);font-size:12px;font-weight:bold}
.box>.content{padding:6px}
.box .subtitle{color:var(--accent);font-size:12px;margin:6px 0 2px}
.box img{max-width:100%;height:auto}
.sc-t-header>.content{display:flex;gap:10px;align-items:flex-start}
.sc-t-header>.content:has(>.sc-extra-html){flex-wrap:wrap}.sc-extra-html{flex-basis:100%;min-width:0;overflow-wrap:anywhere}
.sc-t-header .profile-pic img{width:150px;border:1px solid var(--box-border)}
.sc-t-header .name{margin:0;font-size:20px}
.sc-t-header .online{color:#090;font-weight:bold}
.interests-table,.comments-table{width:100%;border-collapse:separate;border-spacing:2px}
.interests-table .label{background:var(--label-bg);color:var(--link);font-weight:bold;width:30%;vertical-align:top;padding:4px}
.interests-table td{padding:4px;vertical-align:top}
.friends-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;text-align:center}
.friend{display:flex;flex-direction:column;align-items:center;text-decoration:none}
.friend img{width:90px;height:90px;object-fit:cover}
.comment-author{width:110px;background:var(--label-bg);text-align:center;vertical-align:top;padding:4px}
.comment-author img{width:90px}
.comment-body{vertical-align:top;padding:4px}
.comment-date{margin:0 0 4px;font-weight:bold}
.actions{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:1fr 1fr;gap:4px}
.sc-t-music-player audio{width:100%}
.embed-gate summary{cursor:pointer;font-weight:bold;padding:6px;background:var(--label-bg)}
.embed-frame{width:100%;border:0;display:block;margin-top:6px}
.high-scores{margin:0;padding-left:28px}
.high-scores li{padding:2px 0}
.blog-list{margin:0;padding-left:18px}
.blog-list li{padding:2px 0}
.blog-list .date,.blog-list .mood{font-size:.85em;opacity:.75}
.high-scores .score{float:right;font-weight:bold;color:var(--accent)}
.sc-blocked-link{text-decoration:line-through;opacity:.7}
.empty{opacity:.6;font-style:italic}
@keyframes sc-blink{50%{visibility:hidden}}
.sc-blink{animation:sc-blink 1s step-end infinite}
${EFFECTS_CSS.trim()}
@media (max-width:640px){.sc-classic{grid-template-columns:1fr;grid-template-areas:"full" "left" "right"}.sc-cols{grid-template-columns:1fr}.sc-grid{grid-template-columns:1fr;grid-auto-rows:auto}.sc-grid>.box{grid-column:auto!important;grid-row:auto!important}.sc-free{width:auto;height:auto!important;display:flex;flex-direction:column;gap:12px}.sc-free>.box{position:static!important;width:auto!important;height:auto!important;transform:none!important}.sc-root .sc-box{rotate:none!important}.friends-grid{grid-template-columns:repeat(2,1fr)}}
@media (prefers-reduced-motion:reduce){.sc-root *{animation-duration:0s!important;animation-iteration-count:1!important}}
`.trim();
