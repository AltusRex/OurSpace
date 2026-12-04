import { compileLayout, type CompileOptions } from "../src/compile.js";
import { renderProfileDocument } from "../src/render.js";
import type { Hooks } from "../src/hooks.js";
import type { Layout, ProfileData } from "../src/model.js";
import { PRESETS, withName } from "./presets.js";
import { Editor } from "./editor.js";
import { Viewport, type ViewMode } from "./viewport.js";
import { Store, type Source } from "./store.js";
import { autosave, checkLayout, downloadLayout, readAutosave, type CheckReport } from "./storage.js";
import { SPACECSS_VERSION } from "../src/version.js";
import { setupScriptTab } from "./script-tab.js";
import { setupHtmlTab } from "./html-tab.js";
import { localLibrary, setupMyBoxes } from "./my-boxes.js";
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
  // The preview frame is sized to its content, so the profile's "fill the screen" min-height would only ever grow it.
  doc = doc.replace("</head>", "<style>.sc-root{min-height:0!important}</style></head>");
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


const compileOpts: CompileOptions = { hooks, mediaOrigin: MEDIA, outbound: (u) => u };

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
const undoBtn = $<HTMLButtonElement>("undo");
const redoBtn = $<HTMLButtonElement>("redo");
const fileInput = $<HTMLInputElement>("load-file");
const dialog = $<HTMLDialogElement>("check-dialog");
$("version").textContent = `v${SPACECSS_VERSION}`;

presetSel.append(Object.assign(document.createElement("option"), { value: "", textContent: "Your layout", disabled: true }));
for (const [key, p] of Object.entries(PRESETS)) {
  const o = document.createElement("option");
  o.value = key;
  o.textContent = p.label;
  presetSel.append(o);
}

const store = new Store(withName(structuredClone(PRESETS.free.layout), data.user.name));
const editor = new Editor(store, { frame: preview, overlay: $<HTMLDivElement>("overlay"), panel: $<HTMLDivElement>("design-panel") });
setupScriptTab(store, editor);
setupHtmlTab(store);
setupMyBoxes(store, editor, localLibrary());
const viewport = new Viewport(
  { outer: $("frame-outer"), inner: $("frame-wrap"), frame: preview, overlay: $("overlay") },
  () => editor.refresh(),
);
const viewButtons = Array.from(document.querySelectorAll<HTMLButtonElement>(".views button"));
for (const b of viewButtons)
  b.addEventListener("click", () => {
    for (const o of viewButtons) o.setAttribute("aria-pressed", String(o === b));
    viewport.setMode(b.dataset.view as ViewMode);
    editor.renderPanel();
  });

function boxesJson(l: Layout) {
  const { css: _css, script: _script, ...rest } = l;
  return JSON.stringify(rest, null, 2);
}

store.on((layout, source: Source) => {
  if (source !== "css") cssBox.value = layout.css ?? "";
  if (source !== "boxes") boxesBox.value = boxesJson(layout);
  if (source !== "inspector" && (source !== "css" || editor.active)) editor.renderPanel();
  if (editor.selected && !JSON.stringify(layout.containers).includes(`"id":"${editor.selected}"`)) editor.select(null);
  undoBtn.disabled = !store.canUndo;
  redoBtn.disabled = !store.canRedo;
  autosave(layout);
  schedule(source === "css" || source === "html" || source === "script" || source === "boxes" || source === "inspector" ? 200 : 0);
});

let seq = 0;
let loaded = false;
async function run() {
  const mine = ++seq;
  const t0 = performance.now();
  try {
    const compiled = await compileLayout(store.layout, compileOpts);
    if (mine !== seq) return;
    const doc = forPreview(renderProfileDocument(compiled, data, { mediaOrigin: MEDIA, viewer: { allowAutoplay: autoplay.checked } }));
    viewport.setDesktopWidth(compiled.canvas.width + 24);
    paint(doc);
    outBox.textContent = compiled.css.replace(/}/g, "}\n");
    showMessages(compiled.diagnostics);
    const n = compiled.diagnostics.length;
    status.textContent = `Compiled in ${Math.round(performance.now() - t0)} ms · ${n ? `${n} thing${n === 1 ? "" : "s"} removed or changed` : "nothing removed"}`;
  } catch (e) {
    status.textContent = `Error: ${(e as Error).message}`;
  }
}

/** First render loads the frame; later renders patch it in place so scroll and selection stay put. */
function paint(html: string) {
  const doc = preview.contentDocument;
  if (!loaded || !doc || !doc.body) {
    loaded = true;
    preview.srcdoc = html;
    return;
  }
  const next = new DOMParser().parseFromString(html, "text/html");
  doc.head.innerHTML = next.head.innerHTML;
  doc.body.innerHTML = next.body.innerHTML;
  viewport.watch();
}
preview.addEventListener("load", () => {
  editor.attachFrame();
  viewport.watch();
});

