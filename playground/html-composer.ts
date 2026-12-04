import type { Editor } from "./editor.js";
import { htmlFields } from "./html-tab.js";
import { htmlTree, flattenHtml, nodeAt, changeHtmlText, changeHtmlAttr, insertHtml, removeHtml, HTML_STARTERS, editTextRun, moveHtml, portableSnippet, insertSnippet } from "./html-tree.js";
import { readVisualCss, updateVisualCss } from "./css-bridge.js";
import type { ContainerInstance, Layout } from "../src/model.js";
import { findBox, type Store } from "./store.js";

export type ComposerEvent = "open"|"edit-start"|"edit-applied"|"edit-blocked"|"component-saved"|"component-inserted"|"reorder";
const styles = [["Text color","color"],["Background","background-color"],["Gradient / background image","background-image"],["Font family","font-family"],["Font size","font-size"],["Weight","font-weight"],["Font style","font-style"],["Decoration","text-decoration"],["Line height","line-height"],["Letter spacing","letter-spacing"],["Alignment","text-align"],["Padding","padding"],["Padding top","padding-top"],["Padding right","padding-right"],["Padding bottom","padding-bottom"],["Padding left","padding-left"],["Margin","margin"],["Margin top","margin-top"],["Margin right","margin-right"],["Margin bottom","margin-bottom"],["Margin left","margin-left"],["Border","border"],["Corner radius","border-radius"],["Opacity","opacity"],["Shadow","box-shadow"]] as const;
const wrapStyle = (value:string):Layout => ({version:1,containers:[{id:"element",type:"box"}],css:"#element {"+value+"}"});
const t = {box:"element"} as const;
export function changeInlineStyle(source:string,path:string,property:string,value:string):string|null {
  const node=nodeAt(source,path); if(!node)return null;
  const style=node.attrs.style ?? "";
  if(/[{}]/.test(style))return null;
  const layout=wrapStyle(style);
  if(!updateVisualCss(layout,t,property,value.trim()||null))return null;
  return changeHtmlAttr(source,path,"style",layout.css!.slice("#element {".length,-1).trim());
}
function btn(label:string,fn:()=>void):HTMLButtonElement {
  const b=document.createElement("button"); b.type="button"; b.textContent=label; b.addEventListener("click",fn); return b;
}
function label(text:string,control:HTMLElement):HTMLElement {
  const row=document.createElement("label"); row.className="field"; row.append(text,control); return row;
}
function message(text:string):HTMLElement { const p=document.createElement("p"); p.className="insp-note"; p.textContent=text; return p; }
function field(text:string,value:string,apply:(v:string)=>void,multi=false):HTMLElement {
  const input=document.createElement(multi?"textarea":"input");
  input.value=value; input.addEventListener("change",()=>apply(input.value)); return label(text,input);
}
export function setupHtmlComposer(store:Store,editor:Editor,options:{storageKey?:()=>string|null;event?:(event:ComposerEvent)=>void}={}) {
  const event=(e:ComposerEvent)=>options.event?.(e);
  const libraryKey=()=>options.storageKey ? options.storageKey() : "ourspace.playground.html-components";
  function readLibrary():{name:string;html:string}[]{try{const key=libraryKey(); if(!key)return []; const items:unknown=JSON.parse(localStorage.getItem(key)??"[]");return Array.isArray(items)?items.filter(x=>x&&typeof x.name==="string"&&typeof x.html==="string"&&htmlTree(x.html)).slice(0,30):[];}catch{return [];}}
  function writeLibrary(items:{name:string;html:string}[]):boolean{try{const key=libraryKey();if(!key)return false;localStorage.setItem(key,JSON.stringify(items));return true;}catch{return false;}}
  editor.onHtmlContentOpen=()=>event("open");
  const lastField=new Map<string,string>();
  let dragging:number|null=null;
  let moving:{box:string;field:string;source:string;path:string}|null=null;
  editor.contentInspector=(box:ContainerInstance)=>{
    const fields=htmlFields(store.layout,box.id);
    if(!fields.length)return null;
    const selected=editor.selectedHtml;
    const current=fields.find(f=>f.key===(selected?.field ?? lastField.get(box.id))) ?? fields[0];
    lastField.set(box.id,current.key);
    const section=document.createElement("section"); section.className="html-composer insp-section";
    const title=document.createElement("h3"); title.textContent="HTML content";
    const top=document.createElement("div"); top.className="insp-actions";
    top.append(btn("Edit source",()=>{ document.getElementById("tab-html")?.click(); const picker=document.getElementById("html-field") as HTMLSelectElement; if(!selected) { picker.value=String(fields.findIndex(f=>f.key===current.key)); picker.dispatchEvent(new Event("change")); } }),btn("Select box",()=>editor.select(box.id)));
    section.append(title,top);
    if(current.key==="extraHtml")section.append(message("Add your own HTML below the box’s built-in content. Its original controls and information stay intact."));
    const select=document.createElement("select");
    for(const f of fields)select.add(new Option(f.label,f.key));
    select.value=current.key;
    select.addEventListener("change",()=>{lastField.set(box.id,select.value);editor.select(box.id,null,true);});
    if(fields.length>1)section.append(label("Content field",select));
    const tree=htmlTree(current.value), nodes=tree?flattenHtml(tree):[];
    const path=selected?.field===current.key?selected.path:null;
    const node=nodes.find(n=>n.path===path);
    const feedback=message(""); feedback.setAttribute("role","status");
    const commit=(next:string|null,keep=true)=>{
      if(next===current.value)return;
      event("edit-start");
      if(next===null){event("edit-blocked");feedback.textContent="This edit would change unsupported or malformed HTML. Use source mode instead.";return;}
      const latest=htmlFields(store.layout,box.id).find(f=>f.key===current.key);
      if(latest?.value!==current.value){event("edit-blocked");feedback.textContent="Content changed. Select the element again.";return;}
      store.update(l=>{ const hit=findBox(l.containers,box.id); if(hit)(hit.box.props??={})[current.key]=next; },"inspector");
      event("edit-applied");
      editor.select(box.id,keep && path && nodeAt(next,path)?{field:current.key,path}:null,true);
    };
    if(!tree){section.append(message("This markup cannot be mapped safely into visual controls. Its source is preserved."),feedback);return section;}
    const treeView=document.createElement("div"); treeView.className="html-tree";
    treeView.setAttribute("aria-label","HTML element hierarchy");
    const root=btn("Content root",()=>editor.select(box.id,null,true)); root.setAttribute("aria-pressed",String(!node)); treeView.append(root);
    function drop(target:HTMLElement,p:string|null,inside=false){
      target.addEventListener("dragover",e=>{if(dragging!==null || (moving && p!==null)){e.preventDefault();if(e.dataTransfer)e.dataTransfer.dropEffect=moving?"move":"copy";}});
      target.addEventListener("drop",e=>{if(moving && p!==null){e.preventDefault();e.stopPropagation();const m=moving;moving=null;if(m.box===box.id&&m.field===current.key&&m.source===current.value){const next=moveHtml(current.value,m.path,p,"after");if(next!==null&&next!==current.value)event("reorder");commit(next,false);}return;} if(dragging===null)return;e.preventDefault();e.stopPropagation();const i=dragging;dragging=null;commit(insertHtml(current.value,p,i,inside?"inside":"after"),false);});
    }
    drop(root,null);
    for(const n of nodes){
      const b=btn("<"+n.tag+">"+(n.attrs.id?" #"+n.attrs.id:"")+(n.text?.trim()?" - "+n.text.trim().slice(0,35):""),()=>editor.select(box.id,{field:current.key,path:n.path}));
      b.style.paddingInlineStart=(10+Math.min(12,n.path.split(".").length-1)*12)+"px";
      b.setAttribute("aria-pressed",String(n.path===node?.path));
      b.draggable=true;
      b.addEventListener("dragstart",e=>{if(!e.dataTransfer)return;moving={box:box.id,field:current.key,source:current.value,path:n.path};e.dataTransfer.effectAllowed="move";e.dataTransfer.setData("application/x-ourspace-html-move",n.path);});
      b.addEventListener("dragend",()=>{moving=null;});
      drop(b,n.path); treeView.append(b);
    }
    section.append(message("Choose a nested element or click it in the preview. Drag a tree row after another sibling, or use Move up/down. Alt-click selects its box."),treeView);
    if(node){
      const n=node;
      const head=document.createElement("h4"); head.textContent="Selected: <"+n.tag+">"; section.append(head);
      const siblings=nodes.filter(x=>x.path.split(".").slice(0,-1).join(".")===n.path.split(".").slice(0,-1).join("."));
      const at=siblings.indexOf(n), moves=document.createElement("div");moves.className="insp-actions";
      for(const [name,index,where] of [["Move up",at-1,"before"],["Move down",at+1,"after"]] as const){
        const b=btn(name,()=>{const dest=siblings[index];if(dest){const next=moveHtml(current.value,n.path,dest.path,where);if(next!==null&&next!==current.value)event("reorder");commit(next,false);}});b.disabled=!siblings[index];moves.append(b);
      }
      section.append(moves);
      if(n.runs.length){
        for(const [i,run] of n.runs.entries()){
          const input=document.createElement("textarea");input.value=run.text;
          const row=label(n.runs.length===1?"Text":"Text segment "+(i+1),input);section.append(row);
          input.addEventListener("change",()=>commit(n.text!==null?changeHtmlText(current.value,n.path,input.value):editTextRun(current.value,n.path,i,input.value)));
          const tools=document.createElement("div");tools.className="insp-actions rich-tools";
          for(const [name,tag] of [["Bold","strong"],["Italic","em"],["Underline","u"],["Strike","s"],["Code","code"],["Highlight","mark"]]){
            const b=btn(name,()=>{const start=input.selectionStart,end=input.selectionEnd;if(start===end){feedback.textContent="Select text in this segment first.";return;}commit(editTextRun(current.value,n.path,i,input.value,{tag,start,end}));});
            b.addEventListener("pointerdown",e=>e.preventDefault());tools.append(b);
          }
          section.append(tools);
        }
      }else if(n.text!==null)section.append(field("Text",n.text,v=>commit(changeHtmlText(current.value,n.path,v)),true));
      else if(n.children.length)section.append(message("Select a child to edit its text."));
      const save=btn("Save to My HTML components",()=>{
        const snippet=portableSnippet(current.value,n.path);if(!snippet){feedback.textContent="This element could not be saved safely.";return;}
        const name=prompt("Name this reusable HTML component",n.attrs.id||n.tag)?.trim().slice(0,60);if(!name)return;
        const items=readLibrary();if(items.length>=30){feedback.textContent="Your component library is full (30). Remove one first.";return;}
        if(writeLibrary([...items,{name,html:snippet}])){event("component-saved");editor.select(box.id,{field:current.key,path:n.path},true);}else feedback.textContent="Browser storage unavailable.";
      });section.append(save);
      for(const key of ["id","class","title",...(n.tag==="a"?["href"]:n.tag==="img"?["src","alt","width","height"]:[])])
        section.append(field(key==="id"?"ID (CSS selector)":key,n.attrs[key]??"",v=>commit(changeHtmlAttr(current.value,n.path,key,v))));
      const details=document.createElement("details"); details.className="design-toolbox";
      const summary=document.createElement("summary"); summary.textContent="Element styles"; details.append(summary);
      const css=readVisualCss(wrapStyle(n.attrs.style??""),t);
      if(css.editable && !/[{}]/.test(n.attrs.style??"")){
        for(const [name,prop] of styles)details.append(field(name,css.values[prop]??"",v=>commit(changeInlineStyle(current.value,n.path,prop,v))));
      }else details.append(message("Complex or incomplete inline CSS: edit it in source mode."));
      const computed=editor.computedHtmlStyle();if(computed){const info=document.createElement("details");const sum=document.createElement("summary");sum.textContent="Rendered values (read only)";info.append(sum);for(const [key,value] of Object.entries(computed))info.append(message(key+": "+value));details.append(info);}
      section.append(details);
      const remove=btn("Remove element",()=>commit(removeHtml(current.value,n.path),false)); remove.className="danger"; section.append(remove);
    }
    const palette=document.createElement("details"); palette.className="design-toolbox"; palette.open=!nodes.length;
    const summary=document.createElement("summary"); summary.textContent="Add HTML element"; palette.append(summary);
    const grid=document.createElement("div"); grid.className="palette";
    const place=document.createElement("select"); place.add(new Option(node?"After selected element":"At end of content","after"));
    if(node && ["div","blockquote","details","li","td","th","figure"].includes(node.tag)) place.add(new Option("Inside selected element","inside"));
    palette.append(label("Insert position",place),message("Click a starter to insert it, or drag it onto a tree row to insert after that element."));
    HTML_STARTERS.forEach(([name],i)=>{
      const b=btn(name,()=>commit(insertHtml(current.value,node?.path??null,i,place.value==="inside"?"inside":"after"),false));b.draggable=true;
      b.addEventListener("dragstart",e=>{if(!e.dataTransfer)return;dragging=i;e.dataTransfer.effectAllowed="copy";e.dataTransfer.setData("application/x-ourspace-html-starter",String(i));});
      b.addEventListener("dragend",()=>{dragging=null;}); grid.append(b);
    });
    palette.append(grid);section.append(palette);
    const library=document.createElement("details");library.className="design-toolbox";const ls=document.createElement("summary");ls.textContent="My HTML components (this browser)";library.append(ls);
    const items=readLibrary();if(!items.length)library.append(message("Save a selected element to reuse its markup and inline styles."));
    for(const [i,item] of items.entries()){const row=document.createElement("div");row.className="insp-actions";row.append(btn(item.name,()=>{const next=insertSnippet(current.value,node?.path??null,item.html,place.value==="inside"?"inside":"after");if(next!==null)event("component-inserted");commit(next,false);}),btn("Remove",()=>{if(writeLibrary(items.filter((_,j)=>i!==j)))editor.select(box.id,selected,true);}));library.append(row);}
    section.append(library,feedback);
    return section;
  };
}
