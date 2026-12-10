/**
 * The live profile editor at /edit: the playground's editor, wired to the signed-in member's
 * real profile. The browser compiles for the instant preview; Save sends the layout to the
 * server, which compiles it again with the real hooks (link checker, media proxy) and stores it.
 * Built by scripts/build-editor.mjs into server/site/public/static/editor.js.
 */
import { reportDiagnostic, reportUX } from "./diagnostics.js";
import { compileLayout, type CompileOptions } from "../../../src/compile.js";
import { hasScripts, renderProfileDocument } from "../../../src/render.js";
import { EMBED_PROVIDERS } from "../../../src/containers.js";
import type { Hooks } from "../../../src/hooks.js";
import type { Diagnostic } from "../../../src/diagnostics.js";
import type { Layout, ProfileData } from "../../../src/model.js";
import { readLayoutFile, toLayoutFile } from "../../../src/layoutfile.js";
import { SPACECSS_VERSION } from "../../../src/version.js";
import { PRESETS, withName } from "../../../playground/presets.js";
import { Editor, MEDIA_PICKER, STARTERS } from "../../../playground/editor.js";
import { Viewport, type ViewMode } from "../../../playground/viewport.js";
import { Store, type Source } from "../../../playground/store.js";
import { checkLayout, downloadLayout, type CheckReport } from "../../../playground/storage.js";
import { UPLOADS } from "../../../playground/samples.js";
import { DEFAULT_BLOCKED_DOMAINS, hostBlocked } from "../../shared/links.js";
import { STICKER_LABELS } from "../../shared/stickers.js";
import { checkSyntax } from "../../../src/script/engine.js";
import { DEFAULT_SCRIPT_LIMITS } from "../../../src/script/limits.js";
import { setupScriptTab } from "../../../playground/script-tab.js";
import { setupEditorModes } from "../../../playground/editor-modes.js";
import { setupHtmlComposer } from "../../../playground/html-composer.js";
import { setupHtmlTab } from "../../../playground/html-tab.js";
import { apiLibrary, setupMyBoxes } from "../../../playground/my-boxes.js";
import { setupSharedBlocks } from "../../../playground/shared-blocks.js";
import { embedStandIns, galleryPresets, presetSwatches, PRESET_BLURBS } from "./preview.js";

interface ProfileApi {
  username: string;
  layout: Layout | null;
  updatedAt: number | null;
  data: ProfileData;
  photos?: { ref: string; url: string; caption: string }[];
  audio?: { ref: string; url: string; title: string }[];
  scripting?: { allowed: boolean; needFriends?: number; friends?: number };
}

const editorStarted = performance.now();
reportUX("ux-editor-start");

/** The member's own uploaded photos: `media:photo-<id>` -> its address, filled in on load. */
const PHOTO_URLS: Record<string, string> = {};
const AUDIO_URLS: Record<string, string> = {};

const PREVIEW = "https://preview.invalid";
const BLOCKED = new Set(DEFAULT_BLOCKED_DOMAINS);

// The picker offers built-in art, the member's own photos (added on load) and any web address.
MEDIA_PICKER.labels = { ...STICKER_LABELS };
MEDIA_PICKER.audioLabels = {};
MEDIA_PICKER.audioLibrary = "/audio";
MEDIA_PICKER.hint = "Paste a link to a picture or song file (it must end up at an actual file, like .png or .mp3). OurSpace fetches it and serves it itself, so visitors never contact that site.";
STARTERS["music-player"] = { ...STARTERS["music-player"], props: { track: "", song: "Song title", artist: "Artist" } };
STARTERS.image = { ...STARTERS.image, props: { src: "media:stars", alt: "" } };

/** Templates use the playground's pretend song; there's no such file here. */
/** A template ready for this member: no sample song file, and their display name filled in. */
function livePreset(layout: Layout): Layout {
  return withName(JSON.parse(JSON.stringify(layout).replace(/"media:song"/g, '""')), data.user.name);
}

