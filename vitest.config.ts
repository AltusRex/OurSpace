import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";
// @ts-expect-error plain .mjs build script
import { patchSource } from "./scripts/build-runtime.mjs";

export default defineConfig({
  plugins: [
    {
      // Matches the Text rule in server/site/wrangler.toml: importing a .md file gives its text.
      name: "markdown-as-text",
      load(id) {
        if (id.endsWith(".md")) return `export default ${JSON.stringify(readFileSync(id, "utf8"))};`;
      },
    },
    {
      // Tests run the same patched Fengari the browser gets (string caps, pattern step budget).
      name: "fengari-patches",
      transform(code, id) {
        const m = /fengari[\\/]src[\\/](lstrlib|lauxlib|lvm)\.js$/.exec(id);
        return m ? patchSource(`${m[1]}.js`, code) : null;
      },
    },
  ],
  test: { server: { deps: { inline: [/fengari/] } } },
});
