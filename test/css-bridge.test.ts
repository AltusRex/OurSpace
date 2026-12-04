import { describe, expect, it } from "vitest";
import { directCssRange, readVisualCss, updateVisualCss, renameDirectCss, duplicateDirectCss, snapshotBoxStyles } from "../playground/css-bridge.js";
import { STYLE_MODIFIERS } from "../playground/editor.js";
import { Store } from "../playground/store.js";
import { compileLayout } from "../src/compile.js";
import type { Layout } from "../src/model.js";

const target = { box: "about" } as const;
const make = (source = ""): Layout => ({ version: 1, containers: [{ id: "about", type: "box", props: { html: "<p>Hello</p>" }, style: { color: "black", padding: "4px" } }], css: source, theme: { bg: "#ffffff" } });

describe("visual CSS bridge", () => {
  it("reads the authored direct rule with precedence and retains legacy fallback", () => {
    const layout = make("#about { color: purple; font-size: 1.2rem; }\n#about { color: red !important; }\n#about { color: blue; }\n#about:hover { color: orange; }\n@media(max-width: 640px) { #about { color: green; } }");
    const result = readVisualCss(layout,target);
    expect(result.values).toMatchObject({ color: "red", "font-size": "1.2rem", padding: "4px" });
    expect(result.direct.has("padding")).toBe(false); expect(result.complex).toBe(true);
  });
  it("updates only the effective declaration, preserving other rules and comments byte-for-byte", () => {
    const layout = make("/* untouched */\n#about { color: red !important; padding: 2px; }\n#about:hover { color: blue }\n@media(max-width: 600px){#about{color:green}}\n#other, #about { color: gold; }");
    const before = layout.css!;
    expect(updateVisualCss(layout,target,"color","#ab12cd")).toBe(true);
    expect(layout.css).toBe(before.replace("color: red !important", "color: #ab12cd !important"));
    expect(layout.containers[0].style).toEqual({padding:"4px"});
    expect(readVisualCss(layout,target).values.color).toBe("#ab12cd");
  });
  it("adds a direct rule to source and reset removes only the selected property's direct declarations", () => {
    const layout = make("#about:hover {color:red}\n#other {color:lime}");
    expect(updateVisualCss(layout,target,"color","rebeccapurple")).toBe(true);
    expect(layout.css).toContain("#about {\n  color: rebeccapurple;");
    expect(updateVisualCss(layout,target,"font-size","18px")).toBe(true);
    expect(layout.css).toContain("font-size: 18px;");
    expect(updateVisualCss(layout,target,"color",null)).toBe(true);
    expect(layout.css).toContain("#about:hover {color:red}"); expect(layout.css).not.toContain("rebeccapurple");
    expect(readVisualCss(layout,target).values.color).toBeUndefined(); expect(layout.containers[0].style?.padding).toBe("4px");
  });
  it("synchronizes page theme variables from root aliases without rewriting unrelated root properties", () => {
    const layout = make("body { --bg: #ffeeaa; color: navy; }");
    expect(readVisualCss(layout,{page:true}).values["--bg"]).toBe("#ffeeaa");
    expect(updateVisualCss(layout,{page:true},"--bg","#aabbcc")).toBe(true);
    expect(layout.css).toBe("body { --bg: #aabbcc; color: navy; }"); expect(layout.theme?.bg).toBeUndefined();
  });
  it("does not rewrite malformed source or permit a value to insert more declarations", () => {
    for (const source of ["#about { color:", "/* incomplete", "#about { color: rgb(1, 2, 3; }"]) {
      const layout = make(source); expect(readVisualCss(layout,target).editable).toBe(false); expect(updateVisualCss(layout,target,"color","blue")).toBe(false); expect(layout.css).toBe(source);
    }
    const layout = make("#about { color: red; }");
    expect(updateVisualCss(layout,target,"color","red; padding: 100px")).toBe(false);
    expect(updateVisualCss(layout,target,"position","fixed")).toBe(false);
    expect(layout.css).toBe("#about { color: red; }");
  });
  it("remains undoable and sends generated CSS through the ordinary compiler", async () => {
    const original = make("#about { color: purple; }"); const store = new Store(original);
    store.update(draft => {expect(updateVisualCss(draft,target,"font-weight","700")).toBe(true)},"inspector");
    const compiled = await compileLayout(store.layout,{mediaOrigin:"https://content.test",hooks:{rehostAsset:async()=>null,checkLink:async()=>({ok:false,reason:"blocked"})},outbound:u=>u});
    expect(compiled.css).toContain("#u-about"); expect(compiled.css).toContain("font-weight:700");
    store.undo(); expect(store.layout.css).toBe(original.css); store.redo(); expect(store.layout.css).toContain("font-weight: 700");
  });
  it("keeps direct styles when renaming, duplicating and saving reusable boxes", () => {
    const source = "#about {color: purple; padding: 12px !important}\n#about:hover {color:red}";
    expect(renameDirectCss(source,"about","new-name")).toBe("#new-name {color: purple; padding: 12px !important}\n#about:hover {color:red}");
    expect(duplicateDirectCss(source,new Map([["about","copy"]]))).toBe(source+"\n#copy {color: purple; padding: 12px !important}\n");
    const layout=make(source); const copy=snapshotBoxStyles(layout,layout.containers[0]);
    expect(copy?.style).toEqual({color:"purple",padding:"12px !important"}); expect(layout.containers[0].style).toEqual({color:"black",padding:"4px"});
  });
  it("keeps complex CSS untouched and still blocks unsafe values on compilation", async () => {
    const layout=make("#about{color:red}");
    expect(updateVisualCss(layout,target,"background-image","url(javascript:alert(1))")).toBe(false); // malformed URL token
    expect(updateVisualCss(layout,target,"background-image",'url("javascript:alert(1)")')).toBe(true);
    expect(updateVisualCss(layout,{page:true},"--bg","pink")).toBe(true);
    const compiled=await compileLayout(layout,{mediaOrigin:"https://content.test",hooks:{rehostAsset:async()=>null,checkLink:async()=>({ok:false,reason:"blocked"})},outbound:u=>u});
    expect(compiled.css).not.toContain("javascript:"); expect(compiled.css).toContain("--bg:pink");
  });
});

describe("source navigation", () => {
  it("locates the selected direct rule without rewriting the document", () => {
    const source = "/* #about {} */\n#about:hover {color:red}\n#about { color: blue; }\n#other {color:green}";
    const range = directCssRange(source, {box:"about"});
    expect(range && source.slice(range.start, range.end)).toBe("#about { color: blue; }");
    expect(directCssRange(source, {box:"missing"})).toBeNull();
    expect(directCssRange("#about { color:", {box:"about"})).toBeNull();
  });
});

it("stock modifiers are ordinary authored CSS and remain undoable", () => {
  const store = new Store(make());
  for (const modifier of STYLE_MODIFIERS) {
    const next = structuredClone(store.layout);
    expect(updateVisualCss(next, target, modifier.property, modifier.value)).toBe(true);
    store.set(next, "design");
    expect(readVisualCss(store.layout, target).direct.has(modifier.property)).toBe(true);
  }
  for (const _ of STYLE_MODIFIERS) store.undo();
  expect(store.layout.css).toBe("");
});
