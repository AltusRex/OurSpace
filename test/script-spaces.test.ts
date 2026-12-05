import { describe, expect, it } from "vitest";
import { compileLayout } from "../src/compile.js";
import { createEngine, type Command } from "../src/script/engine.js";
import { DEFAULT_SCRIPT_LIMITS } from "../src/script/limits.js";
import { declaredSpaceNames, mergeSpaceTags, parseSpaceTags, spaceTagProblems } from "../src/script/spaces.js";
import { renderProfileDocument } from "../src/render.js";
import { fakeHooks, MEDIA } from "./helpers.js";

function run(source: string) {
  const cmds: Command[] = [];
  const engine = createEngine(source, DEFAULT_SCRIPT_LIMITS, {
    emit: (c) => cmds.push(c),
    now: () => 0,
    random: () => 0.5,
    setTimer: () => {},
    clearTimer: () => {},
    stopped: () => {},
  });
  const error = engine.start();
  return { engine, cmds, error };
}

describe("space tags", () => {
  it("reads hosted and joined spaces from the header", () => {
    const t = parseSpaceTags("--@interactable\n--@space starboard board\n-- @join AltusRex/StarBoard\n--@join pal/other\n--@join pal/other\n");
    expect(t.hosts).toEqual([{ name: "starboard", kind: "board" }]);
    expect(t.joins).toEqual([
      { host: "altusrex", name: "starboard" },
      { host: "pal", name: "other" },
    ]);
    expect([...declaredSpaceNames(t)]).toEqual(["starboard", "altusrex/starboard", "pal/other"]);
  });

  it("skips malformed tags and says why", () => {
    const src = '--@space "><script> board\n--@space chat channel\n--@join starboard\n--@join a/b/c\n';
    const t = parseSpaceTags(src);
    expect(t.hosts).toEqual([{ name: "chat", kind: "channel" }]);
    expect(t.joins).toEqual([]);
    const problems = spaceTagProblems(src).join("\n");
    expect(problems).toMatch(/lowercase letters/);
    expect(problems).toMatch(/a "board", a "store" or a "counter"/);
    expect(problems).toMatch(/name the host too/);
  });

  it("merges tags across a profile's scripts", () => {
    const t = mergeSpaceTags(["--@space a board", "--@space a board\n--@join pal/b", "--@join pal/b"]);
    expect(t.hosts).toHaveLength(1);
    expect(t.joins).toHaveLength(1);
  });

  it("ignores tags that aren't at the start of a line", () => {
    expect(parseSpaceTags('print("--@join pal/b")').joins).toEqual([]);
  });
});

describe("space() in Lua", () => {
  it("submits to a declared board and receives its updates", () => {
    const r = run(`--@join pal/starboard
      local b = space("pal/starboard")
      b:on_update(function(top) print(#top, top[1].name, top[1].score) end)
      b:submit(12.4)
      print(tostring(b), #b:top())`);
    expect(r.error).toBeNull();
    expect(r.cmds).toContainEqual({ op: "space", space: "pal/starboard", n: 12 });
    r.cmds.length = 0;
    r.engine.space("pal/starboard", { kind: "board", top: [{ name: "Joe", score: 40 }] });
    expect(r.cmds).toEqual([{ op: "log", text: "1 Joe 40" }]);
  });

  it("space() with no name means the one declared space", () => {
    const r = run(`--@space starboard board
      space():submit(3)`);
    expect(r.error).toBeNull();
    expect(r.cmds).toEqual([{ op: "space", space: "starboard", n: 3 }]);
  });

  it("refuses spaces the header didn't declare", () => {
    const r = run(`--@join pal/starboard
      space("joe/starboard"):submit(1)`);
    expect(r.error).toMatch(/needs a line at the top of the script/);
    expect(r.cmds.filter((c) => c.op === "space")).toEqual([]);
    expect(run("space():submit(1)").error).toMatch(/--@join/);
    expect(run("--@join pal/a\n--@join pal/b\nspace():submit(1)").error).toMatch(/needs a name/);
  });

  it("can't reach the native emit to forge a space command", () => {
    const r = run(`--@join pal/starboard
      print(type(__emit), type(emit))`);
    expect(r.cmds).toEqual([{ op: "log", text: "nil nil" }]);
  });

  it("ignores updates for boards it didn't declare", () => {
    const r = run(`--@join pal/starboard
      space():on_update(function() print("updated") end)`);
    r.cmds.length = 0;
    r.engine.space("joe/other", { kind: "board", top: [{ name: "x", score: 1 }] });
    expect(r.cmds).toEqual([]);
  });
});

