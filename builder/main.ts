import { compileLayout, type CompileOptions } from "../src/compile.js";
/**
 * The Profile Builder: the playground's editor plus what you need to plan and test a profile
 * offline. Scripts really run (with a console), the whole file and the test data are editable
 * as code, and snapshots keep versions. Built by scripts/build-playground.mjs into
 * builder/index.html + builder/builder.js, which open with nothing installed.
 */
import { hasScripts, renderProfileDocument } from "../src/render.js";
import type { Layout, ProfileData } from "../src/model.js";
import { PRESETS, withName } from "../playground/presets.js";
import { Editor } from "../playground/editor.js";
import { Viewport, type ViewMode } from "../playground/viewport.js";
import { Store, eachBox, type Source } from "../playground/store.js";
import { autosave, checkLayout, downloadLayout, downloadText, readAutosave, type CheckReport } from "../playground/storage.js";
import { SPACECSS_VERSION } from "../src/version.js";
import { setupScriptTab } from "../playground/script-tab.js";
import { setupEditorModes } from "../playground/editor-modes.js";
import { setupHtmlComposer } from "../playground/html-composer.js";
import { setupHtmlTab } from "../playground/html-tab.js";
import { localLibrary, setupMyBoxes } from "../playground/my-boxes.js";
import { MEDIA, forPreview, hooks } from "../playground/offline.js";
import { checkSyntax } from "../src/script/engine.js";
import { DEFAULT_SCRIPT_LIMITS } from "../src/script/limits.js";
import { createRunner, inlineRuntime, RUNTIME_URL } from "./runner.js";
import { setupFileTab } from "./file-tab.js";
import { setupTestData } from "./test-data.js";
import { setupSnapshots } from "./snapshots.js";

const AUTOSAVE = "ourspace.builder.autosave";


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

let data: ProfileData;
const testData = setupTestData((d) => {
  data = d;
  schedule(0);
  if (runner.running) scheduleRestart();
});
data = testData.data();

const store = new Store(withName(structuredClone(PRESETS.free.layout), data.user.name));
const editor = new Editor(store, { frame: preview, overlay: $<HTMLDivElement>("overlay"), panel: $<HTMLDivElement>("design-panel") });
setupScriptTab(store, editor, { checkSyntax });
const htmlTab = setupHtmlTab(store,(id,inner)=>editor.select(id,inner));
setupHtmlComposer(store,editor);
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
  if (source === "html" || source === "boxes" || source === "history" || source === "file" || source === "init") { editor.selectedHtml=null; editor.refresh(); }
  if (source !== "css") cssBox.value = layout.css ?? "";
  if (source !== "boxes") boxesBox.value = boxesJson(layout);
  if (source !== "inspector" && (source !== "css" || editor.active)) editor.renderPanel();
  if (editor.selected && !JSON.stringify(layout.containers).includes(`"id":"${editor.selected}"`)) editor.select(null);
  undoBtn.disabled = !store.canUndo;
  redoBtn.disabled = !store.canRedo;
  autosave(layout, AUTOSAVE);
  if (runner.running) scheduleRestart();
  schedule(source === "css" || source === "html" || source === "script" || source === "boxes" || source === "inspector" ? 200 : 0);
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
    const doc = forPreview(renderProfileDocument(compiled, data, { mediaOrigin: MEDIA, viewer: { allowAutoplay: autoplay.checked } }));
    viewport.setDesktopWidth(compiled.canvas.width + 24);
    paint(doc);
    editor.setPreviewLayout(snapshot);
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
  const checkCount=$("stage-check-count"); checkCount.textContent=String(n); checkCount.hidden=n===0;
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

const modes = setupEditorModes(store, editor, htmlTab, () => !runner.running);
$("open-checks").addEventListener("click",()=>$("tab-msg").click());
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


// ---- Running scripts -------------------------------------------------------------------------
const runBtn = $<HTMLButtonElement>("run");
const runner = createRunner({
  frame: $<HTMLIFrameElement>("script-preview"),
  outer: $("frame-outer"),
  list: $<HTMLOListElement>("console"),
  count: $("console-count"),
  keepSpaces: () => $<HTMLInputElement>("console-spaces").checked,
  onChange(running) {
    runBtn.setAttribute("aria-pressed", String(running));
    runBtn.innerHTML = running ? "&#9632; Stop scripts" : "&#9654; Run scripts";
    $("console-run").innerHTML = running ? "&#9632; Stop" : "&#9654; Run";
    if (running) editor.select(null);
    modes.syncActive();
  },
});

