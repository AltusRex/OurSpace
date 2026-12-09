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
    expect(handler).toMatch(/x: e\.clientX - o\.left, y: e\.clientY - o\.top/);
    expect(handler).toMatch(/mouseQueued = true/);
  });
});
