import { describe, expect, it } from "vitest";
import { htmlFields } from "../playground/html-tab.js";
import { compileLayout } from "../src/compile.js";
import type { Layout } from "../src/model.js";

describe("HTML tab", () => {
  it("lists only registry-defined HTML fields, including group children", () => {
    const layout: Layout = {version:1,containers:[{id:"header",type:"header",props:{html:"no"}},{id:"group",type:"group",children:[{id:"custom",type:"box",props:{html:"<p>Hi</p>"}},{id:"about",type:"blurbs"}]}]};
    expect(htmlFields(layout).map(f=>[f.id,f.key])).toEqual([["custom","html"],["about","aboutMe"],["about","meet"]]);
    expect(htmlFields(layout,"about").map(f=>f.key)).toEqual(["aboutMe","meet"]);
    expect(htmlFields(layout,"header")).toEqual([]);
  });
  it("the ordinary sanitizer continues to remove executable HTML", async () => {
    const layout: Layout = {version:1,containers:[{id:"custom",type:"box",props:{html:"<p>Safe</p><script>alert(1)</script><form action='https://evil.test'><input></form><img src='x' onerror='alert(1)'>"}}]};
    const compiled = await compileLayout(layout,{mediaOrigin:"https://content.test",hooks:{rehostAsset:async()=>null,checkLink:async()=>({ok:false,reason:"blocked"})},outbound:u=>u});
    const out=JSON.stringify(compiled); expect(out).toContain("Safe"); expect(out).not.toContain("<script"); expect(out).not.toContain("onerror="); expect(out).not.toContain("<form");
  });
});
