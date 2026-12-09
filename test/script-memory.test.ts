/** Resource limits a profile script can't get around: memory, and slow pattern matching. */
import { describe, expect, it } from "vitest";
import { createEngine, luaLiveBytes, type Command } from "../src/script/engine.js";
import { DEFAULT_SCRIPT_LIMITS, normalizeLimits, type ScriptLimits } from "../src/script/limits.js";
import { SCRIPT_STARTERS } from "../src/script/starters.js";

function run(source: string, limits: Partial<ScriptLimits> = {}) {
  const cmds: Command[] = [];
  let stopped: string | null = null;
  let clock = 0;
  const engine = createEngine(source, { ...DEFAULT_SCRIPT_LIMITS, ...limits }, {
    emit: (c) => cmds.push(c),
    now: () => clock,
    random: () => 0.5,
    setTimer: () => {},
    clearTimer: () => {},
    stopped: (r) => (stopped = r),
  });
  const error = engine.start();
  return { engine, cmds, error, get stopped() { return stopped; }, tick: (s: number) => (clock += s) };
}

// These build up real memory (tens of MB) before the limit trips, which can take
// longer than vitest's 5 s default on a busy runner (the Deploy job timed out once).
describe("script memory limit", { timeout: 30_000 }, () => {
  it("stops a script that builds up memory in one go, even through pcall", () => {
    const r = run(`
      local keep = {}
      pcall(function() for i = 1, 100 do keep[i] = string.rep("x", 1000000) .. i end end)
      for i = 101, 200 do keep[i] = string.rep("x", 1000000) .. i end
    `, { maxMemoryMB: 8 });
    expect(r.stopped).toMatch(/more than 8 MB of memory/);
    expect(r.engine.running).toBe(false);
  });

  it("stops a script that builds up memory a little at a time, across timers", () => {
    const r = run(`
      keep = {}
      every(0.05, function() for i = 1, 10 do keep[#keep + 1] = string.rep("x", 100000) .. #keep end end)
    `, { maxMemoryMB: 4 });
    expect(r.error).toBeNull();
    for (let i = 0; i < 40 && r.engine.running; i++) {
      r.tick(0.3);
      r.engine.timer(1);
    }
    expect(r.stopped).toMatch(/more than 4 MB of memory/);
  });

  it("counts big tables too, not just strings", () => {
    const r = run(`
      t = {}
      every(0.05, function() for i = 1, 20000 do t[#t + 1] = {i} end end)
    `, { maxMemoryMB: 2 });
    for (let i = 0; i < 40 && r.engine.running; i++) {
      r.tick(0.3);
      r.engine.timer(1);
    }
    expect(r.stopped).toMatch(/more than 2 MB of memory/);
  });

  it("lets go of what a stopped script held", () => {
    const r = run(`big = {} for i = 1, 40 do big[i] = string.rep("y", 1000000) .. i end`, { maxMemoryMB: 4 });
    expect(r.stopped).toMatch(/memory/);
    expect(luaLiveBytes(r.engine._L)).toBeLessThan(1_000_000);
  });

  it("leaves ordinary scripts alone", () => {
    for (const [name, starter] of Object.entries(SCRIPT_STARTERS)) {
      const r = run(starter.script);
      expect(r.stopped, name).toBeNull();
    }
    const r = run(`local s = 0 for i = 1, 10000 do s = s + #tostring(i) end box("b"):set_text(s)`);
    expect(r.stopped).toBeNull();
  });

  it("clamps the memory setting", () => {
    expect(normalizeLimits({ maxMemoryMB: 1e9 }).maxMemoryMB).toBe(256);
    expect(normalizeLimits({ maxMemoryMB: 0 }).maxMemoryMB).toBe(1);
    expect(normalizeLimits({}).maxMemoryMB).toBe(DEFAULT_SCRIPT_LIMITS.maxMemoryMB);
  });

  it("measures what a state keeps alive", () => {
    const small = run(`x = 1`);
    const big = run(`x = { string.rep("z", 900000), string.rep("y", 900000), string.rep("w", 900000) }`);
    const a = luaLiveBytes(small.engine._L);
    const b = luaLiveBytes(big.engine._L);
    expect(b - a).toBeGreaterThan(2_700_000);
    expect(luaLiveBytes(big.engine._L, 1_000_000)).toBe(Infinity);
  });
});

describe("pattern matching budget", () => {
  it.each([
    ["find", `local s = string.rep("a", 20000) return string.find(s, ".-.-.-.-b")`],
    ["match", `local s = string.rep("a", 20000) return s:match("(.-)(.-)(.-)b")`],
    ["gsub", `local s = string.rep("a", 20000) return s:gsub(".-.-.-b", "")`],
    ["gmatch", `local s = string.rep("a", 20000) for x in s:gmatch(".-.-.-b") do end`],
  ])("cuts off a slow %s", (_n, code) => {
    const t = performance.now();
    const r = run(code);
    expect(r.error).toMatch(/pattern took too long/);
    expect(performance.now() - t).toBeLessThan(5000);
  });

  it("can't dodge the budget with pcall in a loop", () => {
    // Once the budget is spent every further match fails at once, so the loop ends quickly.
    const t = performance.now();
    run(`local s = string.rep("a", 20000) for i = 1, 1000 do pcall(string.find, s, ".-.-.-b") end`);
    expect(performance.now() - t).toBeLessThan(5000);
  });

  it("leaves ordinary patterns alone", () => {
    const r = run(`local n = 0 for w in ("the quick brown fox"):gmatch("%a+") do n = n + 1 end box("b"):set_text(n)`);
    expect(r.error).toBeNull();
    expect(r.cmds).toContainEqual({ op: "text", box: "b", text: "4" });
  });
});
