import { describe, expect, it } from "vitest";
import {
  applyClassicOrder,
  canNest,
  classicSlot,
  moveIntoGroup,
  moveToPage,
  parentOf,
  setClassicColumn,
  setSplit,
  toSections,
  type ArrangeItem,
} from "../playground/arrange.js";
import { compileLayout } from "../src/compile.js";
import { renderBody } from "../src/render.js";
import type { ContainerInstance, Layout } from "../src/model.js";
import { fakeHooks, MEDIA } from "./helpers.js";
import { sampleData } from "./fixtures/classic-layout.js";

const opts = { hooks: fakeHooks, mediaOrigin: MEDIA };
const ids = (l: Layout) => l.containers.map((b) => `${b.id}:${(b.placement as any)?.column ?? "left"}`);
const base = (): Layout => ({
  version: 1,
  containers: [
    { id: "a", type: "box", placement: { column: "left" } },
    { id: "head", type: "box", placement: { column: "full" } },
    { id: "b", type: "box", placement: { column: "left" } },
    { id: "x", type: "box", placement: { column: "right" } },
    { id: "y", type: "box", placement: { column: "right" } },
  ],
});
/** Boxes as a page would draw them: 100px tall, 12px apart, each column stacked on its own. */
function drawn(l: Layout, skip: string): ArrangeItem[] {
  const copy = structuredClone(l);
  toSections(copy);
  const out: ArrangeItem[] = [];
  let sectionTop = 0, left = 0, right = 0;
  for (const b of copy.containers) {
    const col = (b.placement as any)?.column ?? "left";
    let top: number;
    if (col === "full") {
      top = Math.max(left, right, sectionTop);
      sectionTop = left = right = top + 112;
    } else if (col === "left") (top = left), (left += 112);
    else (top = right), (right += 112);
    if (b.id !== skip) out.push({ id: b.id, column: col, top, bottom: top + 100 });
  }
  return out;
}

describe("classic sections", () => {
  it("keeps an older page's look when full-width boxes start going anywhere", () => {
    const l = base();
    (l.containers[2].placement as any).order = -1; // "b" was shown first
    toSections(l);
    expect(ids(l)).toEqual(["head:full", "b:left", "a:left", "x:right", "y:right"]);
    expect(l.canvas?.fullWidth).toBe("anywhere");
    expect(l.containers.some((c) => "order" in (c.placement ?? {}))).toBe(false);
    // Already in sections: the list is the page order, so nothing moves.
    const again = structuredClone(l);
    toSections(again);
    expect(ids(again)).toEqual(ids(l));
  });

  it("moves a column box before another box in the other column", () => {
    const l = base();
    const slot = classicSlot(drawn(l, "a"), "a", "right", 112 + 112 + 5)!; // near y's top
    applyClassicOrder(l, "a", "right", slot.order);
    expect(ids(l)).toEqual(["head:full", "b:left", "x:right", "a:right", "y:right"]);
  });

  it("puts a full-width box between column boxes, splitting the section", () => {
    const l = base();
    toSections(l);
    // head on top, then a, b on the left and x, y on the right. Drag head down to the second row.
    const slot = classicSlot(drawn(l, "head"), "head", "full", 224)!;
    applyClassicOrder(l, "head", "full", slot.order);
    expect(ids(l)).toEqual(["a:left", "x:right", "head:full", "b:left", "y:right"]);
  });

  it("starts a new section below a full-width box at the bottom", () => {
    const l: Layout = { version: 1, canvas: { mode: "classic", fullWidth: "anywhere" }, containers: [
      { id: "a", type: "box", placement: { column: "left" } },
      { id: "wide", type: "box", placement: { column: "full" } },
    ] };
    const slot = classicSlot(drawn(l, "a"), "a", "right", 500)!;
    expect(slot.order).toEqual(["wide", "a"]);
    expect(slot.after).toBe(true);
  });

  it("turns a box full width and back without losing its place", () => {
    const l = base();
    setClassicColumn(l, "b", "full");
    expect(ids(l)).toEqual(["head:full", "a:left", "b:full", "x:right", "y:right"]);
    setClassicColumn(l, "b", "right");
    expect(ids(l)[2]).toBe("b:right");
  });

  it("keeps the column split in range, and drops it at the default", () => {
    const l = base();
    setSplit(l, 95);
    expect(l.canvas?.split).toBe(80);
    setSplit(l, 40);
    expect(l.canvas && "split" in l.canvas).toBe(false);
  });

  it("renders full-width boxes between sections, in page order", async () => {
    const c = await compileLayout({ version: 1, canvas: { mode: "classic", fullWidth: "anywhere", split: 30 }, containers: [
      { id: "a", type: "box", placement: { column: "left" } },
      { id: "x", type: "box", placement: { column: "right" } },
      { id: "mid", type: "box", placement: { column: "full" } },
      { id: "b", type: "box", placement: { column: "left" } },
    ] }, opts);
    const html = renderBody(c, sampleData, {});
    expect(html).toContain('class="sc-layout sc-classic sc-sections" style="--sc-width:800px;--sc-left:30fr;--sc-right:70fr"');
    const order = ["u-a", "u-x", "u-mid", "u-b"].map((id) => html.indexOf(`id="${id}"`));
    expect(order).toEqual([...order].sort((p, q) => p - q));
    expect(html.match(/class="sc-cols"/g)).toHaveLength(2);
  });

  it("renders older classic pages exactly as before", async () => {
    const c = await compileLayout(base(), opts);
    const html = renderBody(c, sampleData, {});
    expect(html).toContain('<main class="sc-layout sc-classic" style="--sc-width:800px"><div class="sc-full"><section');
    expect(html).not.toContain("sc-cols");
    expect(c.canvas.split).toBe(40);
  });

  it("clamps a junk split and ignores unknown full-width modes", async () => {
    const c = await compileLayout({ version: 1, canvas: { mode: "classic", split: 1e9, fullWidth: "sideways" as any }, containers: [] }, opts);
    expect(c.canvas.split).toBe(80);
    expect(c.canvas.fullWidth).toBe("top");
  });
});

