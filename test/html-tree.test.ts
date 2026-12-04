import { describe, expect, it } from "vitest";
import { htmlTree, flattenHtml, changeHtmlText, changeHtmlAttr, insertHtml, removeHtml, previewNodePath } from "../playground/html-tree.js";
import { changeInlineStyle } from "../playground/html-composer.js";
import { compileLayout } from "../src/compile.js";
import { Store } from "../playground/store.js";

describe("source-preserving nested HTML composer", () => {
  const source="<!--keep--><div class='outer'><h2 id='heading'>Hi &amp; bye</h2><p>Some <strong>bold</strong> words.</p><img src='media:me' alt='Photo'></div>";
  it("maps nested elements and leaves mixed content protected",()=>{
    const nodes=flattenHtml(htmlTree(source)!);
    expect(nodes.map(n=>[n.path,n.tag])).toEqual([["0","div"],["0.0","h2"],["0.1","p"],["0.1.0","strong"],["0.2","img"]]);
    expect(nodes[1].text).toBe("Hi & bye"); expect(nodes[2].text).toBeNull();
    expect(changeHtmlText(source,"0.1","no")).toBeNull();
    expect(changeHtmlText(source,"0.0","<script>&")).toBe(source.replace("Hi &amp; bye","&lt;script&gt;&amp;"));
  });
  it("edits only the chosen attribute and preserves unrelated formatting",()=>{
    expect(changeHtmlAttr(source,"0.2","alt",'A "photo"')).toBe(source.replace("alt='Photo'",'alt="A &quot;photo&quot;"'));
    expect(changeHtmlAttr(source,"0.0","onclick","alert(1)")).toBeNull();
    expect(changeHtmlAttr("<p id='one' ID='two'>x</p>","0","id","new")).toBeNull();
  });
  it("preserves unsupported, malformed, and oversized source",()=>{
    for(const html of ["<script>alert(1)</script><p>Hi</p>","<p>unclosed","<div><p>unclosed</div>","<p>"+"x".repeat(65536)+"</p>"]){
      expect(htmlTree(html)).toBeNull(); expect(insertHtml(html,null,0)).toBeNull();
    }
  });
  it("inserts and deletes exact element spans",()=>{
    expect(insertHtml(source,"0.0",1)).toBe(source.replace("</h2>","</h2><p>Write something</p>"));
    expect(insertHtml(source,"0",1,"inside")).toBe(source.replace("</div>","<p>Write something</p></div>"));
    expect(removeHtml(source,"0.1.0")).toBe(source.replace("<strong>bold</strong>",""));
  });
  it("edits inline CSS without replacing other declarations and rejects injection",()=>{
    const html="<p class='kept' style='color:red; padding:4px'>Hello</p>";
    const next=changeInlineStyle(html,"0","color","blue")!;
    expect(next).toContain("color: blue; padding:4px"); expect(next).toContain("class='kept'");
    expect(changeInlineStyle(html,"0","color","red; position:fixed")).toBeNull();
    expect(changeInlineStyle("<p style='color:rgb('>Hi</p>","0","color","blue")).toBeNull();
  });
  it("maps only structurally equivalent preview trees",()=>{
    const element=(localName:string,children:unknown[]=[])=>({localName,children}) as unknown as Element;
    const h=element("h2"), p=element("p"), root=element("root",[h,p]);
    const tree=htmlTree("<h2>Title</h2><p>Other</p>")!;
    expect(previewNodePath(tree,root,p)).toBe("1");
    expect(previewNodePath(tree,element("root",[p]),p)).toBeNull();
  });
  it("uses the same undo and compiler safety boundary",async()=>{
    const store=new Store({version:1,containers:[{id:"custom",type:"box",props:{html:"<p>Hello</p>"}}]});
    const next=changeHtmlAttr("<p>Hello</p>","0","style","background-image: url(javascript:alert(1)); color: red")!;
    store.update(l=>{l.containers[0].props!.html=next},"inspector");
    const compiled=await compileLayout(store.layout,{mediaOrigin:"https://content.test",hooks:{rehostAsset:async()=>null,checkLink:async()=>({ok:false,reason:"blocked"})},outbound:u=>u});
    expect(JSON.stringify(compiled)).not.toContain("javascript:");
    store.undo(); expect(store.layout.containers[0].props!.html).toBe("<p>Hello</p>");
  });
});
