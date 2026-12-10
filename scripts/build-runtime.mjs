// Bundles the Lua profile-script runtime (src/script/frame.ts + worker.ts + Fengari) into one
// file the content Worker serves at /rt/lua-runtime.js. The worker is built first and embedded
// as a string, so the profile frame starts it from a blob: URL with no network access.
// Output: server/content/public/rt/lua-runtime.js (not committed; Wrangler runs this before deploys).
import { build } from "esbuild";
import { LICENSE_BANNER } from "./license-banner.mjs";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = process.env.RUNTIME_OUT ?? "server/content/public/rt";

/** Largest string a script may build, in bytes. Stops memory bombs like s = s .. s. */
export const MAX_STRING = 1024 * 1024;

/** Source patches applied to Fengari. Each must match exactly once, or the build fails. */
export const PATCHES = {
  "lstrlib.js": [
    ["const MAXSIZE = 2147483647;", `const MAXSIZE = ${MAX_STRING};`],
    // Pattern matching runs in JavaScript, where the instruction hook can't see it, so a pattern
    // like ".-.-.-b" on a long string could spin for minutes. Each matcher call draws on a step
    // budget the engine refills every callback (l_G.matchsteps; see src/script/engine.ts).
    [
      "const match = function(ms, s, p) {\n    let gotodefault = false;",
      `const match = function(ms, s, p) {\n    if (--ms.L.l_G.matchsteps < 0) luaL_error(ms.L, to_luastring("this pattern took too long"));\n    let gotodefault = false;`,
    ],
  ],
  "lauxlib.js": [
    [
      "const luaL_prepbuffsize = function(B, sz) {\n    let newend = B.n + sz;",
      `const luaL_prepbuffsize = function(B, sz) {\n    let newend = B.n + sz;\n    if (newend > ${MAX_STRING}) luaL_error(B.L, to_luastring("string too long"));`,
    ],
  ],
  "lvm.js": [
    [
      "            let buff = new Uint8Array(tl);",
      `            if (tl > ${MAX_STRING}) ldebug.luaG_runerror(L, to_luastring("string too long"));\n            let buff = new Uint8Array(tl);`,
    ],
  ],
};

export function patchSource(file, text) {
  for (const [from, to] of PATCHES[file] ?? []) {
    const parts = text.split(from);
    if (parts.length !== 2) throw new Error(`build-runtime: patch for fengari/src/${file} no longer matches; check the Fengari version`);
    text = parts.join(to);
  }
  return text;
}

const fengariPatches = {
  name: "fengari-patches",
  setup(b) {
    b.onLoad({ filter: /fengari[\\/]src[\\/](lstrlib|lauxlib|lvm)\.js$/ }, (a) => {
      const file = a.path.split(/[\\/]/).pop();
      return { contents: patchSource(file, readFileSync(a.path, "utf8")), loader: "js" };
    });
    // Node-only branches Fengari never takes in a browser.
    b.onResolve({ filter: /^(fs|os|path|child_process|crypto|tmp|readline-sync)$/ }, (a) => ({ path: a.path, namespace: "empty" }));
    b.onLoad({ filter: /.*/, namespace: "empty" }, () => ({ contents: "module.exports = {};", loader: "js" }));
  },
};

const common = { absWorkingDir: root, bundle: true, platform: "browser", target: "es2020", minify: true, legalComments: "none", banner: { js: LICENSE_BANNER }, logLevel: "warning", write: false };

/** Builds the runtime (frame + embedded worker) and returns its source. Also used by the Profile Builder. */
export async function buildRuntimeSource() {
  const worker = await build({ ...common, entryPoints: ["src/script/worker.ts"], format: "iife", define: { process: "undefined", "process.env.FENGARICONF": "undefined" }, plugins: [fengariPatches] });
  const workerSource = worker.outputFiles[0].text;
  const frame = await build({
    ...common,
    entryPoints: ["src/script/frame.ts"],
    format: "iife",
    define: { WORKER_SOURCE: JSON.stringify(workerSource) },
  });
  return frame.outputFiles[0].text;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.chdir(root);
  mkdirSync(out, { recursive: true });
  writeFileSync(`${out}/lua-runtime.js`, await buildRuntimeSource());
  const size = readFileSync(`${out}/lua-runtime.js`).length;
  console.log(`${out}/lua-runtime.js (${Math.round(size / 1024)} KB)`);
}
