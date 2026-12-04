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
  attrs: Record<string,string>; text: string | null; children: HtmlNode[]; runs: {start:number;end:number;text:string}[];
}
const escape = (s: string) => s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
export function htmlTree(source: string): HtmlNode[] | null {
  if (new TextEncoder().encode(source).length > 64 * 1024) return null;
  const doc = parseDocument(source, { withStartIndices: true, withEndIndices: true });
  let count = 0, bad = false;
  function visit(children: typeof doc.children, prefix: string, depth: number, from: number, to: number): HtmlNode[] {
    const out: HtmlNode[] = [];
    if (depth > 24) { bad = true; return out; }
    // Every byte must belong to a parsed node. The parser silently drops stray end tags
    // ("</div>"), which would otherwise let a snippet close its parent once mounted.
    let at = from;
    for (const n of children) { if (n.startIndex !== at || n.endIndex == null) { bad = true; break; } at = n.endIndex + 1; }
    if (at !== to) bad = true;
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
      const nested=visit(el.children,path+".",depth+1,openEnd,closeStart);
      if (nested.some(n=>n.start<openEnd || n.end>closeStart)) bad=true;
      const text=el.children.every(n=>n.type==="text") && !VOID.has(el.name) ? DomUtils.textContent(el) : null;
      const runs=el.children.flatMap(n=>n.type==="text" && n.startIndex!=null && n.endIndex!=null && n.startIndex>=openEnd && n.endIndex<closeStart ? [{start:n.startIndex,end:n.endIndex+1,text:n.data}] : []);
      out.push({tag:el.name,path,start,end,openEnd,closeStart,attrs:{...el.attribs},text,children:nested,runs});
    }
    return out;
  }
  const result=visit(doc.children,"",0,0,source.length);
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
  return insertSnippet(source,path,HTML_STARTERS[index]?.[1]??"",where);
}
export function insertSnippet(source:string,path:string|null,snippet:string,where:"after"|"inside"="after"): string|null {
  if(!snippet || !htmlTree(source) || !htmlTree(snippet)) return null;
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

/** Edit a direct text run, leaving sibling formatting and comments byte-for-byte. */
export function editTextRun(source:string,path:string,index:number,value:string,format?:{tag:string;start:number;end:number}):string|null {
  const run=nodeAt(source,path)?.runs[index];
  if(!run)return null;
  let text=escape(value);
  if(format){
    if(!["strong","em","u","s","code","mark"].includes(format.tag) || format.start<0 || format.end>value.length || format.start>=format.end)return null;
    text=escape(value.slice(0,format.start))+"<"+format.tag+">"+escape(value.slice(format.start,format.end))+"</"+format.tag+">"+escape(value.slice(format.end));
  }
  const next=source.slice(0,run.start)+text+source.slice(run.end);
  return htmlTree(next)?next:null;
}
/** Reorder sibling elements by source ranges; leave intervening text/comments untouched. */
export function moveHtml(source:string,from:string,to:string,where:"before"|"after"):string|null {
  const tree=htmlTree(source); if(!tree || from===to || from.split(".").slice(0,-1).join(".")!==to.split(".").slice(0,-1).join("."))return null;
  const nodes=flattenHtml(tree), a=nodes.find(n=>n.path===from), b=nodes.find(n=>n.path===to);
  if(!a||!b)return null;
  const at=where==="before"?b.start:b.end, snippet=source.slice(a.start,a.end);
  const rest=source.slice(0,a.start)+source.slice(a.end), dest=at>a.start?at-(a.end-a.start):at;
  const next=rest.slice(0,dest)+snippet+rest.slice(dest), parsed=htmlTree(next);
  if(!parsed || flattenHtml(parsed).length!==nodes.length)return null;
  return next;
}
/** A snippet is a validated source fragment, never executable DOM. Strip IDs on insertion
 * so repeated copies cannot hijack another element's stylesheet selector. */
export function portableSnippet(source:string,path:string):string|null {
  const n=nodeAt(source,path); if(!n)return null;
  let snippet=source.slice(n.start,n.end);
  const nodes=flattenHtml(htmlTree(snippet)??[]).reverse();
  for(const el of nodes) if(Object.hasOwn(el.attrs,"id")) {
    const next=changeHtmlAttr(snippet,el.path,"id","");
    if(next===null)return null;
    snippet=next;
  }
  return snippet;
}
