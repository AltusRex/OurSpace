import { describe, expect, it } from "vitest";
import { compileLayout } from "../src/compile.js";
import { effectCss, normalizeBoxEffects, normalizePageEffects, weatherHtml, WEATHER_AMOUNT } from "../src/effects.js";
import { contentSecurityPolicy, renderProfileDocument } from "../src/render.js";
import { fakeHooks, MEDIA } from "./helpers.js";

const compile = (layout: unknown) => compileLayout(layout, { hooks: fakeHooks, mediaOrigin: MEDIA });
const box = (extra: Record<string, unknown>) => ({ version: 1, containers: [{ id: "me", type: "box", props: { html: "<p>hi</p>" }, ...extra }] });

describe("box effects", () => {
  it("turn picked names into the platform's own animation CSS", async () => {
    const c = await compile(box({ effects: { idle: "float", hover: "grow", enter: "fade" } }));
    expect(c.css).toContain(".sc-root #u-me{animation:sc-fx-fade-in 0.9s ease-out both,sc-fx-float 4s 0.9s ease-in-out infinite}");
    expect(c.css).toContain(".sc-root #u-me:hover{animation:sc-fx-grow 0.25s ease-out forwards}");
    expect(c.diagnostics).toEqual([]);
  });

  it("speed scales every timing", () => {
    expect(effectCss("#x", { idle: "bounce", speed: "slow" })).toBe("#x{animation:sc-fx-bounce 2.56s ease-in-out infinite}");
    expect(effectCss("#x", { idle: "bounce", speed: "fast" })).toBe("#x{animation:sc-fx-bounce 0.96s ease-in-out infinite}");
  });

  it.each([
    [{ idle: "float}body{background:url(https://evil.test/x)}" }],
    [{ idle: "__proto__" }],
    [{ hover: "toString" }],
    [{ enter: "constructor" }],
    [{ idle: ["float"] }],
    [{ idle: { toString: () => "float" } }],
  ])("drop anything that isn't a known effect name: %j", async (effects) => {
    expect(normalizeBoxEffects(effects)).toBeNull();
    const c = await compile(box({ effects }));
    expect(c.css).not.toContain("sc-fx-");
    expect(c.css).not.toContain("evil");
    expect(c.diagnostics.map((d) => d.message)).toContain("That effect isn't one OurSpace knows; it was skipped.");
  });

  it("keep the good names next to a bad one, and ignore a bad speed", () => {
    expect(normalizeBoxEffects({ idle: "spin", hover: "<script>", speed: "1ms" })).toEqual({ idle: "spin" });
  });

  it("start spins and wiggles from the box's tilt", async () => {
    const c = await compile(box({ rotate: -7, effects: { idle: "wiggle" } }));
    expect(c.css).toContain("#u-me{rotate:-7deg}");
    expect(c.css).toContain("#u-me{--sc-tilt:-7deg}");
  });

  it("need no script: the profile stays script-free", async () => {
    const c = await compile(box({ effects: { idle: "rainbow" } }));
    const html = renderProfileDocument(c, { user: { name: "x" } }, { mediaOrigin: MEDIA });
    expect(contentSecurityPolicy(c, MEDIA)).toContain("script-src 'none'");
    expect(html).not.toContain("<script");
    expect(html).toContain("@keyframes sc-fx-rainbow");
    expect(html).toContain("prefers-reduced-motion");
  });
});

describe("page effects", () => {
  it("render a decorative weather layer that can't be clicked or read out", async () => {
    const c = await compile({ version: 1, containers: [], effects: { weather: "snow", amount: "lots" } });
    expect(c.effects).toEqual({ weather: "snow", amount: "lots" });
    const html = renderProfileDocument(c, { user: { name: "x" } }, { mediaOrigin: MEDIA });
    expect(html).toContain('<div class="sc-weather" aria-hidden="true">');
    expect(html.match(/❄|❅|•/g)!.length).toBeGreaterThanOrEqual(WEATHER_AMOUNT.lots);
    expect(html).toContain(".sc-weather{position:fixed;inset:0;overflow:hidden;pointer-events:none");
  });

  it("only take a hex colour", () => {
    expect(normalizePageEffects({ weather: "hearts", color: "#ABCDEF" })).toEqual({ weather: "hearts", color: "#abcdef" });
    for (const color of ["red;}*{background:url(x)", "#12345g", "expression(1)", "#1234"]) {
      const fx = normalizePageEffects({ weather: "hearts", color })!;
      expect(fx.color).toBeUndefined();
      expect(weatherHtml({ ...fx, color } as never)).not.toContain(color);
    }
  });

  it("drop unknown or inherited names", async () => {
    for (const weather of ["__proto__", "toString", "snow<script>", 5]) expect(normalizePageEffects({ weather })).toBeNull();
    const c = await compile({ version: 1, containers: [], effects: { weather: "lava" } });
    expect(c.effects).toBeUndefined();
    expect(renderProfileDocument(c, { user: { name: "x" } }, { mediaOrigin: MEDIA })).not.toContain('class="sc-weather');
  });

  it("look the same on every visit", () => {
    expect(weatherHtml({ weather: "confetti" })).toBe(weatherHtml({ weather: "confetti" }));
  });
});
