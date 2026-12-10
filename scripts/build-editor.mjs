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
.save-state{font-size:13px;color:#dbe6ff}
.save-state.unsaved{color:#ffcc66;font-weight:bold}
.controls a.button-link{color:#fff;font-size:14px}
#script-preview{display:block;width:100%;height:75vh;border:0;background:#fff}
.frame-outer.running{height:auto!important;overflow:visible}
.script-help ul{margin:6px 0;padding-left:20px}
.script-help li{margin:3px 0}
`;
writeFileSync(`${out}/editor.css`, css + extra);
console.log(`${out}/editor.js + editor.css + photos.js`);
