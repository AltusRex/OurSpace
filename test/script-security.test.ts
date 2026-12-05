import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs build script
import { MAX_STRING, PATCHES, patchSource } from "../scripts/build-runtime.mjs";
import { compileLayout } from "../src/compile.js";
import type { Layout } from "../src/model.js";
import { contentSecurityPolicy, profileHeaders, profileSandbox, renderProfileDocument } from "../src/render.js";
import { allowFlash, isFlash, safeStyle } from "../src/script/commands.js";
import { DEFAULT_SCRIPT_LIMITS, isInteractable, normalizeLimits } from "../src/script/limits.js";
import { fakeHooks, MEDIA } from "./helpers.js";

const RUNTIME = "https://content.test/rt/lua-runtime.js";
const script = { runtimeUrl: RUNTIME, limits: DEFAULT_SCRIPT_LIMITS };
const scripted = (src: string, extra: Partial<Layout> = {}): Layout => ({ version: 1, containers: [{ id: "b", type: "box", props: { html: "<p>hi</p>" } }], script: src, ...extra });

describe("script style filter", () => {
  // Every value here could load something, read something, or escape the property.
  const attacks: [string, string][] = [
    ["background-color", "url(https://evil.test/x.png)"],
    ["background-color", "image-set('x.png' 1x)"],
    ["color", "var(--secret)"],
    ["color", "env(safe-area-inset-top)"],
    ["color", "attr(data-x)"],
    ["color", "expression(alert(1))"],
    ["color", "red; background: url(x)"],
    ["color", "red}body{display:none"],
    ["color", "\\75 rl(x)"],
    ["color", "javascript:alert(1)"],
    ["filter", "url(#svg-filter)"],
    ["font-family", "x'"],
    ["font-family", '"quoted"'],
    ["cursor", "url(x.cur), auto"],
    ["cursor", "-webkit-image-set(x)"],
    ["z-index", "99999999"],
    ["z-index", "calc(1)"],
    ["background", "red"],
    ["background-image", "none"],
    ["position", "fixed"],
    ["content", "x"],
    ["width", "100vw"],
    ["color", "@import"],
    ["color", "x".repeat(200)],
  ];
  it.each(attacks)("blocks %s: %s", (prop, value) => expect(safeStyle(prop, value)).toBeNull());

  it("allows ordinary looks", () => {
    expect(safeStyle("color", "#ff0066")).toBe("#ff0066");
    expect(safeStyle("Background-Color", " rgb(1, 2, 3) ")).toBe("rgb(1, 2, 3)");
    expect(safeStyle("box-shadow", "0 0 4px #000")).toBe("0 0 4px #000");
    expect(safeStyle("filter", "blur(2px) hue-rotate(90deg)")).toBe("blur(2px) hue-rotate(90deg)");
    expect(safeStyle("cursor", "pointer")).toBe("pointer");
    expect(safeStyle("z-index", "-5")).toBe("-5");
  });

  it("counts quick visual changes as flashes and caps them per second", () => {
    expect(isFlash({ op: "show", box: "b" } as never)).toBe(true);
    expect(isFlash({ op: "fade", box: "b", to: 0, time: 0.1 } as never)).toBe(true);
    expect(isFlash({ op: "fade", box: "b", to: 0, time: 0.5 } as never)).toBe(false);
    expect(isFlash({ op: "style", box: "b", prop: "Color", value: "red" } as never)).toBe(true);
    expect(isFlash({ op: "move", box: "b", x: 0, y: 0, time: 0 } as never)).toBe(false);
    const times: number[] = [];
    expect([0, 10, 20, 30].map((t) => allowFlash(times, t, 3))).toEqual([true, true, true, false]);
    expect(allowFlash(times, 1001, 3)).toBe(true);
  });
});

describe("script limits", () => {
  it("clamps limits that come from settings", () => {
    const l = normalizeLimits({ maxBytes: 1e12, instructionsPerCall: -1, flashesPerSecond: 1000, strikes: NaN } as never);
    expect(l.maxBytes).toBeLessThanOrEqual(256 * 1024);
    expect(l.instructionsPerCall).toBeGreaterThan(0);
    expect(l.flashesPerSecond).toBeLessThanOrEqual(10);
    expect(l.strikes).toBe(DEFAULT_SCRIPT_LIMITS.strikes);
  });

  it("reads the --@interactable tag only as a comment line", () => {
    expect(isInteractable("--@interactable\nprint(1)")).toBe(true);
    expect(isInteractable("x = 1\n  -- @interactable")).toBe(true);
    expect(isInteractable('print("--@interactable")')).toBe(false);
    expect(isInteractable("--@interactables")).toBe(false);
  });
});