const hooks: Hooks = {
  async rehostAsset(url, kind) {
    if (url.startsWith("media:")) return ((kind === "image" && (Object.hasOwn(STICKER_LABELS, url) || Object.hasOwn(PHOTO_URLS, url))) || (kind === "audio" && Object.hasOwn(AUDIO_URLS, url))) ? `${PREVIEW}/${kind}/${encodeURIComponent(url)}` : null;
    if (!/^https?:\/\//i.test(url)) return null;
    return `${PREVIEW}/${kind}/${encodeURIComponent(url)}`;
  },
  // The instant check. Saving runs the full one on the server, which also follows redirects.
  async checkLink(url) {
    let host: string;
    try {
      host = new URL(url).hostname;
    } catch {
      return { ok: false, reason: "isn't a valid web address" };
    }
    const hit = hostBlocked(host, BLOCKED);
    return hit ? { ok: false, reason: `goes to ${hit}, a store or payment page` } : { ok: true, finalUrl: url };
  },
};
const compileOpts: CompileOptions = { hooks, mediaOrigin: PREVIEW, outbound: (u) => u };

/** Preview only: the author's own browser loads the files straight from where they live. */
const EMBED_ORIGINS = Object.values(EMBED_PROVIDERS).map((p) => p.origin).join(" ");

function forPreview(doc: string): string {
  const attr = (s: string) => s.replace(/"/g, "%22").replace(/'/g, "%27").replace(/\(/g, "%28").replace(/\)/g, "%29");
  doc = embedStandIns(doc);
  doc = doc.replace("</head>", "<style>.sc-root{min-height:0!important}.embed-standin{display:flex;align-items:center;justify-content:center;box-sizing:border-box;width:100%;padding:8px;background:#111;color:#eee;font:13px/1.3 sans-serif;text-align:center;border:1px dashed #666}</style></head>");
  doc = doc.replace(
    /<meta http-equiv="Content-Security-Policy" content="[^"]*">/,
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data:; media-src https: data:; font-src https: data:; style-src 'unsafe-inline'; frame-src ${EMBED_ORIGINS}">`,
  );
  return doc.replace(/https:\/\/preview\.invalid\/[a-z]+\/([^"')\s]+)/g, (_m, rest: string) => {
    const original = decodeURIComponent(rest);
    return attr(UPLOADS[original] ?? PHOTO_URLS[original] ?? AUDIO_URLS[original] ?? original);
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
const saveState = $<HTMLSpanElement>("save-state");
const autoplay = $<HTMLInputElement>("autoplay");
const undoBtn = $<HTMLButtonElement>("undo");
const redoBtn = $<HTMLButtonElement>("redo");
const saveBtn = $<HTMLButtonElement>("save");
const fileInput = $<HTMLInputElement>("load-file");
const dialog = $<HTMLDialogElement>("check-dialog");
$("version").textContent = `v${SPACECSS_VERSION}`;


let data: ProfileData = { user: { name: "you" } };
let username = "";
let savedJson = "";
let ready = false;

/** Makes one of the member's photos pickable (dropdown and thumbnail). False if it looks wrong. */
function addPhoto(p: { ref: string; url: string; caption: string }): boolean {
  if (!/^media:photo-\d+$/.test(p.ref) || !/^https?:\/\//.test(p.url)) return false;
  PHOTO_URLS[p.ref] = p.url;
  MEDIA_PICKER.labels[p.ref] = `Your photo: ${p.caption || p.ref.slice("media:photo-".length)}`;
  MEDIA_PICKER.thumbs[p.ref] = p.url;
  return true;
}

// Upload straight from a Picture box: same endpoint and checks as the photo library.
MEDIA_PICKER.uploadPhoto = async (file: File) => {
  if (!/^image\/(jpeg|png|gif|webp)$/.test(file.type)) throw new Error("Pick a JPEG, PNG, GIF or WebP picture.");
  if (file.size > 8 * 1024 * 1024) throw new Error("That picture is bigger than 8 MB.");
  const body = new FormData();
  body.append("file", file);
  const res = await fetch("/api/photos/upload", { method: "POST", body, credentials: "same-origin" });
  const out = (await res.json().catch(() => ({}))) as { photos?: { ref: string; url: string; caption: string }[]; error?: string };
  const photo = out.photos?.[0];
  if (!res.ok || !photo || !addPhoto(photo)) throw new Error(out.error ?? "That upload didn't work. Try again.");
  return photo.ref;
};

function loadAudio(tracks: ProfileApi["audio"] = []) {
  for (const key of Object.keys(AUDIO_URLS)) delete AUDIO_URLS[key];
  MEDIA_PICKER.audioLabels = {};
  for (const t of tracks) {
    if (!/^media:audio-\d+$/.test(t.ref) || !/^https?:\/\//.test(t.url)) continue;
    AUDIO_URLS[t.ref] = t.url;
    MEDIA_PICKER.audioLabels[t.ref] = t.title;
  }
}

/** Where a brand-new member starts: the plain Classic look with their name, no sample photos or demo text. */
const STARTER = "classic";
const store = new Store(livePreset(structuredClone(PRESETS[STARTER].layout)));
const editor = new Editor(store, { frame: preview, overlay: $<HTMLDivElement>("overlay"), panel: $<HTMLDivElement>("design-panel") });
// Coming back to this tab (say, from uploading in Photos or My audio): pick up the new files.
let lastRefresh = Date.now();
async function refreshMedia() {
  if (!ready || Date.now() - lastRefresh < 5000) return;
  lastRefresh = Date.now();
  try {
    const [a, p] = await Promise.all([fetch("/api/audio", { credentials: "same-origin" }), fetch("/api/photos", { credentials: "same-origin" })]);
    let changed = false;
    if (a.ok) {
      const before = JSON.stringify(AUDIO_URLS);
      loadAudio((await a.json()) as ProfileApi["audio"]);
      changed ||= before !== JSON.stringify(AUDIO_URLS);
    }
    if (p.ok) for (const photo of (await p.json()) as NonNullable<ProfileApi["photos"]>) if (!PHOTO_URLS[photo.ref] && addPhoto(photo)) changed = true;
    if (changed) { editor.renderPanel(); schedule(0); }
  } catch (e) { reportDiagnostic("load", e); }
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void refreshMedia(); });
setupScriptTab(store, editor, { checkSyntax });
const htmlTab = setupHtmlTab(store,(id,inner)=>editor.select(id,inner));
setupHtmlComposer(store,editor,{storageKey:()=>username?"ourspace.html-components."+username:null,event:e=>reportUX(("ux-html-"+e) as Extract<import("../../shared/editor-diagnostics.js").DiagnosticStage,`ux-${string}`>)});
setupMyBoxes(store, editor, apiLibrary());
const sharedBlocks = setupSharedBlocks(store, editor);
const viewport = new Viewport({ outer: $("frame-outer"), inner: $("frame-wrap"), frame: preview, overlay: $("overlay") }, () => editor.refresh());
const viewButtons = Array.from(document.querySelectorAll<HTMLButtonElement>(".views button"));
for (const b of viewButtons)
  b.addEventListener("click", () => {
    for (const o of viewButtons) o.setAttribute("aria-pressed", String(o === b));
    viewport.setMode(b.dataset.view as ViewMode);
    editor.renderPanel();
  });

const draftKey = () => `ourspace.draft.${username}`;
const dirty = () => ready && JSON.stringify(store.layout) !== savedJson;

function showSaveState(text?: string) {
  saveState.textContent = text ?? (dirty() ? "Unsaved changes" : "All changes saved");
  saveState.classList.toggle("unsaved", dirty());
}

function boxesJson(l: Layout) {
  const { css: _css, script: _script, ...rest } = l;
  return JSON.stringify(rest, null, 2);
}

store.on((layout, source: Source) => {
  if (source === "html" || source === "boxes" || source === "history" || source === "file" || source === "init") { editor.selectedHtml=null; editor.refresh(); }
  if (source !== "css") cssBox.value = layout.css ?? "";
  if (source !== "boxes") boxesBox.value = boxesJson(layout);
  if (source !== "inspector" && (source !== "css" || editor.active)) editor.renderPanel();
  if (editor.selected && !JSON.stringify(layout.containers).includes(`"id":"${editor.selected}"`)) editor.select(null);
  undoBtn.disabled = !store.canUndo;
  redoBtn.disabled = !store.canRedo;
  if (ready) {
    try {
      if (dirty()) localStorage.setItem(draftKey(), JSON.stringify(toLayoutFile(layout)));
      else localStorage.removeItem(draftKey());
    } catch (e) { reportDiagnostic("draft-storage", e); }
  }
  showSaveState();
  if (runningScript && source !== "script") stopScript();
  schedule(source === "css" || source === "html" || source === "script" || source === "boxes" || source === "inspector" ? 200 : 0);
});

/* ---------------------------------------------------------------- script preview */

// The normal preview can't run scripts (the editor reads it, so it shares this page's origin).
// Run swaps in a separate opaque-origin frame that runs the script the way visitors will see it.
const CONTENT = document.body.dataset.contentOrigin ?? "";
const runBtn = $<HTMLButtonElement>("script-run");
const runFrame = $<HTMLIFrameElement>("script-preview");
const frameWrap = $("frame-wrap");
let runningScript = false;

function stopScript() {
  runningScript = false;
  runFrame.srcdoc = "";
  runFrame.hidden = true;
  frameWrap.hidden = false;
  $("frame-outer").classList.remove("running");
  runBtn.textContent = "\u25B6 Run in preview";
  modes.syncActive();
}

async function runScript() {
  if (!CONTENT) return;
  const compiled = await compileLayout(store.layout, compileOpts);
  if (!hasScripts(compiled)) {
    status.textContent = "There are no scripts to run yet. Pick a starter in the Script tab.";
    return;
  }
  const runtimeUrl = `${CONTENT}/rt/lua-runtime.js`;
  const doc = forPreview(
    renderProfileDocument(compiled, data, { mediaOrigin: PREVIEW, viewer: { allowAutoplay: autoplay.checked }, script: { runtimeUrl, limits: DEFAULT_SCRIPT_LIMITS } }),
  ).replace(/(<meta http-equiv="Content-Security-Policy" content=")([^"]*)"/, (_m, a: string, b: string) => `${a}${b}; script-src ${runtimeUrl}; worker-src blob:"`);
  runningScript = true;
  editor.setActive(false);
  frameWrap.hidden = true;
  $("frame-outer").classList.add("running");
  runFrame.hidden = false;
  runFrame.srcdoc = doc;
  runBtn.textContent = "\u25A0 Stop";
  status.textContent = "Running your script. Edits pause it; press Stop to go back to editing.";
}

runBtn.addEventListener("click", () => {
  if (runningScript) stopScript();
  else void runScript().catch(e => { reportDiagnostic("script-preview", e); status.textContent = "Couldn't run the script preview."; });
});
window.addEventListener("message", (e) => {
  if (e.source !== runFrame.contentWindow || e.data?.type !== "ourspace:score") return;
  status.textContent = `Your script sent a score of ${Number(e.data.score)}. Scores from the preview aren't saved.`;
});

let seq = 0;
let loaded = false;
async function run() {
  const mine = ++seq;
  const t0 = performance.now();
  try {
    const snapshot=store.layout;
    const compiled = await compileLayout(snapshot, compileOpts);
    if (mine !== seq) return;
    const doc = forPreview(renderProfileDocument(compiled, data, { mediaOrigin: PREVIEW, viewer: { allowAutoplay: autoplay.checked } }));
    viewport.setDesktopWidth(compiled.canvas.width + 24);
    paint(doc);
    editor.setPreviewLayout(snapshot);
    outBox.textContent = compiled.css.replace(/}/g, "}\n");
    showMessages(compiled.diagnostics);
    const n = compiled.diagnostics.length;
    status.textContent = `Preview in ${Math.round(performance.now() - t0)} ms · ${n ? `${n} thing${n === 1 ? "" : "s"} removed or changed` : "nothing removed"}`;
  } catch (e) {
    reportDiagnostic("preview", e);
    status.textContent = `Error: ${(e as Error).message}`;
  }
}

function paint(doc: string) {
  const d = preview.contentDocument;
  if (!loaded || !d || !d.body) {
    loaded = true;
    preview.srcdoc = doc;
    return;
  }
  const next = new DOMParser().parseFromString(doc, "text/html");
  d.head.innerHTML = next.head.innerHTML;
  d.body.innerHTML = next.body.innerHTML;
  viewport.watch();
}
preview.addEventListener("load", () => {
  editor.attachFrame();
  viewport.watch();
});

function showMessages(diags: Diagnostic[], heading?: string) {
  const n = diags.length;
  msgCount.textContent = String(n);
  msgCount.hidden = n === 0;
  const checkCount=$("stage-check-count"); checkCount.textContent=String(n); checkCount.hidden=n===0;
  const items = n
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
    : [Object.assign(document.createElement("li"), { className: "ok", textContent: "Nothing was removed. Everything you made is in the preview." })];
  if (heading) items.unshift(Object.assign(document.createElement("li"), { className: "ok", textContent: heading }));
  msgList.replaceChildren(...items);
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
// The template gallery: a card per look, with its colours.
const lookDialog = $<HTMLDialogElement>("look-dialog");
let firstLook = false;
function openLooks(first = false) {
  firstLook = first;
  $("look-intro").textContent = first
    ? "Welcome! Pick a look to start from. You can change every part of it, and nothing is published until you press Save profile."
    : "Start from one of these, then change anything you like. Your current layout is replaced, but Undo brings it back, and nothing is published until you press Save profile.";
  $("look-close").textContent = first ? "Start with the Classic look" : "Keep what I have";
  lookDialog.showModal();
}
$<HTMLDivElement>("look-grid").replaceChildren(
  ...galleryPresets(PRESETS).map(([key, p]) => {
    const card = Object.assign(document.createElement("button"), { type: "button", className: "look-card" });
    const swatch = Object.assign(document.createElement("span"), { className: "look-swatch" });
    swatch.setAttribute("aria-hidden", "true");
    for (const c of presetSwatches(p.layout)) swatch.append(Object.assign(document.createElement("i"), { style: `background:${c}` }));
    card.append(swatch, Object.assign(document.createElement("b"), { textContent: p.label }), Object.assign(document.createElement("span"), { className: "blurb", textContent: PRESET_BLURBS[key] ?? "" }));
    card.addEventListener("click", () => {
      lookDialog.close();
      editor.select(null);
      store.set(livePreset(structuredClone(PRESETS[key].layout)), "file");
      reportUX("ux-template-picked");
      showSaveState();
    });
    return card;
  }),
);
$("pick-look").addEventListener("click", () => openLooks(false));
$("look-close").addEventListener("click", () => lookDialog.close());
lookDialog.addEventListener("close", () => { if (firstLook) showSaveState(); firstLook = false; });
undoBtn.addEventListener("click", () => store.undo());
redoBtn.addEventListener("click", () => store.redo());
$("download").addEventListener("click", () => downloadLayout(store.layout));
$("load").addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", async () => {
  const f = fileInput.files?.[0];
  fileInput.value = "";
  if (!f) return;
  reportUX("ux-import-start");
  const started = performance.now();
  const report = await checkLayout(await f.text(), compileOpts);
  reportUX(report.ok ? "ux-import-valid" : "ux-import-invalid", performance.now() - started);
  showCheck(report, "Open it", (layout) => {
    editor.select(null);
    store.set(layout, "file");
    reportUX("ux-import-applied");
  });
});

let lastSaveFailed = false;
async function save() {
  if (saveBtn.disabled) return;
  const started = performance.now();
  reportUX("ux-save-start");
  if (lastSaveFailed) reportUX("ux-save-retry");
  let published = false;
  saveBtn.disabled = true;
  showSaveState("Saving… (checking links and files)");
  try {
    const res = await fetch("/api/profile", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ layout: store.layout }),
      credentials: "same-origin",
    });
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; diagnostics?: Diagnostic[] };
    if (res.status === 401) {
      lastSaveFailed = true;
      reportDiagnostic("save-http", undefined, 401);
      reportUX("ux-save-failed", performance.now() - started);
      showSaveState("You've been signed out. Sign in again in another tab, then save.");
      return;
    }
    if (!res.ok || !body.ok) {
      lastSaveFailed = true;
      reportDiagnostic("save-http", undefined, res.status >= 400 ? res.status : 0);
      reportUX("ux-save-failed", performance.now() - started);
      showSaveState(`Not saved: ${body.error ?? `the server said ${res.status}`}`);
      return;
    }
    published = true;
    lastSaveFailed = false;
    savedJson = JSON.stringify(store.layout);
    reportUX("ux-save-success", performance.now() - started);
    try {
      localStorage.removeItem(draftKey());
    } catch {}
    const diags = body.diagnostics ?? [];
    if (diags.length) reportUX("ux-save-warnings");
    showSaveState(`Saved at ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`);
    showMessages(diags, diags.length ? "Saved. When your profile was published, these things were removed or changed:" : "Saved. Your profile is live.");
    if (diags.length) $<HTMLButtonElement>("tab-msg").click();
  } catch (e) {
    reportDiagnostic(published ? "preview" : "save-network", e);
    if (!published) { lastSaveFailed = true; reportUX("ux-save-failed", performance.now() - started); }
    showSaveState(published ? "Saved, but couldn't refresh the editor." : "Not saved: couldn't reach OurSpace. Check your connection and try again.");
  } finally {
    saveBtn.disabled = false;
  }
}
saveBtn.addEventListener("click", save);
window.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
    e.preventDefault();
    save();
  }
});
window.addEventListener("beforeunload", (e) => {
  if (dirty()) e.preventDefault();
});

