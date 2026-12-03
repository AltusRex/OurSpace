import { compileLayout } from "../src/compile.js";
import { renderProfileDocument } from "../src/render.js";
import type { Hooks } from "../src/hooks.js";
import type { Layout, ProfileData } from "../src/model.js";
import { PRESETS } from "./presets.js";
import { FRIEND_NAMES, UPLOADS, friendPics, me, placeholder } from "./samples.js";

const MEDIA = "https://media.ourspace.example";

// Store and donation destinations the anti-hustle rules block (the real list is admin-editable).
const BLOCKED = /(^|\.)(cash\.app|venmo\.com|paypal\.me|paypal\.com|patreon\.com|ko-fi\.com|buymeacoffee\.com|onlyfans\.com|etsy\.com|gumroad\.com|shopify\.com|myshopify\.com|redbubble\.com|teespring\.com|amazon\.[a-z.]+)$/i;
// The real checker follows redirects on the server. The playground fakes one shortener.
const SHORTENED: Record<string, string> = { "bit.ly/stickershop": "https://www.etsy.com/shop/xXEmoKidXx" };

const hooks: Hooks = {
  async rehostAsset(url, kind) {
    if (url.startsWith("media:") && !(url in UPLOADS)) return null;
    return `${MEDIA}/${kind}/${encodeURIComponent(url)}`;
  },
  async checkLink(url) {
    const u = new URL(url);
    const final = SHORTENED[u.host + u.pathname] ?? url;
    const host = new URL(final).hostname;
    if (BLOCKED.test(host)) return { ok: false, reason: `goes to ${host}, a store or donation page${final !== url ? " (after following the short link)" : ""}` };
    if (/[?&](tag|ref|aff|affiliate)=/i.test(final)) return { ok: false, reason: "affiliate link" };
    return { ok: true, finalUrl: final };
  },
};

const data: ProfileData = {
  user: { name: "xXEmoKidXx", picture: `${MEDIA}/image/${encodeURIComponent("media:me")}`, headline: "rawr means i love you in dinosaur", mood: "creative", status: "is listening to Helena for the 40th time", online: true },
  friends: FRIEND_NAMES.map((name, i) => ({ name, url: `#u${i}`, picture: `${MEDIA}/pfp/${i}` })),
  comments: [
    { author: "Tom", authorUrl: "#tom", picture: `${MEDIA}/pfp/0`, date: "Dec 3, 2026 7:12 PM", text: "Thanks for the add!" },
    { author: "~*Jess*~", authorUrl: "#jess", picture: `${MEDIA}/pfp/2`, date: "Dec 2, 2026 11:48 PM", text: "omg ur layout is soooo cute!! did u make it?? pc4pc <3" },
    { author: "drummer_dan", authorUrl: "#dan", picture: `${MEDIA}/pfp/6`, date: "Dec 1, 2026 4:03 PM", text: "show friday?? bring the sharpies" },
    { author: "LuLu", authorUrl: "#lulu", picture: `${MEDIA}/pfp/9`, date: "Nov 29, 2026 9:30 AM", text: "u r in my top 8 forever" },
  ],
  actions: [
    { label: "Add to Friends", url: "#add" },
    { label: "Send Message", url: "#msg" },
    { label: "Add to Favorites", url: "#fav" },
    { label: "Block User", url: "#block" },
  ],
};

