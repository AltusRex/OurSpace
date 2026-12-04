import type { Editor } from "./editor.js";
import type { Store } from "./store.js";
import { htmlFields } from "./html-tab.js";
import { nodeAt, flattenHtml, htmlTree } from "./html-tree.js";
import { eachBox } from "./store.js";
import { directCssRange, readVisualCss, type VisualTarget } from "./css-bridge.js";

/** Both modes share the same selection and Store. Only the presentation and gesture tools change. */
export function setupEditorModes(store: Store, editor: Editor, html: { selectBox(id: string | null, inner?: {field:string;path:string}|null): void }, canEdit: () => boolean, beforeModeChange: (design:boolean,tab:string)=>void = () => {}, onModeChange: (design:boolean)=>void = () => {}) {
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const design = $<HTMLButtonElement>("tab-design"), code = $<HTMLButtonElement>("mode-code");
  const picker = $<HTMLSelectElement>("code-target"), css = $<HTMLTextAreaElement>("css");
  const jump = $<HTMLButtonElement>("css-jump"), add = $<HTMLButtonElement>("css-add-rule");
  const tabs = Array.from($("code-tools").querySelectorAll<HTMLButtonElement>("[role=tab]"));
  let designMode = true, current = tabs[0];
  const innerId = () => { const inner=editor.selectedHtml; const f=inner && htmlFields(store.layout,editor.selected).find(f=>f.key===inner.field); const id=f && inner && nodeAt(f.value,inner.path)?.attrs.id; if(!id || !/^[a-z][a-z0-9-]{0,31}$/.test(id)) return null; let count=0; eachBox(store.layout.containers,b=>{if(b.id===id)count++;}); for(const field of htmlFields(store.layout))count+=flattenHtml(htmlTree(field.value)??[]).filter(n=>n.attrs.id===id).length; return count===1?id:null; };
  const target = (): VisualTarget => editor.selected ? { box: innerId() ?? editor.selected } : { page: true };
  function syncCss() {
    const range = directCssRange(store.layout.css ?? "", target());
    $("css-target-hint").textContent = editor.selected ? "#" + (innerId() ?? editor.selected) + (editor.selectedHtml && !innerId() ? " (box; give element a unique ID to target its CSS)" : "") : "Page styles";
    jump.disabled = !range;
    add.disabled = !!range || !readVisualCss(store.layout, target()).editable;
    ($("css-responsive") as HTMLButtonElement).disabled=!readVisualCss(store.layout,target()).editable;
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
  function syncSelection(id: string | null, inner=editor.selectedHtml) {
    picker.value = id ?? "";
    html.selectBox(id,inner);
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
    const selector = editor.selected ? "#" + (innerId() ?? editor.selected) : "body";
    const source = store.layout.css ?? "";
    store.set({ ...store.layout, css: source + (source.trim() ? "\n\n" : "") + selector + " {\n  \n}\n" }, "design");
    locate();
    const range = directCssRange(css.value, target());
    if (range) css.setSelectionRange(range.end - 2, range.end - 2);
  });
  $("css-responsive").addEventListener("click",()=>{
    if(($("css-responsive") as HTMLButtonElement).disabled)return;
    const width=Number(($("css-breakpoint") as HTMLSelectElement).value);
    const selector=editor.selected?"#"+(innerId()??editor.selected):"body";
    const source=store.layout.css??"", suffix=(source.trim()?"\n\n":"")+"@media (max-width: "+width+"px) {\n  "+selector+" {\n    \n  }\n}\n";
    store.set({...store.layout,css:source+suffix},"design");
    css.focus({preventScroll:true});const at=source.length+suffix.indexOf("    \n")+4;css.setSelectionRange(at,at);css.scrollTop=css.scrollHeight;
  });
  function syncActive() {
    editor.setActive(canEdit() && !document.body.classList.contains("live"), designMode);
  }
  function show(isDesign: boolean, tab = current) {
    if(designMode!==isDesign)onModeChange(isDesign);
    designMode = isDesign;
    current = tab;
    beforeModeChange(isDesign,tab.id);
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