for (const ta of [cssBox, boxesBox]) {
  ta.addEventListener("keydown", (e) => {
    if (e.key !== "Tab" || e.shiftKey) return;
    e.preventDefault();
    ta.setRangeText("  ", ta.selectionStart, ta.selectionEnd, "end");
    ta.dispatchEvent(new Event("input"));
  });
}

const modes = setupEditorModes(store, editor, htmlTab, () => ready, (design,tab) => { if (runningScript && (design || tab!=="tab-script")) stopScript(); }, design=>reportUX(design?"ux-mode-design":"ux-mode-code"));
$("open-checks").addEventListener("click",()=>$("tab-msg").click());
$("edit-design").addEventListener("click", () => {
  if (document.body.classList.contains("live")) setLive(false);
  $("tab-design").click();
  $("tab-design").focus();
});

// Phones and narrow windows: Edit or Preview, one at a time, with a tab bar at the top.
document.body.classList.add("has-phone-tabs");
const phoneEdit = $<HTMLButtonElement>("phone-edit"), phonePreview = $<HTMLButtonElement>("phone-preview");
function phoneShow(preview: boolean) {
  document.body.classList.toggle("phone-preview", preview);
  phoneEdit.setAttribute("aria-pressed", String(!preview));
  phonePreview.setAttribute("aria-pressed", String(preview));
  if (preview) editor.refresh();
}
phoneEdit.addEventListener("click", () => phoneShow(false));
phonePreview.addEventListener("click", () => phoneShow(true));
// Tapping a box in the preview opens its settings.
editor.selectionListeners.push((id) => {
  if (id && document.body.classList.contains("phone-preview") && matchMedia("(max-width: 900px)").matches) {
    phoneShow(false);
    $("design-panel").scrollIntoView({ block: "start" });
  }
});