describe("scripted profiles", () => {
  it("strips control characters and drops scripts over the size limit", async () => {
    const ok = await compileLayout(scripted("print(1)\u0000\u001b\r\n"), { hooks: fakeHooks, mediaOrigin: MEDIA });
    expect(ok.script).toBe("print(1)\n");
    const big = await compileLayout(scripted(`-- ${"x".repeat(5000)}`), { hooks: fakeHooks, mediaOrigin: MEDIA, maxScriptBytes: 1024 });
    expect(big.script).toBeUndefined();
    expect(big.diagnostics.some((d) => d.source === "script")).toBe(true);
    const blank = await compileLayout(scripted("   \n"), { hooks: fakeHooks, mediaOrigin: MEDIA });
    expect(blank.script).toBeUndefined();
  });

  it("loads exactly the runtime, with workers from blobs and no network", async () => {
    const c = await compileLayout(scripted("print(1)"), { hooks: fakeHooks, mediaOrigin: MEDIA });
    const csp = contentSecurityPolicy(c, MEDIA, { ...script, runtimeUrl: `${RUNTIME}?v=2` });
    expect(csp).toContain(`script-src ${RUNTIME};`);
    expect(csp).toContain("worker-src blob:");
    expect(csp).toContain("connect-src 'none'");
    expect(csp).not.toMatch(/unsafe-eval|unsafe-inline'[^;]*script|script-src[^;]*\*/);
    expect(profileSandbox(c, true)).toContain("allow-scripts");
    expect(profileSandbox(c, true)).not.toContain("allow-same-origin");
    expect(profileHeaders(c, MEDIA, "https://site.test", script)["Content-Security-Policy"]).toMatch(/sandbox [^;]*allow-scripts$/);
  });

  it("stays script-free when rendered without the runtime", async () => {
    const c = await compileLayout(scripted("print(1)"), { hooks: fakeHooks, mediaOrigin: MEDIA });
    expect(contentSecurityPolicy(c, MEDIA)).toContain("script-src 'none'");
    expect(profileSandbox(c)).not.toContain("allow-scripts");
    expect(renderProfileDocument(c, { user: { name: "x" } }, { mediaOrigin: MEDIA })).not.toMatch(/<script|sc-script/);
  });

  it("carries the script as escaped text that can't break out of its attribute", async () => {
    const evil = `--@interactable\nprint("\\"><script>alert(1)</script><img src=x onerror=alert(1)>&quot;")`;
    const c = await compileLayout(scripted(evil), { hooks: fakeHooks, mediaOrigin: MEDIA });
    const doc = renderProfileDocument(c, { user: { name: "x" } }, { mediaOrigin: MEDIA, script });
    expect(doc.match(/<script/g)).toHaveLength(1);
    expect(doc).not.toMatch(/<img src=x/);
    const attr = /data-src="([^"]*)"/.exec(doc)![1];
    expect(attr).not.toMatch(/[<>"]/);
    expect(doc).toContain('data-interactable="1"');
  });

  it("keeps shared board names and players' names inert", async () => {
    const evil = `"><script>alert(1)</script>`;
    const c = await compileLayout(scripted("--@join pal/b\n", { containers: [{ id: "hs", type: "high-scores", props: { space: evil } }] }), { hooks: fakeHooks, mediaOrigin: MEDIA });
    // A board name that isn't a board name is dropped at compile time.
    expect(c.containers[0].props.space).toBe("");
    const doc = renderProfileDocument(
      c,
      { user: { name: "x" }, spaceBoards: [{ space: "pal/b", names: ["pal/b"], scores: [{ name: evil, url: "https://site.test/u/x", score: 1 }] }] },
      { mediaOrigin: MEDIA, script },
    );
    expect(doc.match(/<script/g)).toHaveLength(1);
    expect(/data-boards="([^"]*)"/.exec(doc)![1]).not.toMatch(/[<>"]/);
  });

  it("keeps shared store values inert in the page", async () => {
    const evil = `"><script>alert(1)</script><img src=x onerror=alert(1)>`;
    const c = await compileLayout(scripted("--@join pal/b\n"), { hooks: fakeHooks, mediaOrigin: MEDIA });
    const doc = renderProfileDocument(
      c,
      { user: { name: "x" }, spaceBoards: [{ space: "pal/b", names: ["pal/b"], kind: "store", scores: [], entries: [{ key: "k", value: evil }] }] },
      { mediaOrigin: MEDIA, script },
    );
    expect(doc.match(/<script/g)).toHaveLength(1);
    expect(doc).not.toMatch(/<img src=x/);
    expect(/data-boards="([^"]*)"/.exec(doc)![1]).not.toMatch(/[<>"]/);
  });
});

describe("runtime build patches", () => {
  const require = createRequire(import.meta.url);
  it.each(Object.keys(PATCHES))("%s still matches the installed Fengari exactly once", (file) => {
    const text = readFileSync(require.resolve(`fengari/src/${file}`), "utf8");
    const patched = patchSource(file, text);
    expect(patched).not.toBe(text);
    expect(patched).toContain(String(MAX_STRING));
  });
  it("fails loudly if a patch stops matching", () => {
    expect(() => patchSource("lvm.js", "nothing to see")).toThrow(/no longer matches/);
  });
});
