// Bundles the compiler + playground UI into one self-contained HTML file.
import { build } from "esbuild";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

const empty = { name: "empty-node-builtins", setup(b) {
  b.onResolve({ filter: /^(fs|path|url|source-map-js|nanoid\/non-secure)$/ }, (a) => ({ path: a.path, namespace: "empty" }));
  b.onLoad({ filter: /.*/, namespace: "empty" }, () => ({ contents: "export default {}; export const join = () => ''; export const resolve = () => ''; export const nanoid = () => 'x';", loader: "js" }));
} };

const out = await build({
  entryPoints: ["playground/main.ts"],
  bundle: true,
  write: false,
  format: "iife",
  platform: "browser",
  target: "es2022",
  minify: true,
  legalComments: "none",
  define: { "process.env.NODE_ENV": '"production"', global: "globalThis" },
  plugins: [empty],
  logLevel: "warning",
});
// The bundle ships as its own file: inlining it would need HTML-escaping of "<!--" and "<script"
// inside the code, which is easy to get wrong.
const js = out.outputFiles[0].text;
mkdirSync("playground/dist", { recursive: true });
writeFileSync("playground/dist/playground.js", js);
writeFileSync("playground/dist/index.html", readFileSync("playground/index.html", "utf8"));
console.log(`playground/dist: index.html + playground.js (${(js.length / 1024).toFixed(0)} KB)`);
