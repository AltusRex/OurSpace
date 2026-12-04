import { describe, expect, it } from "vitest";
import { starterReplaces, withStarter } from "../playground/script-tab.js";
import { compileLayout } from "../src/compile.js";
import type { Layout } from "../src/model.js";
import { checkSyntax } from "../src/script/engine.js";
import { playBox } from "../src/script/limits.js";
import { SCRIPT_STARTERS } from "../src/script/starters.js";
import { fakeHooks, MEDIA } from "./helpers.js";

const classic: Layout = { version: 1, containers: [{ id: "about", type: "blurbs", placement: { column: "left" } }] };
const free: Layout = { version: 1, canvas: { mode: "free" }, containers: [{ id: "about", type: "blurbs", placement: { x: 10, y: 10, w: 300, h: 400 } }] };

describe("script starters", () => {
  it.each(Object.keys(SCRIPT_STARTERS))("%s compiles cleanly in classic and free layouts", async (key) => {
    expect(checkSyntax(SCRIPT_STARTERS[key].script)).toBeNull();
    for (const base of [classic, free]) {
      const c = await compileLayout(withStarter(base, key), { hooks: fakeHooks, mediaOrigin: MEDIA });
      expect(c.diagnostics).toEqual([]);
      const s = SCRIPT_STARTERS[key];
      if (s.scriptBox) {
        expect(c.script).toBeUndefined();
        expect(c.boxScripts).toEqual([{ box: s.scriptBox, script: s.script }]);
      } else {
        expect(c.script).toBe(s.script);
        expect(c.boxScripts).toBeUndefined();
      }
    }
  });

  it("keeps the whole game in one box, so the star can't drag a column around", () => {
    const game = withStarter(classic, "catch-the-star").containers.find((b) => b.id === "game")!;
    expect(game.type).toBe("group");
    expect(game.placement).toBeUndefined();
    const star = game.children!.find((b) => b.id === "star")!;
    expect(star.style).toMatchObject({ width: "48px", height: "48px", padding: "0" });
    expect(star.props).toEqual({ html: "★" });
    // The script lives on the game box, so its Play button covers the game.
    expect(game.script).toBe(SCRIPT_STARTERS["catch-the-star"].script);
    expect(playBox(game.script!)).toBeNull();
  });

  it("puts new boxes below what's already on a free canvas", () => {
    const next = withStarter(free, "catch-the-star");
    const game = next.containers.find((b) => b.id === "game")!.placement as { y: number };
    expect(game.y).toBeGreaterThanOrEqual(410);
  });

  it("replaces an old game built from loose boxes, and keeps boxes the starter can reuse", () => {
    const old: Layout = {
      version: 1,
      containers: [
        { id: "game", type: "box", props: { html: "<p>old</p>" } },
        { id: "star", type: "box", props: { html: "<p>★</p>" } },
        { id: "score-label", type: "box" },
        { id: "scores", type: "high-scores", props: { count: 3 } },
      ],
    };
    expect(starterReplaces(old, "catch-the-star").sort()).toEqual(["game", "score-label", "star"]);
    const next = withStarter(old, "catch-the-star");
    expect(next.containers.map((b) => b.id)).toEqual(["scores", "game"]);
    expect(next.containers[0].props).toEqual({ count: 3 });
    // Picking it again keeps the game you already have, with your changes.
    expect(starterReplaces(next, "catch-the-star")).toEqual([]);
  });

  it("reads the Play box name only from the tag line", () => {
    expect(playBox("--@interactable game\nprint(1)")).toBe("game");
    expect(playBox("--@interactable\nprint(1)")).toBeNull();
    expect(playBox("-- @interactable  my-box ")).toBe("my-box");
    expect(playBox("--@interactable Game")).toBeNull();
    expect(playBox('print("--@interactable game")')).toBeNull();
  });
});
