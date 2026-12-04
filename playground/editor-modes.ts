import type { Editor } from "./editor.js";
import type { Store } from "./store.js";
import { eachBox } from "./store.js";
import { directCssRange, readVisualCss, type VisualTarget } from "./css-bridge.js";

/** Both modes share the same selection and Store. Only the presentation and gesture tools change. */
export function setupEditorModes(store: Store, editor: Editor, html: { selectBox(id: string | null): void }, canEdit: () => boolean, beforeDesign = () => {}) {
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const design = $<HTMLButtonElement>("tab-design"), code = $<HTMLButtonElement>("mode-code");
  const picker = $<HTMLSelectElement>("code-target"), css = $<HTMLTextAreaElement>("css");
  const jump = $<HTMLButtonElement>("css-jump"), add = $<HTMLButtonElement>("css-add-rule");
  const tabs = Array.from($("code-tools").querySelectorAll<HTMLButtonElement>("[role=tab]"));
  let designMode = true, current = tabs[0];
  const target = (): VisualTarget => editor.selected ? { box: editor.selected } : { page: true };
  function syncCss() {
    const range = directCssRange(store.layout.css ?? "", target());
    $("css-target-hint").textContent = editor.selected ? "#" + editor.selected : "Page styles";
    jump.disabled = !range;
    add.disabled = !!range || !readVisualCss(store.layout, target()).editable;
  }
  function locate() {
    const range = directCssRange(css.value, target());
    if (range) {
      css.focus({ preventScroll: true });
      css.setSelectionRange(range.start, range.end);
      const line = css.value.slice(0, range.start).split("\n").length - 1;
      css.scrollTop = Math.max(0, line * (parseFloat(getComputedStyle(css).lineHeight) || 21) - css.clientHeight / 3);
    }
  }
  function refreshPicker() {
    const opts = [new Option("Whole profile", "")];
    eachBox(store.layout.containers, b => opts.push(new Option((b.title || b.type) + " (#" + b.id + ")", b.id)));
    picker.replaceChildren(...opts);
    picker.value = editor.selected ?? "";
    syncCss();
  }
  function syncSelection(id: string | null) {
    picker.value = id ?? "";
    html.selectBox(id);
    const script = document.getElementById("script-target") as HTMLSelectElement | null;
    if (script) { script.value = id ?? ""; script.dispatchEvent(new Event("change")); }
    syncCss();
    if (!designMode && current.id === "tab-css" && id) locate();
  }
  editor.selectionListeners.push(syncSelection);
  picker.addEventListener("change", () => editor.select(picker.value || null));
  jump.addEventListener("click", locate);
  add.addEventListener("click", () => {
    if (add.disabled) return;
    const selector = editor.selected ? "#" + editor.selected : "body";
    const source = store.layout.css ?? "";
    store.set({ ...store.layout, css: source + (source.trim() ? "\n\n" : "") + selector + " {\n  \n}\n" }, "design");
    locate();
    const range = directCssRange(css.value, target());
    if (range) css.setSelectionRange(range.end - 2, range.end - 2);
  });
  function syncActive() {
    editor.setActive(canEdit() && !document.body.classList.contains("live"), designMode);
  }
  function show(isDesign: boolean, tab = current) {
    designMode = isDesign;
    current = tab;
    if (isDesign) beforeDesign();
    design.setAttribute("aria-pressed", String(isDesign));
    code.setAttribute("aria-pressed", String(!isDesign));
    $("code-tools").hidden = isDesign;
    $("pane-design").hidden = !isDesign;
    for (const t of tabs) {
      const active = t === current;
      t.setAttribute("aria-selected", String(active));
      t.tabIndex = active ? 0 : -1;
      $(t.getAttribute("aria-controls")!).hidden = isDesign || !active;
    }
    syncActive();
    if (!isDesign) syncSelection(editor.selected);
  }
  design.addEventListener("click", () => show(true));
  code.addEventListener("click", () => show(false));
  for (const tab of tabs) {
    tab.addEventListener("click", () => show(false, tab));
    tab.addEventListener("keydown", e => {
      const i = tabs.indexOf(tab);
      const next = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 :
        e.key === "ArrowRight" ? (i + 1) % tabs.length : e.key === "ArrowLeft" ? (i + tabs.length - 1) % tabs.length : -1;
      if (next < 0) return;
      e.preventDefault();
      tabs[next].click(); tabs[next].focus();
    });
  }
  store.on(refreshPicker);
  refreshPicker();
  return { syncActive };
}