/** The profile as visitors get it, scripts included, ready to run inside this page. */
async function runnableDocument(): Promise<string | null> {
  const compiled = await compileLayout(store.layout, compileOpts);
  if (!hasScripts(compiled)) return null;
  const doc = renderProfileDocument(compiled, data, { mediaOrigin: MEDIA, viewer: { allowAutoplay: autoplay.checked }, script: { runtimeUrl: RUNTIME_URL, limits: DEFAULT_SCRIPT_LIMITS } });
  return inlineRuntime(forPreview(doc));
}

async function startScripts() {
  const doc = await runnableDocument();
  if (!doc) {
    runner.log("info", "There are no scripts to run yet. Add one in Code > Script.");
    status.textContent = "There are no scripts to run yet. Pick a starter in the Script tab.";
    if (runner.running) runner.stop();
    return;
  }
  for (const [src, where] of scriptSources()) {
    const problem = checkSyntax(src);
    if (problem) runner.log("error", `${where}: ${problem}`);
  }
  runner.start(doc);
  status.textContent = "Scripts are running. Edits restart them; Stop goes back to editing.";
}

function scriptSources(): [string, string][] {
  const out: [string, string][] = [];
  if (store.layout.script?.trim()) out.push([store.layout.script, "Profile script"]);
  eachBox(store.layout.containers, (b) => {
    if (b.script?.trim()) out.push([b.script, `Script on #${b.id}`]);
  });
  return out;
}

let restartTimer: number | undefined;
function scheduleRestart() {
  clearTimeout(restartTimer);
  restartTimer = window.setTimeout(() => {
    if (!runner.running) return;
    runner.log("info", "Restarting after your edit.");
    void startScripts();
  }, 700);
}

const toggleRun = () => (runner.running ? runner.stop() : void startScripts());
runBtn.addEventListener("click", toggleRun);
$("console-run").addEventListener("click", toggleRun);
$("console-restart").addEventListener("click", () => {
  runner.resetSpaces();
  void startScripts();
});
$("console-clear").addEventListener("click", () => runner.clear());

// ---- File tab, snapshots, export ---------------------------------------------------------------
setupFileTab(store, compileOpts, () => {
  presetSel.value = "";
  editor.select(null);
});
setupSnapshots(store, (msg) => (status.textContent = msg));

$("export-html").addEventListener("click", async () => {
  const compiled = await compileLayout(store.layout, compileOpts);
  const scripted = hasScripts(compiled);
  let doc = forPreview(
    renderProfileDocument(compiled, data, {
      mediaOrigin: MEDIA,
      viewer: { allowAutoplay: autoplay.checked },
      script: scripted ? { runtimeUrl: RUNTIME_URL, limits: DEFAULT_SCRIPT_LIMITS } : null,
    }),
  ).replace("<style>.sc-root{min-height:0!important}</style>", "");
  if (scripted) doc = inlineRuntime(doc);
  const name = (data.user.name || "profile").replace(/[^a-z0-9_-]+/gi, "-").slice(0, 40);
  downloadText(doc, `${name}-profile.html`, "text/html");
  status.textContent = "Exported the profile as one HTML page. Pictures are the builder's stand-ins.";
});

// ---- Shortcuts -----------------------------------------------------------------------------------
window.addEventListener("keydown", (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  if (e.key.toLowerCase() === "s") {
    e.preventDefault();
    downloadLayout(store.layout);
  } else if (e.key === "Enter") {
    e.preventDefault();
    void startScripts();
  }
});

// Start: restore the last session if there is one (checked against this version), else a preset.
(async () => {
  const saved = readAutosave(AUTOSAVE);
  if (saved) {
    const report = await checkLayout(saved, compileOpts);
    if (report.ok && report.layout) {
      store.reset(report.layout, "init");
      presetSel.value = "";
      // Only interrupt when the saved session came from a different version.
      if (report.lines.some((l) => l.level === "info")) showCheck({ ...report, headline: `Restored your last session. ${report.headline}` }, () => {});
      modes.syncActive();
      return;
    }
  }
  presetSel.value = "free";
  store.reset(withName(structuredClone(PRESETS.free.layout), data.user.name), "init");
  modes.syncActive();
})();