describe("High scores box for a shared board", () => {
  it("shows the shared board's rows and marks the box with its full name", async () => {
    const c = await compileLayout(
      { version: 1, containers: [{ id: "b", type: "high-scores", props: { count: 5, space: "starboard" } }], script: "--@space starboard board\nspace():submit(1)" },
      { hooks: fakeHooks, mediaOrigin: MEDIA },
    );
    expect(c.diagnostics).toEqual([]);
    const doc = renderProfileDocument(
      c,
      {
        user: { name: "Writer" },
        scores: [{ name: "Own", url: "https://site.test/u/own", score: 1 }],
        spaceBoards: [{ space: "writer/starboard", names: ["starboard", "writer/starboard"], scores: [{ name: "Joe <b>", url: "https://site.test/u/joe", score: 9 }] }],
      },
      { mediaOrigin: MEDIA, script: { runtimeUrl: "https://content.test/rt/lua-runtime.js", limits: DEFAULT_SCRIPT_LIMITS } },
    );
    expect(doc).toContain('data-space="writer/starboard"');
    expect(doc).toContain("Joe &lt;b&gt;");
    expect(doc).not.toContain(">Own<");
    // The runtime gets the board as data, by every name the scripts may use.
    expect(doc).toContain('data-boards="[{&quot;names&quot;:[&quot;starboard&quot;,&quot;writer/starboard&quot;]');
  });

  it("warns about a malformed board name", async () => {
    const c = await compileLayout({ version: 1, containers: [{ id: "b", type: "high-scores", props: { space: "Not A Board!" } }] }, { hooks: fakeHooks, mediaOrigin: MEDIA });
    expect(c.diagnostics.map((d) => d.message).join()).toMatch(/Shared board/);
    expect(c.containers[0].props.space).toBe("");
  });
});

describe("stores and counters in Lua", () => {
  it("sets the visitor's own store entries and reads the shared ones", () => {
    const r = run(`--@join pal/moods
      local s = space()
      s:on_change(function(list) print("changed", #list) end)
      s:set("mood", "happy"); s:set("level", 3); s:set("ok", true); s:set("mood", nil)
      print(s:get("mood"), s:mine("mood"), #s:entries())`);
    expect(r.error).toBeNull();
    expect(r.cmds.filter((c) => c.op === "space-set")).toEqual([
      { op: "space-set", space: "pal/moods", key: "mood", value: "happy" },
      { op: "space-set", space: "pal/moods", key: "level", value: 3 },
      { op: "space-set", space: "pal/moods", key: "ok", value: true },
      { op: "space-set", space: "pal/moods", key: "mood", value: null },
    ]);
    r.cmds.length = 0;
    r.engine.space("pal/moods", { kind: "store", entries: [{ key: "mood", value: "emo" }, { key: "mood", value: "happy", mine: true }] });
    expect(r.cmds).toEqual([{ op: "log", text: "changed 2" }]);
  });

  it("finds the newest entry with get() and the visitor's own with mine()", () => {
    const r = run(`--@join pal/moods
      local s = space()
      s:on_change(function() print(s:get("mood"), s:mine("mood"), s:get("nope")) end)`);
    r.engine.space("pal/moods", { kind: "store", entries: [{ key: "mood", value: "emo" }, { key: "mood", value: "happy", mine: true }] });
    expect(r.cmds).toEqual([{ op: "log", text: "emo happy nil" }]);
  });

  it("refuses bad keys and values", () => {
    expect(run(`--@join pal/m\nspace():set("<b>", 1)`).error).toMatch(/needs a key/);
    expect(run(`--@join pal/m\nspace():set("${"k".repeat(41)}", 1)`).error).toMatch(/needs a key/);
    expect(run(`--@join pal/m\nspace():set("k", {})`).error).toMatch(/stores text, a number/);
    const long = run(`--@join pal/m\nspace():set("k", string.rep("x", 500))`);
    expect((long.cmds[0] as { value: string }).value).toHaveLength(200);
  });

  it("adds to a counter in small steps", () => {
    const r = run(`--@space hugs counter
      local c = space()
      c:add(); c:add(5); c:add(1000); c:add(0); c:add(-2)
      c:on_change(function(n) print("now", n, c:value()) end)`);
    expect(r.cmds.filter((c) => c.op === "space-add").map((c) => (c as { n: number }).n)).toEqual([1, 5, 100, -2]);
    r.cmds.length = 0;
    r.engine.space("hugs", { kind: "counter", value: 42 });
    expect(r.cmds).toEqual([{ op: "log", text: "now 42 42" }]);
  });

  it("cleans space data from outside before a script sees it", async () => {
    const { cleanSpaceData } = await import("../src/script/spaces.js");
    expect(cleanSpaceData({ kind: "store", entries: [{ key: "<x>", value: 1 }, { key: "a", value: { evil: 1 } }, { key: "b", value: "y".repeat(300), mine: "yes" }] })).toEqual({
      kind: "store",
      entries: [{ key: "b", value: "y".repeat(200) }],
    });
    expect(cleanSpaceData({ kind: "counter", value: "9" })).toEqual({ kind: "counter", value: 0 });
    expect(cleanSpaceData({ kind: "chat" })).toBeNull();
    expect(cleanSpaceData(null)).toBeNull();
  });
});
