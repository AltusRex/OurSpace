import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { compileLayout } from "../src/compile.js";
import { renderBody } from "../src/render.js";
import { readLayoutFile, toLayoutFile, compareVersions } from "../src/layoutfile.js";
import { SPACECSS_VERSION } from "../src/version.js";
import { fakeHooks, MEDIA } from "./helpers.js";
import { sampleData } from "./fixtures/classic-layout.js";

const opts = { hooks: fakeHooks, mediaOrigin: MEDIA };

describe("free placement", () => {
  it("places boxes at exact pixel positions, sizes, layers and angles", async () => {
    const c = await compileLayout(
      { version: 1, canvas: { mode: "free", width: 900 }, containers: [
        { id: "a", type: "box", placement: { x: 40, y: 300, w: 250, h: 120, z: 3, rotate: -4 } },
        { id: "b", type: "box", placement: { x: 500, y: 20, w: 300, h: 200 } },
      ] },
      opts,
    );
    expect(c.css).toContain(".sc-root #u-a{left:40px;top:300px;width:250px;height:120px;z-index:3}");
    expect(c.css).toContain(".sc-root #u-a{rotate:-4deg}");
    expect(c.css).toContain(".sc-root #u-b{left:500px;top:20px;width:300px;height:200px;z-index:0}");
    expect(c.canvas.height).toBe(436);
    // Reading order for phones: top to bottom.
    expect(c.containers.map((x) => x.id)).toEqual(["b", "a"]);
    expect(renderBody(c, sampleData, {})).toContain('class="sc-layout sc-free" style="--sc-width:900px;--sc-height:436px"');
  });
  it("clamps boxes into the canvas and rejects junk numbers", async () => {
    const c = await compileLayout(
      { version: 1, canvas: { mode: "free", width: 600 }, containers: [
        { id: "a", type: "box", placement: { x: 5000, y: -50, w: 99999, h: 1, z: 900, rotate: 720 } },
        { id: "b", type: "box", placement: { x: "1;}" as any, y: NaN, w: 100, h: 100 } },
      ] },
      opts,
    );
    expect(c.css).toContain("#u-a{left:0px;top:0px;width:600px;height:24px;z-index:100}");
    expect(c.css).toContain("#u-a{rotate:180deg}");
    expect(c.css).toContain("#u-b{left:0px;top:0px;width:100px;height:100px;z-index:0}");
  });
  it("stacks boxes without a placement instead of overlapping them", async () => {
    const c = await compileLayout(
      { version: 1, canvas: { mode: "free" }, containers: [{ id: "a", type: "box" }, { id: "b", type: "box" }] },
      opts,
    );
    expect(c.css).toContain("#u-a{left:0px;top:0px;width:400px;height:200px");
    expect(c.css).toContain("#u-b{left:0px;top:216px;width:400px;height:200px");
  });
  it("keeps group children in their group's flow", async () => {
    const c = await compileLayout(
      { version: 1, canvas: { mode: "free" }, containers: [
        { id: "g", type: "group", placement: { x: 0, y: 0, w: 500, h: 300 }, children: [{ id: "kid", type: "box", placement: { x: 999, y: 999, w: 10, h: 10 } }] },
      ] },
      opts,
    );
    expect(c.css).not.toContain("#u-kid{left");
  });
});

describe("layout files", () => {
  it("round-trips through save and load", () => {
    const layout = { version: 1 as const, containers: [{ id: "a", type: "box" }], css: "p{color:red}" };
    const file = toLayoutFile(layout, new Date("2026-12-03T00:00:00Z"));
    expect(file).toEqual({ format: "ourspace-layout", savedWith: SPACECSS_VERSION, savedAt: "2026-12-03T00:00:00.000Z", layout });
    const r = readLayoutFile(JSON.stringify(file));
    expect(r.ok).toBe(true);
    expect(r.age).toBe(0);
    expect(r.layout).toEqual(layout);
    expect(r.notes).toEqual([]);
  });
  it("flags files from older and newer versions", () => {
    const older = readLayoutFile({ format: "ourspace-layout", savedWith: "0.1.0", layout: { version: 1, containers: [] } });
    expect(older.age).toBe(-1);
    expect(older.notes[0]).toMatch(/Saved with version 0.1.0; checked and upgraded/);
    const newer = readLayoutFile({ format: "ourspace-layout", savedWith: "9.0.0", layout: { version: 1, containers: [] } });
    expect(newer.age).toBe(1);
    expect(newer.notes[0]).toMatch(/newer version/);
  });
  it("accepts a bare layout and rejects junk", () => {
    expect(readLayoutFile({ version: 1, containers: [] }).ok).toBe(true);
    expect(readLayoutFile("not json").ok).toBe(false);
    expect(readLayoutFile({ hello: 1 }).ok).toBe(false);
    expect(readLayoutFile([]).ok).toBe(false);
  });
  it("migrates old free placements that used `layer`", () => {
    const r = readLayoutFile({ version: 1, containers: [{ id: "a", type: "box", placement: { x: 1, y: 2, w: 30, h: 40, layer: 5 } }] });
    expect(r.layout!.containers[0].placement).toEqual({ x: 1, y: 2, w: 30, h: 40, z: 5 });
  });
  it("compares versions numerically", () => {
    expect(compareVersions("0.10.0", "0.9.9")).toBeGreaterThan(0);
    expect(compareVersions("1.0", "1.0.0")).toBe(0);
  });
  it("keeps the engine version in step with package.json", () => {
    expect(SPACECSS_VERSION).toBe(JSON.parse(readFileSync("package.json", "utf8")).version);
  });
});
