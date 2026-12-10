// Bundles the live profile editor (/edit) for the site Worker's static assets.
// Output goes to server/site/public/static/ (not committed; Wrangler runs this before deploys).
import { build } from "esbuild";
import { LICENSE_BANNER } from "./license-banner.mjs";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

// Wrangler runs this from wherever it was started, so work from the repo root.
const root = fileURLToPath(new URL("..", import.meta.url));
process.chdir(root);
const out = "server/site/public/static";
mkdirSync(out, { recursive: true });
let revision = process.env.GITHUB_SHA;
if (!revision) { try { revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(); } catch {} }
const buildId = /^[a-f0-9]{40}$/.test(revision ?? "") ? revision : "unknown";

const empty = { name: "empty-node-builtins", setup(b) {
  b.onResolve({ filter: /^(fs|path|url|os|child_process|crypto|tmp|readline-sync|source-map-js|nanoid\/non-secure)$/ }, (a) => ({ path: a.path, namespace: "empty" }));
  b.onLoad({ filter: /.*/, namespace: "empty" }, () => ({ contents: "export default {}; export const join = () => ''; export const resolve = () => ''; export const nanoid = () => 'x';", loader: "js" }));
} };

await build({
  absWorkingDir: root,
  entryPoints: ["server/site/editor/app.ts"],
  outfile: `${out}/editor.js`,
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2022",
  minify: true,
  legalComments: "none",
  banner: { js: LICENSE_BANNER },
  // Fengari (the Lua syntax check) reads process.env.FENGARICONF when it loads.
  define: { "process.env.NODE_ENV": '"production"', "process.env.FENGARICONF": "undefined", global: "globalThis", __OURSPACE_BUILD__: JSON.stringify(buildId) },
  plugins: [empty],
  logLevel: "warning",
});

// The photo library's script (drop zone, bulk selection, profile picture cropper): /static/photos.js.
await build({
  absWorkingDir: root,
  entryPoints: ["server/site/photos-client/main.ts"],
  outfile: `${out}/photos.js`,
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2022",
  minify: true,
  legalComments: "none",
  banner: { js: LICENSE_BANNER },
  logLevel: "warning",
});

