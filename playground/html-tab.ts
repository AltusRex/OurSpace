/** A source editor for the existing HTML-capable box fields, not arbitrary profile document HTML. */
import { CONTAINER_TYPES } from "../src/containers.js";
import type { ContainerInstance, Layout } from "../src/model.js";
import { nodeAt, htmlTree, flattenHtml } from "./html-tree.js";
import { findBox, type Store } from "./store.js";

export interface HtmlField { id: string; key: string; label: string; value: string }
export function htmlFields(layout: Layout, scope: string | null = null): HtmlField[] {
  const fields: HtmlField[] = [];
  function visit(boxes: ContainerInstance[], depth: number) {
    if (!Array.isArray(boxes) || depth > 3) return;
    for (const b of boxes) {
      if (!b || typeof b.id !== "string" || !Object.hasOwn(CONTAINER_TYPES, b.type)) continue;
      for (const spec of CONTAINER_TYPES[b.type].props) if (spec.kind === "html") {
        const value = b.props?.[spec.key];
        fields.push({ id: b.id, key: spec.key, label: `${b.title || b.id} — ${spec.label}`, value: typeof value === "string" ? value : spec.default ?? "" });
      }
      if (b.children) visit(b.children, depth + 1);
    }
  }
  visit(layout.containers, 0);
  return scope ? fields.filter(f => f.id === scope) : fields;
}

export function setupHtmlTab(store: Store, selectElement?: (id:string, inner:{field:string;path:string}|null)=>void) {
  const select = document.getElementById("html-field") as HTMLSelectElement;
  const source = document.getElementById("html-source") as HTMLTextAreaElement;
  const toolbar = document.getElementById("html-tools")!;
  const hint = document.getElementById("html-hint")!;
  const nodeSelect = document.getElementById("html-node") as HTMLSelectElement;
  let innerPath: string|null = null;
  let fields: HtmlField[] = [];
  let scope: string | null = null;
  const selected = () => fields[Number(select.value)];
  const keyOf = (f?: HtmlField) => f ? `${f.id}:${f.key}` : "";
  function refresh() {
    const previous = keyOf(selected());
    fields = htmlFields(store.layout, scope);
    select.replaceChildren(...fields.map((f, i) => Object.assign(document.createElement("option"), { value: String(i), textContent: f.label })));
    if (!fields.length) select.append(Object.assign(document.createElement("option"), { textContent: scope ? "This box has no editable HTML" : "No HTML boxes yet", value: "-1" }));
    select.value = String(Math.max(0, fields.findIndex(f => keyOf(f) === previous)));
    if (!fields.length) select.value = "-1";
    sync();
  }
  function sync() {
    const f = selected();
    select.disabled = source.disabled = !f;
    if (source.value !== (f?.value ?? "")) source.value = f?.value ?? "";
    hint.textContent = f ? (f.key === "extraHtml" ? "Additional HTML appears below the built-in box content. It is sanitized when you preview and save." : "HTML is sanitized in the preview and again when you save.") : scope ? "Select a box to edit its HTML. Stock boxes have a separate additional HTML field." : "Select a box to start writing HTML.";
    toolbar.querySelectorAll("button").forEach(b => b.disabled = !f);
    syncNodes();
  }
  function syncNodes() {
    const f=selected(), nodes=f ? flattenHtml(htmlTree(f.value) ?? []) : [];
    nodeSelect.replaceChildren(new Option("Whole field",""),...nodes.map(n=>new Option("  ".repeat(Math.min(8,n.path.split(".").length-1))+"<"+n.tag+">"+(n.attrs.id?" #"+n.attrs.id:""),n.path)));
    nodeSelect.disabled=!nodes.length; nodeSelect.value=innerPath ?? "";
  }
  nodeSelect.addEventListener("change",()=>{const f=selected(); if(f) {innerPath=nodeSelect.value||null; selectElement?.(f.id,innerPath===null?null:{field:f.key,path:innerPath});}});
  function write() {
    const f = selected();
    if (!f) return;
    store.update(layout => {
      const hit = findBox(layout.containers, f.id);
      if (hit) (hit.box.props ??= {})[f.key] = source.value;
    }, "html", `html-${f.id}-${f.key}`);
  }
  select.addEventListener("change", () => { innerPath=null; sync(); });
  source.addEventListener("input", write);
  for (const [label, open, close] of [["Bold", "<strong>", "</strong>"], ["Italic", "<em>", "</em>"], ["Heading", "<h2>", "</h2>"], ["Paragraph", "<p>", "</p>"], ["List", "<ul><li>", "</li></ul>"], ["Divider", "<hr>", ""], ["Details", "<details><summary>More</summary>", "</details>"]]) {
    const b = Object.assign(document.createElement("button"), { type: "button", textContent: label });
    b.addEventListener("click", () => {
      const start = source.selectionStart, end = source.selectionEnd;
      source.setRangeText(open + source.value.slice(start, end) + close, start, end, "end");
      source.focus(); write();
    });
    toolbar.append(b);
  }
  store.on((_layout, event) => { if (event === "html") { fields = htmlFields(store.layout, scope); innerPath=null; syncNodes(); } else refresh(); });
  refresh();
  return { selectBox(id: string | null, inner?: {field:string;path:string} | null) { scope = id; innerPath=inner?.path??null; refresh(); if (inner) { const i=fields.findIndex(f=>f.key===inner.field); if(i>=0) { select.value=String(i); sync(); const n=nodeAt(source.value,inner.path); if(n) { source.setSelectionRange(n.start,n.end); source.scrollTop=Math.max(0,source.value.slice(0,n.start).split("\n").length*21-60); } } } } };
}
