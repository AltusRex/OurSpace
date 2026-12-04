import { describe, expect, it } from "vitest";
import { moveInClassic } from "../playground/editor.js";
import type { Layout } from "../src/model.js";

const ids = (l: Layout) => l.containers.map((b) => `${b.id}:${(b.placement as any)?.column ?? "left"}`);
const base = (): Layout => ({
  version: 1,
  containers: [
    { id: "head", type: "box", placement: { column: "full" } },
    { id: "a", type: "box", placement: { column: "left" } },
    { id: "b", type: "box", placement: { column: "left" } },
    { id: "x", type: "box", placement: { column: "right" } },
    { id: "y", type: "box", placement: { column: "right" } },
  ],
});

describe("dragging boxes in a classic layout", () => {
  it("moves a box before another one in a different column", () => {
    const l = base();
    moveInClassic(l, "a", { column: "right", before: "y" });
    expect(ids(l)).toEqual(["head:full", "b:left", "x:right", "a:right", "y:right"]);
  });
  it("moves a box to the end of a column", () => {
    const l = base();
    moveInClassic(l, "x", { column: "left", before: null });
    expect(ids(l)).toEqual(["head:full", "a:left", "b:left", "x:left", "y:right"]);
  });
  it("moves a box up within its own column and into the full-width strip", () => {
    const l = base();
    moveInClassic(l, "b", { column: "left", before: "a" });
    expect(ids(l)).toEqual(["head:full", "b:left", "a:left", "x:right", "y:right"]);
    moveInClassic(l, "y", { column: "full", before: "head" });
    expect(ids(l)[0]).toBe("y:full");
  });
  it("goes to the end of the list when the column is empty", () => {
    const l = base();
    moveInClassic(l, "head", { column: "right", before: null });
    expect(ids(l)).toEqual(["a:left", "b:left", "x:right", "y:right", "head:right"]);
    moveInClassic(l, "a", { column: "full", before: null });
    expect(ids(l)[4]).toBe("a:full");
  });
  it("folds old order numbers into the list so nothing else jumps around", () => {
    const l = base();
    (l.containers[2].placement as any).order = -1; // "b" was shown first
    moveInClassic(l, "y", { column: "right", before: "x" });
    expect(ids(l)).toEqual(["b:left", "head:full", "a:left", "y:right", "x:right"]);
    expect(l.containers.some((c) => "order" in (c.placement ?? {}))).toBe(false);
  });
});