// Same look as the playground: reuse its stylesheet, plus a few rules for living inside the site.
const template = readFileSync("playground/template.html", "utf8");
const css = /<style>([\s\S]*?)<\/style>/.exec(template)[1];
const extra = `
body.editor-page{margin:0}
.site-bar{background:#002266;padding:0 max(4vw,16px)}
.site-bar a{color:#fff;margin-right:16px;font-size:14px;line-height:36px;text-decoration:none}
.site-bar a:hover{text-decoration:underline}
.site-bar{display:flex;flex-wrap:wrap;align-items:center;column-gap:16px}
.site-bar a{margin-right:0}
.site-bar form{display:inline;margin:0}
.site-bar .nav-links{display:contents}
.site-bar button.nav{background:none;border:0;padding:0;margin:0;color:#fff;font:inherit;font-size:14px;line-height:36px;cursor:pointer}
.site-bar button.nav:hover{text-decoration:underline}
.site-bar>a:first-child{margin-right:auto}
.site-bar .nav-menu{position:relative}
.site-bar .nav-menu>summary{list-style:none;cursor:pointer;color:#fff;font-size:14px;line-height:36px;white-space:nowrap}
.site-bar .nav-menu>summary::-webkit-details-marker{display:none}
.site-bar .nav-menu>summary::after{content:"\\25BE";margin-left:4px;font-size:11px;opacity:.8}
.site-bar .nav-menu>summary:hover,.site-bar .nav-menu[open]>summary{text-decoration:underline}
.site-bar .menu-panel{position:absolute;right:0;top:100%;z-index:50;min-width:200px;display:flex;flex-direction:column;padding:6px 0;background:#10162b;border:1px solid #345;border-radius:6px;box-shadow:0 8px 24px rgba(0,0,0,.4)}
.site-bar .menu-panel>a,.site-bar .menu-panel>form>button{display:block;width:100%;box-sizing:border-box;margin:0;padding:6px 14px;line-height:1.4;color:#eef;background:none;border:0;font:inherit;font-size:14px;text-align:left;text-decoration:none;cursor:pointer}
.site-bar .menu-panel>a:hover,.site-bar .menu-panel>form>button:hover{background:#1c2644}
.site-bar .menu-panel>form{display:block;margin:4px 0 0;padding-top:4px;border-top:1px solid #345}
.site-bar .menu-fine{display:block;padding:6px 14px;font-size:12px;color:#9ab;line-height:1.4}
.site-bar .menu-fine a{color:#9ab;font-size:12px;line-height:1.4}
.site-bar .dot{display:inline-block;width:8px;height:8px;margin-left:5px;border-radius:50%;background:#ff6600;vertical-align:middle}
.site-bar .menu-toggle{display:none}
@media (max-width:600px){
  .site-bar.collapsible .nav-links{display:none}
  .site-bar.collapsible .menu-toggle{display:inline-block}
  .site-bar.collapsible.open .nav-links{display:flex;flex-direction:column;align-items:flex-start;width:100%;padding:0 0 10px}
  .site-bar.collapsible.open .nav-menu{width:100%}
  .site-bar.collapsible.open .nav-menu>summary{pointer-events:none;margin-top:6px;font-size:12px;text-transform:uppercase;letter-spacing:.05em;opacity:.75}
  .site-bar.collapsible.open .nav-menu>summary::after{content:none}
  .site-bar.collapsible.open .menu-panel{position:static;min-width:0;padding:0;background:none;border:0;box-shadow:none}
  .site-bar.collapsible.open .menu-panel>a,.site-bar.collapsible.open .menu-panel>form>button{padding:4px 0;color:#fff}
  .site-bar.collapsible.open .menu-fine{padding-left:0}
}
@media (max-width:600px){
  header.band{padding-block:6px 8px;padding-top:calc(env(safe-area-inset-top,0px) + 6px)}
  .head{align-items:center;gap:6px}
  .head h1{font-size:16px;margin:0}
  .head p{display:none}
  .controls{gap:6px}
  .controls #live{display:none}
  .controls button,.layout-tools summary,.controls a.start-over{min-height:32px;padding:4px 8px;font-size:13px}
  .save-state{font-size:12px}
}
.site-bar .count{display:inline-block;min-width:18px;padding:0 5px;border-radius:9px;background:#ff6600;color:#fff;font-size:11px;line-height:18px;text-align:center;font-weight:bold}
.save-state{font-size:13px;color:#dbe6ff}
.save-state.unsaved{color:#ffcc66;font-weight:bold}
.controls a.button-link{color:#fff;font-size:14px}
.setup-nudge{max-width:1800px;margin:0 auto 12px;padding:8px 12px;border:1px solid #ffcc66;border-radius:6px;background:#fff8e1;color:#3b2f00;font-size:14px}
.setup-nudge a{color:#0b1a40;font-weight:bold}
.controls a.start-over{display:inline-flex;align-items:center;min-height:36px;box-sizing:border-box;padding:6px 10px;border:1px solid #8fb0e8;border-radius:4px;color:#fff;font-size:14px;text-decoration:none}
.controls a.start-over:hover{background:rgba(255,255,255,.12)}
#script-preview{display:block;width:100%;height:75vh;border:0;background:#fff}
.frame-outer.running{height:auto!important;overflow:visible}
.script-help ul{margin:6px 0;padding-left:20px}
.script-help li{margin:3px 0}
.look-dialog{max-width:860px;width:calc(100% - 32px)}
.look-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:12px;margin:12px 0}
.look-card{display:flex;flex-direction:column;align-items:stretch;gap:6px;text-align:left;padding:10px;min-height:44px;cursor:pointer;border:2px solid #345;border-radius:6px;background:#141a2e;color:#eef}
.look-card:hover,.look-card:focus-visible{border-color:#ffcc66}
.look-card b{font-size:15px}
.look-card span.blurb{font-size:13px;opacity:.85;font-weight:normal}
.look-swatch{display:flex;height:34px;border-radius:4px;overflow:hidden;border:1px solid #0006}
.look-swatch i{flex:1}
.script-lock{padding:8px 10px;border:1px dashed #ffcc66;color:#ffe9b0;font-size:13px}
`;
writeFileSync(`${out}/editor.css`, css + extra);
console.log(`${out}/editor.js + editor.css + photos.js`);
