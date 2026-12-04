import { describe, expect, it } from "vitest";
import { htmlFields } from "../playground/html-tab.js";
import { renderProfileDocument } from "../src/render.js";
import { compileLayout } from "../src/compile.js";
import type { Layout } from "../src/model.js";

describe("HTML tab", () => {
  it("lists only registry-defined HTML fields, including group children", () => {
    const layout: Layout = {version:1,containers:[{id:"header",type:"header",props:{html:"no"}},{id:"group",type:"group",children:[{id:"custom",type:"box",props:{html:"<p>Hi</p>"}},{id:"about",type:"blurbs"}]}]};
    expect(htmlFields(layout).map(f=>[f.id,f.key])).toEqual([["header","extraHtml"],["group","extraHtml"],["custom","html"],["about","aboutMe"],["about","meet"]]);
    expect(htmlFields(layout,"about").map(f=>f.key)).toEqual(["aboutMe","meet"]);
    expect(htmlFields(layout,"header").map(f=>[f.key,f.value])).toEqual([["extraHtml",""]]);
  });
  it("adds an optional sanitized HTML region to stock boxes without replacing built-in content",async()=>{
    const layout:Layout={version:1,containers:[
      {id:"me",type:"header",props:{extraHtml:'<p id="note">Extra content</p><script>alert(1)</script><iframe src="https://evil.test"></iframe><img src="x" onerror="alert(1)"><div class="sc-extra-html">fake</div>'}},
      {id:"plain",type:"contact"},{id:"custom",type:"box",props:{html:"<p>Original</p>",extraHtml:"<p>Ignored</p>"}}
    ]};
    const c=await compileLayout(layout,{mediaOrigin:"https://content.test",hooks:{rehostAsset:async()=>null,checkLink:async()=>({ok:false,reason:"blocked"})},outbound:u=>u});
    const html=renderProfileDocument(c,{user:{name:"Writer"}},{mediaOrigin:"https://content.test"});
    expect(html).toContain('class="sc-extra-html extra-html"><p id="u-note">Extra content</p>');
    expect(html).toContain("Writer"); expect(html).not.toContain("Ignored"); expect(html).not.toContain("onerror="); expect(html).not.toContain("<iframe"); expect(html).not.toContain("<script");
    expect(html.match(/class="sc-extra-html extra-html"/g)).toHaveLength(1);
    expect(c.containers.find(b=>b.id==="plain")?.props.extraHtml).toBeUndefined();
  });
  it("the ordinary sanitizer continues to remove executable HTML", async () => {
    const layout: Layout = {version:1,containers:[{id:"custom",type:"box",props:{html:"<p>Safe</p><script>alert(1)</script><form action='https://evil.test'><input></form><img src='x' onerror='alert(1)'>"}}]};
    const compiled = await compileLayout(layout,{mediaOrigin:"https://content.test",hooks:{rehostAsset:async()=>null,checkLink:async()=>({ok:false,reason:"blocked"})},outbound:u=>u});
    const out=JSON.stringify(compiled); expect(out).toContain("Safe"); expect(out).not.toContain("<script"); expect(out).not.toContain("onerror="); expect(out).not.toContain("<form");
  });
});
