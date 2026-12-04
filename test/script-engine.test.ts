import { describe, expect, it } from "vitest";
import { checkSyntax, createEngine, type Command } from "../src/script/engine.js";
import { DEFAULT_SCRIPT_LIMITS, isInteractable, normalizeLimits, type ScriptLimits } from "../src/script/limits.js";

function run(source: string, limits: Partial<ScriptLimits> = {}) {
  const cmds: Command[] = [];
  const timers = new Map<number, { sec: number; repeat: boolean }>();
  let stopped: string | null = null;
  let clock = 0;
  const engine = createEngine(source, { ...DEFAULT_SCRIPT_LIMITS, ...limits }, {
    emit: (c) => cmds.push(c),
    now: () => clock,
    random: () => 0.5,
    setTimer: (id, sec, repeat) => timers.set(id, { sec, repeat }),
    clearTimer: (id) => timers.delete(id),
    stopped: (r) => (stopped = r),
  });
  const error = engine.start();
  return { engine, cmds, timers, error, get stopped() { return stopped; }, tick: (s: number) => (clock += s) };
}
const ops = (cmds: Command[]) => cmds.map((c) => c.op);

describe("Lua profile scripts: the API", () => {
  it("turns box calls into plain commands", () => {
    const r = run(`
      local star = box("star")
      star:move_to(10, 20, { time = 0.2, ease = "bounce" }):set_text("hi " .. 3)
      star:hide(); star:show(); star:fade(0.5); star:spin(90, 1); star:scale(2); star:set_image(2)
      star:set_style("color", "hotpink")
      print("score", 1 + 1)
    `);
    expect(r.error).toBeNull();
    expect(r.cmds).toEqual([
      { op: "move", box: "star", x: 10, y: 20, time: 0.2, ease: "bounce" },
      { op: "text", box: "star", text: "hi 3" },
      { op: "hide", box: "star" },
      { op: "show", box: "star" },
      { op: "fade", box: "star", to: 0.5, time: 0.5 },
      { op: "spin", box: "star", deg: 90, time: 1 },
      { op: "scale", box: "star", n: 2, time: 0.5 },
      { op: "image", box: "star", n: 2 },
      { op: "style", box: "star", prop: "color", value: "hotpink" },
      { op: "log", text: "score 2" },
    ]);
  });

  it("runs click handlers and timers, and stops one-shot timers after they fire", () => {
    const r = run(`
      local n = 0
      box("btn"):on("click", function(b) n = n + 1; b:set_text("clicked " .. n) end)
      after(1, function() box("btn"):set_text("later") end)
      every(0.5, function() n = n + 10 end)
    `);
    expect(r.cmds).toEqual([{ op: "listen", box: "btn", event: "click" }]);
    expect([...r.timers.entries()]).toEqual([[1, { sec: 1, repeat: false }], [2, { sec: 0.5, repeat: true }]]);
    r.engine.event("btn", "click");
    r.engine.timer(1);
    r.engine.timer(1); // already fired: ignored
    r.engine.timer(2);
    r.engine.event("btn", "click");
    expect(r.cmds.slice(1)).toEqual([
      { op: "text", box: "btn", text: "clicked 1" },
      { op: "text", box: "btn", text: "later" },
      { op: "text", box: "btn", text: "clicked 12" },
    ]);
  });

  it("gives scripts the mouse, keys, box bounds, random numbers and the high-score board", () => {
    const r = run(`
      on_key(function(k) box("k"):set_text(k) end)
      scores.on_update(function(list) box("top"):set_text(list[1].name .. " " .. list[1].score) end)
      every(1, function()
        local x, y = mouse()
        local bx, by, bw, bh = box("game"):bounds()
        box("m"):set_text(x .. "," .. y .. " " .. bx .. "," .. bw .. " " .. random(1, 10) .. " " .. math.random(4))
      end)
    `);
    r.engine.key("ArrowUp");
    r.engine.key("<script>"); // not a key name: ignored
    r.engine.mouse(12.4, 30);
    r.engine.bounds({ game: { x: 5, y: 6, w: 300, h: 200 } });
    r.engine.timer(1);
    r.engine.scores([{ name: "Pal", score: 42 }]);
    expect(r.cmds.filter((c) => c.op === "text")).toEqual([
      { op: "text", box: "k", text: "ArrowUp" },
      { op: "text", box: "m", text: "12,30 5,300 6 3" },
      { op: "text", box: "top", text: "Pal 42" },
    ]);
  });

  it("submits scores as whole numbers", () => {
    const r = run(`scores.submit(41.6)`);
    expect(r.cmds).toEqual([{ op: "score", n: 42 }]);
  });

  it("reports syntax and runtime errors with line numbers", () => {
    expect(checkSyntax("local x = ")).toMatch(/^line 1: /);
    expect(checkSyntax("box('a'):show()")).toBeNull();
    const r = run("local t = nil\nt.x = 1");
    expect(r.error).toMatch(/^line 2: attempt to index/);
    expect(r.cmds).toEqual([{ op: "log", text: expect.stringMatching(/^Error: line 2/) }]);
  });

  it("knows the interactable tag", () => {
    expect(isInteractable("--@interactable\nbox('a'):show()")).toBe(true);
    expect(isInteractable("-- @interactable game")).toBe(true);
    expect(isInteractable("box('a'):show() --@interactable later")).toBe(false);
    expect(isInteractable("box('a'):show()")).toBe(false);
  });
});

