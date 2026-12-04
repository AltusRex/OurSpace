import { parseDocument, DomUtils } from "htmlparser2";

// A deliberately narrower visual subset than the sanitizer. Unsupported/malformed
// source remains editable as source; nothing is silently converted or mounted.
const TAGS = new Set("a abbr b big blockquote br caption center code dd del details div dl dt em figcaption figure font h1 h2 h3 h4 h5 h6 hr i img ins kbd li mark marquee ol p pre q s small span strike strong sub summary sup table tbody td tfoot th thead tr tt u ul".split(" "));
const VOID = new Set(["br", "hr", "img"]);
export const HTML_STARTERS = [
  ["Heading", "<h2>Heading</h2>"], ["Paragraph", "<p>Write something</p>"],
  ["Image", '<img src="media:me" alt="Photo">'], ["Link", '<a href="https://example.org/">Link</a>'],
  ["List", "<ul><li>List item</li></ul>"], ["Details", "<details><summary>More</summary><p>Details</p></details>"],
  ["Table", "<table><tbody><tr><th>Heading</th><th>Heading</th></tr><tr><td>Value</td><td>Value</td></tr></tbody></table>"],
  ["Divider", "<hr>"], ["Group", "<div><p>Content</p></div>"],
] as const;
export interface HtmlNode {
  tag: string; path: string; start: number; end: number; openEnd: number; closeStart: number;
  attrs: Record<string,string>; text: string | null; children: HtmlNode[];
}
const escape = (s: string) => s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
export function htmlTree(source: string): HtmlNode[] | null {
  if (new TextEncoder().encode(source).length > 64 * 1024) return null;
  const doc = parseDocument(source, { withStartIndices: true, withEndIndices: true });
  let count = 0, bad = false;
  function visit(children: typeof doc.children, prefix: string, depth: number): HtmlNode[] {
    const out: HtmlNode[] = [];
    if (depth > 24) { bad = true; return out; }
    for (const el of children) {
      if (el.type !== "tag" && el.type !== "script" && el.type !== "style") continue;
      if (++count > 500 || !TAGS.has(el.name) || el.startIndex == null || el.endIndex == null) { bad = true; continue; }
      const start=el.startIndex, end=el.endIndex+1;
      const opening=source.slice(start,end).match(/^<[a-z][\w-]*(?:[^>"']|"[^"]*"|'[^']*')*>/i);
      const closing=VOID.has(el.name) ? null : source.slice(start,end).match(new RegExp("</"+el.name+"\\s*>$","i"));
      if (!opening || (!VOID.has(el.name) && !closing)) { bad=true; continue; }
      const openEnd=start+opening[0].length, closeStart=closing ? end-closing[0].length : end;
      if (openEnd > closeStart) { bad=true; continue; }
      const path=prefix+out.length;
      const nested=visit(el.children,path+".",depth+1);
      if (nested.some(n=>n.start<openEnd || n.end>closeStart)) bad=true;
      const text=el.children.every(n=>n.type==="text") && !VOID.has(el.name) ? DomUtils.textContent(el) : null;
      out.push({tag:el.name,path,start,end,openEnd,closeStart,attrs:{...el.attribs},text,children:nested});
    }
    return out;
  }
  const result=visit(doc.children,"",0);
  return bad ? null : result;
}
export function flattenHtml(nodes: HtmlNode[]): HtmlNode[] { return nodes.flatMap(n=>[n,...flattenHtml(n.children)]); }
export function nodeAt(source: string,path: string): HtmlNode | undefined { return flattenHtml(htmlTree(source) ?? []).find(n=>n.path===path); }
export function changeHtmlText(source:string,path:string,value:string): string | null {
  const n=nodeAt(source,path); if (!n || n.text===null) return null;
  return source.slice(0,n.openEnd)+escape(value)+source.slice(n.closeStart);
}
const COMMON_ATTRS = new Set(["id","class","title","style"]);
export function changeHtmlAttr(source:string,path:string,key:string,value:string): string | null {
  const n=nodeAt(source,path);
  if (!n || !(COMMON_ATTRS.has(key) || (n.tag==="a" && key==="href") || (n.tag==="img" && ["src","alt","width","height"].includes(key)))) return null;
  // Change only the named token, retaining all unrelated attributes and their formatting.
  const opening=source.slice(n.start,n.openEnd), tag=opening.match(/^<[\w-]+/i);
  if (!tag) return null;
  const pattern=/\s+([^\s=/>]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/gy;
  pattern.lastIndex=tag[0].length;
  const matches: {start:number;end:number}[]=[];
  let m:RegExpExecArray|null, tail=pattern.lastIndex;
  while ((m=pattern.exec(opening))) { tail=pattern.lastIndex; if(m[1].toLowerCase()===key) matches.push({start:m.index,end:tail}); }
  if (!/^\s*\/?>$/.test(opening.slice(tail)) || matches.length>1) return null;
  const replacement=value ? " "+key+'="'+escape(value)+'"' : "";
  const match=matches[0];
  const updated=match ? opening.slice(0,match.start)+replacement+opening.slice(match.end) : opening.slice(0,tail)+replacement+opening.slice(tail);
  return source.slice(0,n.start)+updated+source.slice(n.openEnd);
}
export function insertHtml(source:string,path:string|null,index:number,where:"after"|"inside"="after"): string|null {
  const snippet=HTML_STARTERS[index]?.[1]; if(!snippet || !htmlTree(source)) return null;
  const n=path===null?null:nodeAt(source,path);
  if(path!==null && !n) return null;
  if(n && where==="inside" && !["div","blockquote","details","li","td","th","figure"].includes(n.tag)) return null;
  const at=n?(where==="inside"?n.closeStart:n.end):source.length;
  const next=source.slice(0,at)+snippet+source.slice(at);
  return htmlTree(next) ? next : null;
}
export function removeHtml(source:string,path:string):string|null {
  const n=nodeAt(source,path); if(!n)return null;
  return source.slice(0,n.start)+source.slice(n.end);
}
/** DOM comparison is read-only and fails closed if sanitizer/browser changed element structure. */
export function previewNodePath(nodes:HtmlNode[], root:Element, target:Element): string|null {
  let found:string|null=null;
  function compare(list:HtmlNode[], parent:Element):boolean {
    if(list.length!==parent.children.length)return false;
    return list.every((n,i)=>{
      const e=parent.children[i];
      if(e.localName!==n.tag)return false;
      if(e===target)found=n.path;
      return compare(n.children,e);
    });
  }
  return compare(nodes,root)?found:null;
}
export function previewElement(nodes: HtmlNode[],root: Element,path:string): Element|null {
  let el:Element=root;
  for(const part of path.split(".")){ const next=el.children[Number(part)]; if(!next)return null; el=next; }
  return previewNodePath(nodes,root,el)===path?el:null;
}
