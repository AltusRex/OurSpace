import { describe, expect, it } from "vitest";
import { compileLayout } from "../src/compile.js";
import { resizeTilted, turnAngle, wrapAngle } from "../playground/editor.js";
import { toSaved } from "../playground/my-boxes.js";
import { fakeHooks, MEDIA } from "./helpers.js";

const opts = { hooks: fakeHooks, mediaOrigin: MEDIA };

describe("rotating boxes", () => {
  it("tilts boxes in a classic layout, inside groups too", async () => {
    const c = await compileLayout(
      { version: 1, containers: [
        { id: "note", type: "box", rotate: -7, placement: { column: "left" } },
        { id: "row", type: "group", rotate: 2, children: [{ id: "pic", type: "image", rotate: 90 }] },
        { id: "flat", type: "box", rotate: 0 },
      ] },
      opts,
    );
    expect(c.css).toContain(".sc-root #u-note{rotate:-7deg}");
    expect(c.css).toContain(".sc-root #u-row{rotate:2deg}");
    expect(c.css).toContain(".sc-root #u-pic{rotate:90deg}");
    expect(c.css).not.toContain("#u-flat{rotate");
    // The CSS rotate property, so a script's moves and spins (transform) add to the tilt.
    expect(c.css).not.toMatch(/transform:rotate/);
  });

  it("works in grid layouts, and the box's own tilt beats the old free-placement one", async () => {
    const grid = await compileLayout({ version: 1, canvas: { mode: "grid" }, containers: [{ id: "a", type: "box", rotate: 12, placement: { col: 1, row: 1, colSpan: 4, rowSpan: 2 } }] }, opts);
    expect(grid.css).toContain("#u-a{rotate:12deg}");
    const free = await compileLayout({ version: 1, canvas: { mode: "free" }, containers: [{ id: "a", type: "box", rotate: 30, placement: { x: 0, y: 0, w: 100, h: 100, rotate: -4 } }] }, opts);
    expect(free.css).toContain("#u-a{rotate:30deg}");
    expect(free.css).not.toContain("-4deg");
  });

  it("only ever writes a whole number of degrees between -180 and 180", async () => {
    const c = await compileLayout(
      { version: 1, containers: [
        { id: "a", type: "box", rotate: 9999 },
        { id: "b", type: "box", rotate: -12.6 },
        { id: "c", type: "box", rotate: "45deg;color:red" as any },
        { id: "d", type: "box", rotate: NaN },
      ] },
      opts,
    );
    expect(c.css).toContain("#u-a{rotate:180deg}");
    expect(c.css).toContain("#u-b{rotate:-13deg}");
    expect(c.css).not.toContain("#u-c{rotate");
    expect(c.css).not.toContain("#u-d{rotate");
    expect(c.css).not.toContain("color:red");
  });

  it("keeps the tilt when a box is saved to My boxes", () => {
    expect(toSaved({ id: "a", type: "box", rotate: -5 }).rotate).toBe(-5);
  });
});

describe("the editor's turn handle", () => {
  it("folds angles into -180..180", () => {
    expect(wrapAngle(190)).toBe(-170);
    expect(wrapAngle(-200)).toBe(160);
    expect(wrapAngle(360)).toBe(0);
  });
  it("snaps to straight and right angles, or 15° steps with Shift", () => {
    expect(turnAngle(3, { snap: true })).toBe(0);
    expect(turnAngle(87.6, { snap: true })).toBe(90);
    expect(turnAngle(-178, { snap: true })).toBe(180);
    expect(turnAngle(3, { snap: false })).toBe(3);
    expect(turnAngle(22, { steps: true })).toBe(15);
    expect(turnAngle(23, { steps: true })).toBe(30);
  });
  it("resizes a tilted box along its own sides and keeps the far side still", () => {
    const s = { x: 100, y: 100, w: 200, h: 100 };
    // Untilted, it matches a plain resize from the right.
    expect(resizeTilted(s, "e", 50, 0, 0)).toEqual({ x: 100, y: 100, w: 250, h: 100 });
    // Turned 90°, the box's right side faces down: dragging down widens it.
    const r = resizeTilted(s, "e", 0, 40, 90);
    expect(r.w).toBeCloseTo(240);
    expect(r.h).toBeCloseTo(100);
    // Its left side (now on top) stays put: the centre moved down by half the change.
    expect(r.x + r.w / 2).toBeCloseTo(200);
    expect(r.y + r.h / 2).toBeCloseTo(170);
  });
});