/** Display-only: swap internal media URLs for the playground's stand-in pictures. */
function forPreview(doc: string): string {
  const safe = (s: string) => s.replace(/'/g, "%27").replace(/\(/g, "%28").replace(/\)/g, "%29");
  doc = doc.replace(/<meta http-equiv="Content-Security-Policy" content="[^"]*">/, `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'; frame-src https://www.youtube-nocookie.com">`);
  return doc.replace(/https:\/\/media\.ourspace\.example\/([a-z]+)\/([^"')\s]+)/g, (_m, kind: string, rest: string) => {
    if (kind === "pfp") return safe(friendPics[Number(rest)] ?? me);
    const original = decodeURIComponent(rest);
    if (UPLOADS[original]) return safe(UPLOADS[original]);
    if (kind === "audio") return "";
    let host = "uploaded";
    try { host = new URL(original).hostname; } catch {}
    return safe(placeholder(`copied from ${host}`));
  });
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const cssBox = $<HTMLTextAreaElement>("css");
const boxesBox = $<HTMLTextAreaElement>("boxes");
const preview = $<HTMLIFrameElement>("preview");
const msgList = $<HTMLOListElement>("messages");
const msgCount = $<HTMLSpanElement>("msg-count");
const outBox = $<HTMLPreElement>("output");
const status = $<HTMLParagraphElement>("status");
const presetSel = $<HTMLSelectElement>("preset");
const autoplay = $<HTMLInputElement>("autoplay");

for (const [key, p] of Object.entries(PRESETS)) {
  const o = document.createElement("option");
  o.value = key;
  o.textContent = p.label;
  presetSel.append(o);
}

function loadPreset(key: string) {
  const { css, ...rest } = PRESETS[key].layout;
  cssBox.value = css ?? "";
  boxesBox.value = JSON.stringify(rest, null, 2);
  run();
}

let seq = 0;
async function run() {
  const mine = ++seq;
  let layout: Layout;
  try {
    layout = { ...JSON.parse(boxesBox.value), css: cssBox.value };
    boxesBox.classList.remove("bad");
  } catch (e) {
    boxesBox.classList.add("bad");
    status.textContent = `Boxes: ${(e as Error).message}`;
    return;
  }
  const t0 = performance.now();
  try {
    const compiled = await compileLayout(layout, { hooks, mediaOrigin: MEDIA, outbound: (u) => u });
    if (mine !== seq) return;
    const doc = renderProfileDocument(compiled, data, { mediaOrigin: MEDIA, viewer: { allowAutoplay: autoplay.checked } });
    preview.srcdoc = forPreview(doc);
    outBox.textContent = compiled.css.replace(/}/g, "}\n");
    const n = compiled.diagnostics.length;
    msgCount.textContent = String(n);
    msgCount.hidden = n === 0;
    msgList.replaceChildren(
      ...(n
        ? compiled.diagnostics.map((d) => {
            const li = document.createElement("li");
            li.className = d.level;
            const where = document.createElement("span");
            where.className = "where";
            where.textContent = d.source + (d.line ? `, line ${d.line}` : "");
            const what = document.createElement("span");
            what.textContent = d.message;
            li.append(where, what);
            return li;
          })
        : [Object.assign(document.createElement("li"), { className: "ok", textContent: "Nothing was removed. Everything you wrote is in the preview." })]),
    );
    status.textContent = `Compiled in ${Math.round(performance.now() - t0)} ms · ${n ? `${n} thing${n === 1 ? "" : "s"} removed or changed` : "nothing removed"}`;
  } catch (e) {
    status.textContent = `Error: ${(e as Error).message}`;
  }
}

let timer: number | undefined;
const later = () => {
  clearTimeout(timer);
  timer = window.setTimeout(run, 250);
};
cssBox.addEventListener("input", later);
boxesBox.addEventListener("input", later);
autoplay.addEventListener("change", run);
presetSel.addEventListener("change", () => loadPreset(presetSel.value));

for (const ta of [cssBox, boxesBox]) {
  ta.addEventListener("keydown", (e) => {
    if (e.key !== "Tab" || e.shiftKey) return;
    e.preventDefault();
    const s = ta.selectionStart, end = ta.selectionEnd;
    ta.setRangeText("  ", s, end, "end");
    later();
  });
}

document.querySelectorAll<HTMLButtonElement>("[role=tab]").forEach((tab) =>
  tab.addEventListener("click", () => {
    document.querySelectorAll<HTMLButtonElement>("[role=tab]").forEach((t) => {
      const on = t === tab;
      t.setAttribute("aria-selected", String(on));
      $(t.getAttribute("aria-controls")!).hidden = !on;
    });
  }),
);

$("reset").addEventListener("click", () => loadPreset(presetSel.value));
loadPreset("emo");
