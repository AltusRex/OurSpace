import { describe, expect, it } from "vitest";
import { renameCopy } from "../playground/store.js";
import { compileLayout } from "../src/compile.js";
import type { Layout } from "../src/model.js";
import { checkSyntax, createEngine, type Command } from "../src/script/engine.js";
import { DEFAULT_SCRIPT_LIMITS } from "../src/script/limits.js";
import { READY_BOXES } from "../src/script/ready-boxes.js";
import { fakeHooks, MEDIA } from "./helpers.js";

describe("ready-made boxes", () => {
  it.each(Object.keys(READY_BOXES))("%s has a working script and compiles cleanly", async (key) => {
    const { box } = READY_BOXES[key];
    expect(box.script).toBeTruthy();
    expect(checkSyntax(box.script!)).toBeNull();
    for (const mode of ["classic", "free"] as const) {
      const copy = structuredClone(box);
      if (mode === "classic") delete copy.placement;
      const layout: Layout = { version: 1, canvas: { mode }, containers: [copy] };
      const c = await compileLayout(layout, { hooks: fakeHooks, mediaOrigin: MEDIA });
      expect(c.diagnostics).toEqual([]);
      expect(c.boxScripts?.[0]).toEqual({ box: box.id, script: box.script });
    }
  });

  it("two copies of the bouncing logo each move their own logo", () => {
    const copy = structuredClone(READY_BOXES["bouncing-logo"].box);
    renameCopy(copy, new Set(["bouncer", "logo"]));
    expect(copy.children![0].id).toBe("logo-2");
    expect(copy.script).toContain('box("logo-2")');
  });
});

describe("all_boxes()", () => {
  it("lists every box top to bottom, then left to right", () => {
    const cmds: Command[] = [];
    const e = createEngine('for _, b in ipairs(all_boxes()) do b:hide() end', DEFAULT_SCRIPT_LIMITS, {
      emit: (c) => cmds.push(c), now: () => 0, random: () => 0.5, setTimer: () => {}, clearTimer: () => {}, stopped: () => {},
    });
    e.bounds({ c: { x: 0, y: 200, w: 10, h: 10 }, b: { x: 300, y: 0, w: 10, h: 10 }, a: { x: 0, y: 0, w: 10, h: 10 } }, { w: 800, h: 600 });
    expect(e.start()).toBeNull();
    expect(cmds.map((c) => (c as { box: string }).box)).toEqual(["a", "b", "c"]);
  });
});
