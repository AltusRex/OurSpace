/** Optional real-browser regression smoke test for the generated playground.
 * Run npm run playground first; set EDITOR_SMOKE_BROWSER to a Chromium/Edge executable.
 * Uses fresh temporary profiles and local fixture only, without account data. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const repo = fileURLToPath(new URL("../", import.meta.url));
const browser = process.env.EDITOR_SMOKE_BROWSER || [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/usr/bin/chromium", "/usr/bin/google-chrome",
].find(p=>fs.existsSync(p));
if (!browser) throw new Error("Set EDITOR_SMOKE_BROWSER to a Chromium-compatible browser executable.");
const tempRoot = fs.realpathSync(os.tmpdir());
const temp = fs.mkdtempSync(path.join(tempRoot,"ourspace-editor-smoke-"));
const fixture = path.join(temp,"index.html");
try {
  fs.copyFileSync(path.join(repo,"playground/playground.js"),path.join(temp,"playground.js"));
  fs.writeFileSync(fixture, fs.readFileSync(path.join(repo,"playground/index.html"),"utf8") + `<script>
const q=s=>document.querySelector(s), assert=(v,m)=>{if(!v)throw Error(m)},wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
try{
await wait(1200);
assert(q('.design-picker select'),'design failed to initialize');
const box=[...document.querySelectorAll('.palette button')].find(b=>/custom box/i.test(b.textContent));
assert(box,'custom box starter not found');box.click();
q('.inspector-nav button:nth-child(2)').click();
assert(q('.html-composer'),'composer not shown');
assert(q('.html-tree button:nth-child(2)'),'no HTML elements');
await wait(750);
const frame=q('#preview'), d=frame.contentDocument;
const target=[...d.querySelectorAll('section.sc-box[data-type=box] .content b')].at(-1);
assert(target,'nested preview target absent');
const tr=target.getBoundingClientRect(), fr=frame.getBoundingClientRect(), scale=fr.width/frame.offsetWidth;
q('#overlay').dispatchEvent(new PointerEvent('pointerdown',{button:0,clientX:fr.left+(tr.left+tr.width/2)*scale,clientY:fr.top+(tr.top+tr.height/2)*scale,bubbles:true}));
assert(q('.html-composer h4')?.textContent?.includes('<b>'),'preview failed to select nested element');
assert(q('.ov-inner'),'inner outline not visible');
const text=q('.html-composer textarea');assert(text,'no text editor');text.value='Edited safely';text.dispatchEvent(new Event('change'));
await wait(750);
assert(q('#preview').contentDocument.body.textContent.includes('Edited safely'),'preview did not update');
q('#mode-code').click();q('#tab-html').click();
assert(!q('#pane-html').hidden,'HTML pane hidden');
assert(q('#html-node').value!=='','nested selection lost');
assert(q('#html-source').value.includes('Edited safely'),'source not synchronized');
q('#tab-design').click();assert(q('.html-composer h4'),'selection lost returning to design');
q('#undo').click();await wait(750);
assert(!q('#preview').contentDocument.body.textContent.includes('Edited safely'),'undo failed');
assert(q('.mode-switch').scrollWidth<=q('.mode-switch').clientWidth,'mode switch overflow');
q('#mode-code').click();q('#tab-html').click();
const source=q('#html-source');source.value='<div id="testgroup"><p>Hello <em>friend</em> today.</p><p>Second</p></div>';source.dispatchEvent(new Event('input'));
await wait(700);q('#tab-design').click();q('.inspector-nav button:nth-child(2)').click();
const row=[...document.querySelectorAll('.html-tree button')].find(b=>b.textContent.startsWith('<p>'));
assert(row,'mixed paragraph absent');row.click();
const run=q('.html-composer textarea');run.setSelectionRange(0,5);
[...document.querySelectorAll('.rich-tools button')].find(b=>b.textContent==='Bold').click();
await wait(550);
assert(q('#preview').contentDocument.querySelector('#u-testgroup strong')?.textContent==='Hello','rich formatting failed');
const second=[...document.querySelectorAll('.html-tree button')].find(b=>b.textContent.includes('Second'));
second.click();[...document.querySelectorAll('.html-composer button')].find(b=>b.textContent==='Move up').click();
await wait(550);
assert(q('#preview').contentDocument.querySelector('#u-testgroup p')?.textContent==='Second','reorder failed');
const group=[...document.querySelectorAll('.html-tree button')].find(b=>b.textContent.includes('#testgroup'));group.click();
window.prompt=()=> 'Smoke saved component';
[...document.querySelectorAll('.html-composer button')].find(b=>b.textContent==='Save to My HTML components').click();
const saved=[...document.querySelectorAll('.html-composer button')].find(b=>b.textContent==='Smoke saved component');assert(saved,'saved component not listed');saved.click();
await wait(550);
assert(q('#preview').contentDocument.querySelectorAll('#u-testgroup').length===1,'duplicated ID');
assert(q('#preview').contentDocument.querySelectorAll('section.sc-box[data-type=box] .content strong').length>=2,'reuse failed');
q('#mode-code').click();q('#tab-css').click();q('#css-responsive').click();assert(q('#css').value.includes('@media (max-width: 640px)'),'responsive rule failed');
q('#open-checks').click();assert(!q('#pane-msg').hidden,'checks shortcut failed');
// Restore a real grid preset, then drag an existing box in Code mode.
q('#preset').value='grid';q('#preset').dispatchEvent(new Event('change'));
q('#mode-code').click();q('#tab-boxes').click();await wait(750);
const overlay=q('#overlay'), gridFrame=q('#preview'), gridDoc=gridFrame.contentDocument;
const moving=gridDoc.querySelector('#u-song'), grid=gridDoc.querySelector('.sc-grid');
assert(moving&&grid,'grid preset not rendered');
const start=moving.getBoundingClientRect(), gr=gridFrame.getBoundingClientRect(), sc=gr.width/gridFrame.offsetWidth;
const before=JSON.parse(q('#boxes').value).containers.find(b=>b.id==='song').placement;
const x=gr.left+(start.left+start.width/2)*sc,y=gr.top+(start.top+15)*sc;
const dy=grid.getBoundingClientRect().height/3*sc;
// Synthetic PointerEvents do not register actual pointer capture with the browser.
overlay.setPointerCapture=()=>{};overlay.hasPointerCapture=()=>false;
const pointer=(type,cx,cy)=>overlay.dispatchEvent(new PointerEvent(type,{button:0,buttons:type==='pointerup'?0:1,pointerId:1,clientX:cx,clientY:cy,bubbles:true}));
pointer('pointerdown',x,y);pointer('pointermove',x,y+dy);
assert(q('.ov-drop'),'Code mode grid drop indicator missing');
pointer('pointerup',x,y+dy);await wait(600);
const after=JSON.parse(q('#boxes').value).containers.find(b=>b.id==='song').placement;
assert(after.row>before.row,'Code mode grid placement not updated');
assert(!q('#pane-boxes').hidden,'drag unexpectedly switched editing mode');
q('#undo').click();await wait(550);
assert(JSON.parse(q('#boxes').value).containers.find(b=>b.id==='song').placement.row===before.row,'grid drag undo failed');
// Stock header now has an optional HTML field alongside its protected built-in content.
q('#code-target').value='me';q('#code-target').dispatchEvent(new Event('change'));q('#tab-html').click();
assert(q('#html-field').selectedOptions[0].textContent.includes('Additional HTML'),'stock box HTML field missing');
q('#html-source').value='<p id="stock-note">My extra content</p>';q('#html-source').dispatchEvent(new Event('input'));await wait(750);
const note=q('#preview').contentDocument.querySelector('#u-me > .content > .sc-extra-html > #u-stock-note');
assert(note&&note.textContent==='My extra content','stock HTML not rendered');
const nr=note.getBoundingClientRect(), nf=q('#preview').getBoundingClientRect(), ns=nf.width/q('#preview').offsetWidth;
const nx=nf.left+(nr.left+nr.width/2)*ns,ny=nf.top+(nr.top+nr.height/2)*ns;
pointer('pointerdown',nx,ny);pointer('pointerup',nx,ny);
assert(q('#html-node').value!=='','Code mode click did not select stock HTML');
q('#tab-design').click();assert(q('.html-composer h4')?.textContent.includes('<p>'),'Design mode did not preserve stock HTML selection');
document.body.dataset.viewport=String(innerWidth);
document.body.dataset.smoke='PASS';
}catch(e){document.body.dataset.smoke='FAIL: '+e.message}
})()</script>`);
  for (const width of [1100,375]) {
    const profile=path.join(temp,"profile-"+width);
    const result=spawnSync(browser,["--headless","--disable-gpu","--no-first-run","--disable-background-networking",
      "--user-data-dir="+profile,"--window-size="+width+",900","--virtual-time-budget=18000","--dump-dom",pathToFileURL(fixture).href],
      {encoding:"utf8",timeout:30000,windowsHide:true,maxBuffer:4*1024*1024});
    const body=result.stdout?.match(/<body[^>]*>/)?.[0] ?? "";
    if (result.status!==0 || !body.includes('data-smoke="PASS"')) throw new Error("Browser smoke failed ("+width+"): "+body+" "+(result.error?.message??""));
    console.log("Editor browser smoke passed: requested "+width+"px; viewport "+(body.match(/data-viewport="(\d+)"/)?.[1]??"unknown")+"px");
  }
} finally {
  // Only remove the directory created above, inside the resolved system temp root.
  if (path.dirname(path.resolve(temp))===tempRoot && path.basename(temp).startsWith("ourspace-editor-smoke-")) {
    try { fs.rmSync(temp,{recursive:true,force:true}); } catch { /* Browser can briefly hold files on Windows. */ }
  }
}
