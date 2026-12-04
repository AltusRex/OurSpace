import { describe, expect, it } from "vitest";
import { scriptTargets, withScript, withStarter } from "../playground/script-tab.js";
import { renameCopy } from "../playground/store.js";
import { compileLayout, layoutHasScript } from "../src/compile.js";
import type { ContainerInstance, Layout } from "../src/model.js";
import { contentSecurityPolicy, hasScripts, profileSandbox, renderProfileDocument } from "../src/render.js";
import { createEngine, type Command } from "../src/script/engine.js";
import { DEFAULT_SCRIPT_LIMITS } from "../src/script/limits.js";
import { fakeHooks, MEDIA } from "./helpers.js";

const script = { runtimeUrl: "https://content.test/rt/lua-runtime.js", limits: DEFAULT_SCRIPT_LIMITS };
const compile = (l: Layout, extra = {}) => compileLayout(l, { hooks: fakeHooks, mediaOrigin: MEDIA, ...extra });

function engine(src: string, owner?: string) {
  const cmds: Command[] = [];
  const e = createEngine(src, DEFAULT_SCRIPT_LIMITS, { emit: (c) => cmds.push(c), now: () => 0, random: () => 0.5, setTimer: () => {}, clearTimer: () => {}, stopped: () => {} }, owner);
  return { error: e.start(), cmds };
}

describe("scripts on boxes", () => {
  it("gives a box script its box as self", () => {
    const r = engine('self:spin(90, 1); self:set_text(self.name)', "star");
    expect(r.error).toBeNull();
    expect(r.cmds).toEqual([
      { op: "spin", box: "star", deg: 90, time: 1 },
      { op: "text", box: "star", text: "star" },
    ]);
    // A profile-wide script has no self, and a bad owner name never becomes one.
    expect(engine("self:hide()").error).toMatch(/self/);
    expect(engine("self:hide()", "Bad Name!").error).toMatch(/self/);
  });

  it("compiles every box's script, in page order, under one shared budget", async () => {
    const layout: Layout = {
      version: 1,
      script: "print('page')",
      containers: [
        { id: "a", type: "box", script: "self:hide()" },
        { id: "g", type: "group", children: [{ id: "b", type: "box", script: "--@interactable\nself:show()" }] },
        { id: "gone", type: "box", hidden: true, script: "print(1)" },
        { id: "blank", type: "box", script: "   " },
      ],
    };
    const c = await compile(layout);
    expect(c.script).toBe("print('page')");
    expect(c.boxScripts).toEqual([
      { box: "a", script: "self:hide()" },
      { box: "b", script: "--@interactable\nself:show()" },
    ]);
    expect(hasScripts(c)).toBe(true);
    expect(layoutHasScript(layout)).toBe(true);
    expect(layoutHasScript({ ...layout, script: "", containers: [{ id: "g", type: "group", children: [{ id: "b", type: "box", script: "x()" }] }] })).toBe(true);
    expect(layoutHasScript({ version: 1, containers: [{ id: "a", type: "box", script: " " }] })).toBe(false);

    const tight = await compile(layout, { maxScriptBytes: 20 });
    expect(tight.script).toBe("print('page')");
    expect(tight.boxScripts).toBeUndefined();
    expect(tight.diagnostics.filter((d) => d.source === "script").length).toBe(2);
    const few = await compile(layout, { maxScripts: 2 });
    expect(few.boxScripts).toEqual([{ box: "a", script: "self:hide()" }]);
    expect(few.diagnostics.some((d) => /at most 2 scripts/.test(d.message))).toBe(true);
  });

  it("renders box scripts as escaped data, and turns scripts on only when there are any", async () => {
    const evil = `print("\\"><script>alert(1)</script>")`;
    const c = await compile({ version: 1, containers: [{ id: "a", type: "box", script: evil }] });
    expect(c.script).toBeUndefined();
    const doc = renderProfileDocument(c, { user: { name: "x" } }, { mediaOrigin: MEDIA, script });
    expect(doc.match(/<script/g)).toHaveLength(1);
    const attr = /data-boxes="([^"]*)"/.exec(doc)![1];
    expect(attr).not.toMatch(/[<>"]/);
    expect(JSON.parse(attr.replace(/&#34;/g, '"').replace(/&quot;/g, '"').replace(/&#60;/g, "<").replace(/&#62;/g, ">").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/&#38;/g, "&"))).toEqual([{ box: "a", script: evil }]);
    expect(contentSecurityPolicy(c, MEDIA, script)).toContain(`script-src ${script.runtimeUrl}`);
    expect(profileSandbox(c, hasScripts(c))).toContain("allow-scripts");
    const none = await compile({ version: 1, containers: [{ id: "a", type: "box" }] });
    expect(hasScripts(none)).toBe(false);
    expect(contentSecurityPolicy(none, MEDIA, script)).toContain("script-src 'none'");
  });
});

describe("editing scripts on boxes", () => {
  const base: Layout = { version: 1, containers: [{ id: "a", type: "box" }], script: "print(1)" };

  it("edits one script without touching the others", () => {
    const one = withScript(base, "a", "self:hide()");
    expect(one.script).toBe("print(1)");
    expect(one.containers[0].script).toBe("self:hide()");
    expect(scriptTargets(one).map((t) => t.target)).toEqual(["", "a"]);
    const cleared = withScript(withScript(one, "a", ""), "", "");
    expect(cleared.script).toBeUndefined();
    expect(cleared.containers[0].script).toBeUndefined();
  });

  it("lets starters live side by side, each on its own box", () => {
    let l = withStarter(base, "catch-the-star");
    l = withStarter(l, "sparkles");
    l = withStarter(l, "fortune");
    expect(l.script).toBe("print(1)");
    expect(scriptTargets(l).map((t) => t.target)).toEqual(["", "game", "spark1", "fortune"]);
  });

  it("points a copied box's script at the copy's own boxes", () => {
    const game: ContainerInstance = {
      id: "game",
      type: "group",
      script: 'local s = box("star"); box(\'score-label\'):set_text("x"); box("other"):hide()',
      children: [{ id: "star", type: "box" }, { id: "score-label", type: "box" }],
    };
    const copy = structuredClone(game);
    renameCopy(copy, new Set(["game", "star", "score-label", "other"]));
    expect(copy.id).toBe("game-2");
    expect(copy.children!.map((b) => b.id)).toEqual(["star-2", "score-label-2"]);
    expect(copy.script).toBe('local s = box("star-2"); box(\'score-label-2\'):set_text("x"); box("other"):hide()');
  });
});
