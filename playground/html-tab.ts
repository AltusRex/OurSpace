/** A source editor for the existing HTML-capable box fields, not arbitrary profile document HTML. */
import { CONTAINER_TYPES } from "../src/containers.js";
import type { ContainerInstance, Layout } from "../src/model.js";
import { findBox, type Store } from "./store.js";

interface HtmlField { id: string; key: string; label: string; value: string }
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

export function setupHtmlTab(store: Store) {
  const select = document.getElementById("html-field") as HTMLSelectElement;
  const source = document.getElementById("html-source") as HTMLTextAreaElement;
  const toolbar = document.getElementById("html-tools")!;
  const hint = document.getElementById("html-hint")!;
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
    hint.textContent = f ? "HTML is sanitized in the preview and again when you save." : scope ? "This stock box has structured settings, not editable HTML. Use CSS, Boxes or Design." : "Add a Custom box or Blurbs in Design to start writing HTML.";
    toolbar.querySelectorAll("button").forEach(b => b.disabled = !f);
  }
  function write() {
    const f = selected();
    if (!f) return;
    store.update(layout => {
      const hit = findBox(layout.containers, f.id);
      if (hit) (hit.box.props ??= {})[f.key] = source.value;
    }, "html", `html-${f.id}-${f.key}`);
  }
  select.addEventListener("change", sync);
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
  store.on((_layout, event) => { if (event === "html") { fields = htmlFields(store.layout, scope); } else refresh(); });
  refresh();
  return { selectBox(id: string | null) { scope = id; refresh(); } };
}
