/** HTML sanitizer for user-written HTML (blurbs, custom boxes). Allowlist-based, via sanitize-html. */
import { byteLength } from "./util.js";
import sanitize from "sanitize-html";
import type { CssEnv } from "./css.js";
import { compileDeclarations, ID_PREFIX } from "./css.js";
import type { LinkVerdict } from "./hooks.js";

export interface HtmlEnv {
  css: CssEnv;
  link: (url: string) => LinkVerdict | undefined;
  /** Wrap an approved outbound link, e.g. for click counting by domain. */
  outbound: (finalUrl: string) => string;
  onPending: () => void;
}

const ALLOWED_TAGS = [
  "a", "abbr", "b", "big", "blockquote", "br", "caption", "center", "code", "dd", "del", "details", "div", "dl", "dt",
  "em", "figcaption", "figure", "font", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img", "ins", "kbd", "li",
  "mark", "marquee", "ol", "p", "pre", "q", "s", "small", "span", "strike", "strong", "sub", "summary", "sup",
  "table", "tbody", "td", "tfoot", "th", "thead", "tr", "tt", "u", "ul",
];

const ALLOWED_ATTRS: Record<string, string[]> = {
  "*": ["class", "id", "style", "title", "lang", "dir", "align"],
  a: ["href", "target", "rel"],
  img: ["src", "alt", "width", "height"],
  font: ["color", "size", "face"],
  marquee: ["direction", "behavior", "scrollamount", "scrolldelay", "loop"],
  table: ["border", "cellpadding", "cellspacing", "width", "bgcolor"],
  td: ["colspan", "rowspan", "valign", "width", "bgcolor"],
  th: ["colspan", "rowspan", "valign", "width", "bgcolor"],
  tr: ["valign", "bgcolor"],
  details: ["open"],
  ol: ["start", "type"],
};

const SAFE_ID = /^[a-z][a-z0-9-]{0,31}$/;
const SAFE_CLASS = /^[A-Za-z_][\w-]{0,40}$/;
const MAX_HTML_BYTES = 64 * 1024;

export function sanitizeUserHtml(html: string, env: HtmlEnv, source: string): string {
  const d = env.css.diagnostics;
  if (byteLength(html) > MAX_HTML_BYTES) {
    d.error(source, "This HTML is larger than 64 KB, so it was not applied.");
    return "";
  }
  // What the allowlist drops, so the editor can say so instead of "nothing removed".
  const removedTags = new Set<string>(), removedAttrs = new Set<string>();
  const out = sanitize(html, {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: ALLOWED_ATTRS,
    allowedSchemes: ["http", "https", "mailto"],
    allowedSchemesByTag: { img: ["https"] },
    allowProtocolRelative: false,
    disallowedTagsMode: "discard",
    parseStyleAttributes: false,
    transformTags: {
      blink: (_t, attribs) => {
        const a = transformAttribs("span", attribs, env, source);
        return { tagName: "span", attribs: { ...a, class: `${a.class ?? ""} sc-blink`.trim() } };
      },
      "*": (tagName, attribs) => {
        const tag = tagName.toLowerCase();
        if (!ALLOWED_TAGS.includes(tag)) removedTags.add(tag.slice(0, 20));
        else {
          const ok = new Set([...ALLOWED_ATTRS["*"], ...(ALLOWED_ATTRS[tag] ?? [])]);
          for (const k of Object.keys(attribs)) if (!ok.has(k.toLowerCase())) removedAttrs.add(k.toLowerCase().slice(0, 20));
        }
        return { tagName, attribs: transformAttribs(tagName, attribs, env, source) };
      },
    },
  });
  const list = (set: Set<string>, what: string) => (set.size ? `${[...set].slice(0, 5).join(", ")}${set.size > 5 ? " and more" : ""} ${what}` : "");
  const parts = [list(removedTags, "elements"), list(removedAttrs, "attributes")].filter(Boolean);
  if (parts.length) d.warn(source, `Some HTML isn't allowed and was removed: ${parts.join("; ")}.`);
  return out;
}

function transformAttribs(tag: string, attribs: Record<string, string>, env: HtmlEnv, source: string): Record<string, string> {
  const d = env.css.diagnostics;
  const out: Record<string, string> = {};
  let blocked = false;
  for (const [k, v] of Object.entries(attribs)) {
    const key = k.toLowerCase();
    if (key === "id") {
      if (SAFE_ID.test(v)) out.id = ID_PREFIX + v;
      continue;
    }
    if (key === "class") {
      // `sc-` classes belong to the platform; users can't fake platform UI. `sc-blink` is the one
      // exception: it is what <blink> turns into, and it only makes text blink.
      const classes = v.split(/\s+/).filter((c) => SAFE_CLASS.test(c) && (!c.startsWith("sc-") || c === "sc-blink"));
      if (classes.length) out.class = classes.join(" ");
      continue;
    }
    if (key === "style") {
      if (/[{}]/.test(v)) continue;
      const r = compileDeclarations(v, { ...env.css, source: `${source} (inline style)` });
      if (r.pending) env.onPending();
      if (r.css) out.style = r.css;
      continue;
    }
    if (tag === "img" && key === "src") {
      const url = v.trim();
      if (!/^(https?:\/\/|media:)/i.test(url)) continue;
      const res = env.css.asset(url, "image");
      if (res === undefined) {
        env.onPending();
        out.src = env.css.mediaOrigin.replace(/\/?$/, "/") + "pending";
      } else if (res === null) {
        d.warn(source, `An image (${url.slice(0, 60)}) couldn't be copied to our media server and was removed.`);
      } else out.src = res;
      continue;
    }
    if (tag === "a" && key === "href") {
      const url = v.trim();
      if (/^mailto:/i.test(url)) {
        out.href = url;
        continue;
      }
      if (!/^https?:\/\//i.test(url)) continue;
      const verdict = env.link(url);
      if (verdict === undefined) {
        env.onPending();
        out.href = "#";
      } else if (!verdict.ok) {
        d.warn(source, `A link was removed: ${verdict.reason}.`);
        out.title = `Link removed: ${verdict.reason}`;
        blocked = true;
      } else {
        out.href = env.outbound(verdict.finalUrl);
        out.target = "_blank";
        out.rel = "nofollow noopener noreferrer ugc";
      }
      continue;
    }
    if (tag === "a" && (key === "target" || key === "rel")) continue;
    if (key === "bgcolor" || key === "color") {
      if (/^(#[0-9a-f]{3,8}|[a-z]{3,20})$/i.test(v.trim())) out[key] = v.trim();
      continue;
    }
    if (key === "face") {
      if (/^[\w ,'-]{1,80}$/.test(v)) out.face = v;
      continue;
    }
    out[key] = v;
  }
  if (blocked) out.class = `${out.class ?? ""} sc-blocked-link`.trim();
  return out;
}