describe("Lua profile scripts: the sandbox", () => {
  it.each([
    ["io", "io.write('x')"],
    ["os", "os.execute('ls')"],
    ["require", "require('os')"],
    ["load", "load('return 1')()"],
    ["loadstring", "loadstring('return 1')()"],
    ["dofile", "dofile('/etc/passwd')"],
    ["debug", "debug.getregistry()"],
    ["package", "package.loadlib('x', 'y')"],
    ["string.dump", "string.dump(print)"],
    ["collectgarbage", "collectgarbage('count')"],
    ["hidden natives", "__emit('score', 999)"],
    ["js interop", "js.global.alert(1)"],
  ])("has no %s", (_name, code) => {
    const r = run(code);
    expect(r.error).toMatch(/attempt to (call|index) a nil value/);
    expect(r.cmds.filter((c) => c.op !== "log")).toEqual([]);
  });

  it("refuses precompiled bytecode", () => {
    const r = run("\x1bLua\x53\x00");
    expect(r.error).toMatch(/binary chunk|attempt to load/);
  });

  it("stops a loop that never ends", () => {
    const r = run("while true do end");
    expect(r.error).toMatch(/took too long/);
    expect(r.stopped).toMatch(/took too long/);
    expect(r.engine.running).toBe(false);
  });

  it("pauses a script whose callbacks keep running out of time", () => {
    const r = run(`box("b"):on("click", function() while true do end end)`, { strikes: 2 });
    r.engine.event("b", "click");
    expect(r.engine.running).toBe(true);
    r.engine.event("b", "click");
    expect(r.engine.running).toBe(false);
    expect(r.stopped).toMatch(/took too long/);
    r.engine.event("b", "click"); // nothing runs any more
  });

  it("can't escape the budget with coroutines or pcall", () => {
    const r = run(`
      local co = coroutine.wrap(function() while true do end end)
      local ok = pcall(co)
      box("x"):set_text(tostring(ok))
      while true do end
    `);
    expect(r.error).toMatch(/took too long/);
  });

  it("drops bad box names and silly numbers instead of passing them on", () => {
    const r = run(`
      box("../etc"):show(); box("Star"):show(); box("<b>"):set_text("x")
      box("ok"):move_to(1/0, 5); box("ok"):move_to(1e9, -1e9)
      box("ok"):fade(5); box("ok"):set_text(string.rep("a", 2000))
    `);
    expect(r.cmds).toEqual([
      { op: "move", box: "ok", x: 10000, y: -10000, time: 0, ease: "ease" },
      { op: "fade", box: "ok", to: 1, time: 0.5 },
      { op: "text", box: "ok", text: "a".repeat(500) },
    ]);
  });

  it("refuses unknown events and too many timers", () => {
    expect(run(`box("a"):on("mouseover", function() end)`).error).toMatch(/knows "click", "hover" and "leave"/);
    expect(run(`for i = 1, 60 do every(1, function() end) end`).error).toMatch(/too many timers/);
  });

  it("limits how many commands go out each second", () => {
    const r = run(`for i = 1, 50 do box("a"):show() end`, { commandsPerSecond: 10 });
    expect(r.cmds).toHaveLength(10);
    r.tick(1.1);
    r.engine.timer(99); // unknown timer: nothing
    expect(r.cmds).toHaveLength(10);
  });

  it("refuses scripts over the size limit", () => {
    const r = run("-- " + "x".repeat(2000), { maxBytes: 1024 });
    expect(r.error).toMatch(/bigger than 1 KB/);
  });

  it("clamps limits that come from settings", () => {
    expect(normalizeLimits({ instructionsPerCall: 1e12, minInterval: 0, maxText: "12" as unknown as number })).toMatchObject({
      instructionsPerCall: 5_000_000,
      minInterval: 0.016,
      maxText: 12,
    });
    expect(normalizeLimits(null)).toEqual(DEFAULT_SCRIPT_LIMITS);
  });
});