function showMessages(diags: { level: string; source: string; message: string; line?: number }[]) {
  const n = diags.length;
  msgCount.textContent = String(n);
  msgCount.hidden = n === 0;
  msgList.replaceChildren(
    ...(n
      ? diags.map((d) => {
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
      : [Object.assign(document.createElement("li"), { className: "ok", textContent: "Nothing was removed. Everything you made is in the preview." })]),
  );
}

let timer: number | undefined;
function schedule(ms: number) {
  clearTimeout(timer);
  timer = window.setTimeout(run, ms);
}

cssBox.addEventListener("input", () => store.set({ ...store.layout, css: cssBox.value }, "css", "css-typing"));
boxesBox.addEventListener("input", () => {
  try {
    const parsed = JSON.parse(boxesBox.value);
    boxesBox.classList.remove("bad");
    store.set({ ...parsed, css: store.layout.css, script: store.layout.script }, "boxes", "boxes-typing");
  } catch (e) {
    boxesBox.classList.add("bad");
    status.textContent = `Boxes: ${(e as Error).message}`;
  }
});
autoplay.addEventListener("change", () => schedule(0));
presetSel.addEventListener("change", () => {
  editor.select(null);
  store.set(withName(structuredClone(PRESETS[presetSel.value].layout), data.user.name), "file");
});
undoBtn.addEventListener("click", () => store.undo());
redoBtn.addEventListener("click", () => store.redo());
$("save").addEventListener("click", () => downloadLayout(store.layout));
$("load").addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", async () => {
  const f = fileInput.files?.[0];
  fileInput.value = "";
  if (!f) return;
  const report = await checkLayout(await f.text(), compileOpts);
  showCheck(report, (layout) => {
    editor.select(null);
    store.set(layout, "file");
  });
});

for (const ta of [cssBox, boxesBox]) {
  ta.addEventListener("keydown", (e) => {
    if (e.key !== "Tab" || e.shiftKey) return;
    e.preventDefault();
    ta.setRangeText("  ", ta.selectionStart, ta.selectionEnd, "end");
    ta.dispatchEvent(new Event("input"));
  });
}

const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>("[role=tab]"));
for (const tab of tabs) {
  tab.tabIndex = tab.getAttribute("aria-selected") === "true" ? 0 : -1;
  tab.addEventListener("click", () => {
    for (const t of tabs) {
      const on = t === tab;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      $(t.getAttribute("aria-controls")!).hidden = !on;
    }
    editor.setActive(tab.id === "tab-design" && !document.body.classList.contains("live"));
  });
  tab.addEventListener("keydown", (e) => {
    const i = tabs.indexOf(tab);
    const next = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 :
      e.key === "ArrowRight" ? (i + 1) % tabs.length : e.key === "ArrowLeft" ? (i + tabs.length - 1) % tabs.length : -1;
    if (next < 0) return;
    e.preventDefault();
    tabs[next].click();
    tabs[next].focus();
  });
}
$("edit-design").addEventListener("click", () => {
  if (document.body.classList.contains("live")) setLive(false);
  $("tab-design").click();
  $("tab-design").focus();
});

// Preview: hide the editor and show the profile full-width at actual size, like a visitor sees it.
const liveBtn = $<HTMLButtonElement>("live");
function setLive(on: boolean) {
  document.body.classList.toggle("live", on);
  liveBtn.setAttribute("aria-pressed", String(on));
  liveBtn.textContent = on ? "Back to editing" : "Preview";
  if (on) editor.select(null);
  editor.setActive(!on && $("tab-design").getAttribute("aria-selected") === "true");
  if (on && viewport.mode === "actual") {
    for (const o of viewButtons) o.setAttribute("aria-pressed", String(o.dataset.view === "fit"));
    viewport.mode = "fit";
  }
  viewport.setLive(on);
  if (on) window.scrollTo({ top: 0 });
  const fit = viewButtons.find((b) => b.dataset.view === "fit");
  if (fit) fit.textContent = on ? "Desktop" : "Fit";
}
liveBtn.addEventListener("click", () => setLive(!document.body.classList.contains("live")));
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && document.body.classList.contains("live") && !$<HTMLDialogElement>("check-dialog").open) setLive(false);
});

function showCheck(report: CheckReport, open: (l: Layout) => void) {
  $("check-headline").textContent = report.headline;
  const list = $<HTMLUListElement>("check-lines");
  list.replaceChildren(
    ...report.lines.map((l) => Object.assign(document.createElement("li"), { className: l.level, textContent: l.text })),
  );
  const openBtn = $<HTMLButtonElement>("check-open");
  openBtn.hidden = !report.ok;
  openBtn.onclick = () => {
    dialog.close();
    if (report.layout) open(report.layout);
  };
  $("check-cancel").onclick = () => dialog.close();
  dialog.showModal();
}

// Start: restore the last session if there is one (checked against this version), else a preset.
(async () => {
  const saved = readAutosave();
  if (saved) {
    const report = await checkLayout(saved, compileOpts);
    if (report.ok && report.layout) {
      store.reset(report.layout, "init");
      presetSel.value = "";
      // Only interrupt when the saved session came from a different version.
      if (report.lines.some((l) => l.level === "info")) showCheck({ ...report, headline: `Restored your last session. ${report.headline}` }, () => {});
      editor.setActive($("tab-design").getAttribute("aria-selected") === "true" && !document.body.classList.contains("live"));
      return;
    }
  }
  presetSel.value = "free";
  store.reset(withName(structuredClone(PRESETS.free.layout), data.user.name), "init");
  editor.setActive($("tab-design").getAttribute("aria-selected") === "true" && !document.body.classList.contains("live"));
})();
