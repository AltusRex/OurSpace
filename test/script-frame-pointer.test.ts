import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The profile frame (src/script/frame.ts) runs only in a browser, so this checks its source.
// Cursor trails froze in the page margins when the frame listened for pointer moves on the
// centered layout column instead of the whole document.
describe("profile frame cursor tracking", () => {
  const src = readFileSync(new URL("../src/script/frame.ts", import.meta.url), "utf8");

  it("tracks the cursor across the whole document, including the margins", () => {
    expect(src).toMatch(/document\.addEventListener\("pointermove"/);
    expect(src).not.toMatch(/layout!?\.addEventListener\("pointermove"/);
  });

  it("still reports positions relative to the layout and throttles them", () => {
    const handler = src.slice(src.indexOf('document.addEventListener("pointermove"'));
    expect(src).toMatch(/x: pointer\.x - o\.left, y: pointer\.y - o\.top/);
    expect(src).toMatch(/mouseQueued = true/);
    expect(handler).toMatch(/pointer = \{ x: e\.clientX, y: e\.clientY \}/);
  });

  it("sends the last position after a throttled burst instead of dropping it", () => {
    expect(src).toMatch(/if \(mouseQueued\) pending = true/);
    expect(src).toMatch(/if \(pending\) \{\s*pending = false;\s*sendMouse\(\);/);
  });

  // Effects that follow the cursor were left behind on scroll until the mouse moved again.
  it("sends the cursor again when the page scrolls under it", () => {
    expect(src).toMatch(/window\.addEventListener\("scroll", queueMouse/);
  });
});

// Boxes remembered where they sat when a script first touched them, so after a box above them
// grew (a details box opening, an embed loading) move_to landed off by the same amount.
describe("profile frame box positions after a reflow", () => {
  const src = readFileSync(new URL("../src/script/frame.ts", import.meta.url), "utf8");

  it("measures homes again when the layout resizes, the window resizes or a details box toggles", () => {
    expect(src).toMatch(/new ResizeObserver\(reflow\)\.observe\(layout!?\)/);
    expect(src).toMatch(/window\.addEventListener\("resize", reflow\)/);
    expect(src).toMatch(/document\.addEventListener\("toggle", reflow, true\)/);
    const body = src.slice(src.indexOf("const reflow = () =>"));
    expect(body).toMatch(/const home = homeOf\(st\.el\);\s*st\.homeX = home\.x;\s*st\.homeY = home\.y;/);
    expect(body).toMatch(/t: "bounds"/);
  });

  it("takes script movement out of a home, for the box and its scripted parents", () => {
    const fn = src.slice(src.indexOf("function homeOf"));
    expect(fn).toMatch(/for \(let n: HTMLElement \| null = el; n && n !== layout; n = n\.parentElement\)/);
    expect(src).toMatch(/const stateFor[\s\S]*?const home = homeOf\(el\)/);
  });
});