const liveBtn = $<HTMLButtonElement>("live");
function setLive(on: boolean) {
  document.body.classList.toggle("live", on);
  liveBtn.setAttribute("aria-pressed", String(on));
  liveBtn.textContent = on ? "Back to editing" : "Preview";
  modes.syncActive();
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
  if (e.key === "Escape" && document.body.classList.contains("live") && !dialog.open) setLive(false);
});

function showCheck(report: CheckReport, openLabel: string, open: (l: Layout) => void) {
  $("check-headline").textContent = report.headline;
  $<HTMLUListElement>("check-lines").replaceChildren(
    ...report.lines.map((l) => Object.assign(document.createElement("li"), { className: l.level, textContent: l.text })),
  );
  const openBtn = $<HTMLButtonElement>("check-open");
  openBtn.hidden = !report.ok;
  openBtn.textContent = openLabel;
  openBtn.onclick = () => {
    dialog.close();
    if (report.layout) open(report.layout);
  };
  $("check-cancel").onclick = () => dialog.close();
  dialog.showModal();
}

// Start: load the real profile, then offer any unsaved draft left in this browser.
(async () => {
  let api: ProfileApi;
  try {
    const res = await fetch("/api/profile", { credentials: "same-origin" });
    if (!res.ok) { reportDiagnostic("load", undefined, res.status >= 400 ? res.status : 0); throw new Error(String(res.status)); }
    api = (await res.json()) as ProfileApi;
  } catch (e) {
    reportDiagnostic("load", e);
    reportUX("ux-editor-failed", performance.now() - editorStarted);
    status.textContent = "Couldn't load your profile. Reload the page to try again.";
    $("design-panel").textContent = status.textContent;
    return;
  }
  username = api.username;
  data = api.data;
  loadAudio(api.audio);
  for (const p of api.photos ?? []) addPhoto(p);
  if (api.scripting && !api.scripting.allowed) {
    const need = api.scripting.needFriends ?? 0;
    const have = api.scripting.friends ?? 0;
    const lock = Object.assign(document.createElement("p"), {
      className: "script-lock",
      textContent: `Scripts unlock once you have ${need} friends (you have ${have}). You can write and try one now, but your profile won't save with it until then.`,
    });
    $("pane-script").prepend(lock);
  }
  const start = api.layout ? (readLayoutFile(api.layout).layout ?? livePreset(PRESETS[STARTER].layout)) : livePreset(structuredClone(PRESETS[STARTER].layout));
  savedJson = api.layout ? JSON.stringify(start) : "";
  store.reset(start, "init");
  ready = true;
  reportUX("ux-editor-ready", performance.now() - editorStarted);
  showSaveState(api.layout ? "All changes saved" : "Not published yet: pick a look or start editing, then Save");
  modes.syncActive();
  // A brand-new member: offer the looks before anything else (unless they came to add a library box).
  if (!api.layout && !new URLSearchParams(location.search).has("block")) openLooks(true);
  // Opened from "Add to my profile" in the block library.
  await sharedBlocks.addFromAddress();

  let draft: string | null = null;
  try {
    draft = localStorage.getItem(draftKey());
  } catch {}
  if (draft) {
    const report = await checkLayout(draft, compileOpts);
    const savedAt = (() => {
      try {
        return new Date(JSON.parse(draft!).savedAt).toLocaleString();
      } catch {
        return "earlier";
      }
    })();
    if (report.ok && report.layout && JSON.stringify(report.layout) !== savedJson) {
      reportUX("ux-draft-offered");
      showCheck({ ...report, headline: `You have unsaved changes from ${savedAt}. Restore them? (Nothing is published until you save.)` }, "Restore", (layout) => {
        store.set(layout, "file");
        reportUX("ux-draft-restored");
      });
    }
  }
})();

// On phones the site bar folds behind its Menu button, as on the rest of the site.
{
  const bar = document.querySelector<HTMLElement>("nav.site-bar");
  const toggle = bar?.querySelector<HTMLButtonElement>(".menu-toggle");
  if (bar && toggle) {
    bar.classList.add("collapsible");
    toggle.hidden = false;
    toggle.addEventListener("click", () => {
      const open = bar.classList.toggle("open");
      toggle.setAttribute("aria-expanded", String(open));
      for (const d of bar.querySelectorAll<HTMLDetailsElement>(".nav-links details.nav-menu")) d.open = open;
    });
  }
}

// The site bar's Create and You menus are <details>: close them on a click elsewhere or Esc.
{
  const menus = (): HTMLDetailsElement[] => Array.from(document.querySelectorAll<HTMLDetailsElement>(".site-bar details.nav-menu"));
  document.addEventListener("click", (e) => {
    for (const d of menus()) if (d.open && !d.closest(".open") && !d.contains(e.target as Node)) d.open = false;
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") for (const d of menus()) if (!d.closest(".open")) d.open = false;
  });
}