describe("groups", () => {
  const nest = (): Layout => ({
    version: 1,
    containers: [
      { id: "g", type: "group", children: [{ id: "in", type: "box" }, { id: "g2", type: "group", children: [{ id: "deep", type: "box" }] }] },
      { id: "solo", type: "box", placement: { column: "right" }, rotate: 5 },
      { id: "other", type: "group" },
    ],
  });

  it("moves a page box into a group, dropping its page placement but keeping its tilt", () => {
    const l = nest();
    expect(moveIntoGroup(l, "solo", "g", "in")).toBe(true);
    const g = l.containers[0] as ContainerInstance;
    expect(g.children!.map((b) => b.id)).toEqual(["solo", "in", "g2"]);
    expect(g.children![0].placement).toBeUndefined();
    expect(g.children![0].rotate).toBe(5);
    expect(parentOf(l, "solo")?.id).toBe("g");
  });

  it("reorders boxes inside a group and moves them between groups", () => {
    const l = nest();
    moveIntoGroup(l, "in", "g", null);
    expect(l.containers[0].children!.map((b) => b.id)).toEqual(["g2", "in"]);
    moveIntoGroup(l, "in", "other", null);
    expect(l.containers[2].children!.map((b) => b.id)).toEqual(["in"]);
  });

  it("won't put a group inside itself or nest past three levels", () => {
    const l = nest();
    expect(canNest(l, "g", "g")).toBe(false);
    expect(canNest(l, "g", "g2")).toBe(false);
    // g2 holds a box, so it takes two levels: under "other" (on the page) that makes three.
    expect(canNest(l, "g2", "other")).toBe(true);
    expect(canNest(l, "deep", "g2")).toBe(true);
    // An empty group fits inside g2, but not once it holds a box (four levels).
    expect(canNest(l, "other", "g2")).toBe(true);
    moveIntoGroup(l, "solo", "other", null);
    expect(canNest(l, "other", "g2")).toBe(false);
    expect(canNest(l, "solo", "in")).toBe(false); // not a group
    expect(moveIntoGroup(l, "g", "g2", null)).toBe(false);
  });

  it("moves a box out of a group onto the page", () => {
    const l = nest();
    moveToPage(l, "deep", { column: "left" }, 1);
    expect(l.containers.map((b) => b.id)).toEqual(["g", "deep", "solo", "other"]);
    expect(l.containers[1].placement).toEqual({ column: "left" });
    expect(l.containers[0].children![1].children).toEqual([]);
  });
});
