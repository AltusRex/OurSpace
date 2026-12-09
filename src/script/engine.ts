/// <reference path="./fengari.d.ts" />
/**
 * The Lua engine for profile scripts. It runs inside a Web Worker in the profile frame
 * (see worker.ts), but has no browser dependencies, so tests run it directly in Node.
 *
 * Safety comes from what the script is given, not from trusting it:
 *  - Only the base, string, math, table, utf8 and coroutine libraries are opened. There is no
 *    io, os, package/require, debug, load, loadstring, dofile, loadfile or collectgarbage.
 *  - Source is loaded as text only (no precompiled bytecode).
 *  - Every callback runs with an instruction budget; a script that keeps blowing it is paused.
 *    Lua pattern matching (string.find & co.) runs in JavaScript, outside that count, so the
 *    runtime build patches Fengari's matcher to draw on its own step budget (MATCH_STEPS).
 *  - Memory is measured: at most every MEMORY_CHECK_INTERVAL seconds the engine walks what the
 *    script keeps alive (luaLiveBytes) and stops it for good past `maxMemoryMB`.
 *  - The only way out is emit(), which turns calls into plain-data Commands. The frame checks
 *    every Command again before touching the page (see commands.ts).
 */
import luaMod from "fengari/src/lua.js";
import lauxMod from "fengari/src/lauxlib.js";
import baseMod from "fengari/src/lbaselib.js";
import strMod from "fengari/src/lstrlib.js";
import mathMod from "fengari/src/lmathlib.js";
import tabMod from "fengari/src/ltablib.js";
import utf8Mod from "fengari/src/lutf8lib.js";
import coMod from "fengari/src/lcorolib.js";
import defsMod from "fengari/src/defs.js";
import type { ScriptLimits } from "./limits.js";
import { isSoundName, MAX_NOTE, noteFrequency, SOUND_NAMES, WAVES, type Wave } from "./sound.js";
import { declaredSpaceNames, MAX_COUNTER_STEP, MAX_STORE_TEXT, parseSpaceTags, STORE_KEY, type SpaceData, type SpaceValue } from "./spaces.js";

const lua = luaMod as any;
const laux = lauxMod as any;
const toLua = (s: string): Uint8Array => (defsMod as any).to_luastring(s);

export type Ease = "linear" | "ease" | "ease-in" | "ease-out" | "bounce";
export const EASES: readonly Ease[] = ["linear", "ease", "ease-in", "ease-out", "bounce"];
export type ListenEvent = "click" | "hover" | "leave";
export const EVENTS: readonly ListenEvent[] = ["click", "hover", "leave"];

/** Plain-data instructions from a script to the frame. Nothing else ever leaves the engine. */
export type Command =
  | { op: "move"; box: string; x: number; y: number; time: number; ease: Ease }
  | { op: "nudge"; box: string; x: number; y: number; time: number; ease: Ease }
  | { op: "show" | "hide"; box: string }
  | { op: "fade"; box: string; to: number; time: number }
  | { op: "spin"; box: string; deg: number; time: number }
  | { op: "scale"; box: string; n: number; time: number }
  | { op: "text"; box: string; text: string }
  | { op: "image"; box: string; n: number }
  | { op: "style"; box: string; prop: string; value: string }
  | { op: "listen"; box: string; event: ListenEvent }
  | { op: "keys" }
  | { op: "score"; n: number }
  /** A score for a shared board (a space), by the name the script declared. */
  | { op: "space"; space: string; n: number }
  /** A store entry of the visitor's own (null removes it). */
  | { op: "space-set"; space: string; key: string; value: SpaceValue | null }
  /** An amount to add to a shared counter. */
  | { op: "space-add"; space: string; n: number }
  | { op: "sound"; name: string; volume: number; pitch: number }
  | { op: "note"; freq: number; time: number; volume: number; wave: Wave }
  | { op: "log"; text: string };

export interface BoxBounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface EngineHost {
  emit(cmd: Command): void;
  /** Seconds since the script started. */
  now(): number;
  random(): number;
  /** Schedule fire("timer", id) after `seconds`, repeating if `repeat`. */
  setTimer(id: number, seconds: number, repeat: boolean): void;
  clearTimer(id: number): void;
  /** Called once when the script is paused for good (too slow or broken). */
  stopped(reason: string): void;
}

export interface Engine {
  /** The Lua state, for tests that measure it. */
  readonly _L: unknown;
  /** Runs the script's top level. Returns an error message, or null. */
  start(): string | null;
  timer(id: number): void;
  event(box: string, event: ListenEvent): void;
  key(key: string): void;
  mouse(x: number, y: number): void;
  /** Where each named box is, and the size of the whole profile canvas. */
  bounds(all: Record<string, BoxBounds>, page?: { w: number; h: number }): void;
  scores(list: { name: string; score: number }[]): void;
  /** The latest top scores of a shared board, by a name the script may use for it. */
  space(name: string, data: SpaceData): void;
  readonly running: boolean;
}

const BOX_NAME = /^[a-z][a-z0-9-]{0,31}$/;
const KEY_NAME = /^[A-Za-z0-9 ]$|^(Arrow(Up|Down|Left|Right)|Enter|Escape|Space|Backspace|Tab)$/;

/**
 * The script-facing API, written in Lua on top of three hidden natives. It returns the dispatch
 * function the engine calls for timers, clicks, keys, mouse moves and score updates.
 */
const PRELUDE = String.raw`
local emit, now_, rand_ = __emit, __now, __random
__emit, __now, __random = nil, nil, nil
local type, tostring, select, setmetatable, error, floor = type, tostring, select, setmetatable, error, math.floor
local timers, handlers, nextid, active = {}, {}, 0, 0
local mx, my, bounds, board, pw, ph = 0, 0, {}, {}, 0, 0

local Box = {}
Box.__index = Box
Box.__tostring = function(b) return "box(" .. b.name .. ")" end
local function check(v, what, fn)
  if type(v) ~= "number" then error(fn .. " needs a number for " .. what .. ", got " .. type(v), 3) end
  return v
end
local function opts(o)
  if o == nil then return 0, "ease" end
  if type(o) ~= "table" then error("options must be a table like { time = 0.5 }", 3) end
  return o.time or 0, o.ease or "ease"
end

function box(name)
  if type(name) ~= "string" then error("box() needs the name of a box, like box(\"star\")", 2) end
  return setmetatable({ name = name }, Box)
end
function Box:move_to(x, y, o) local t, e = opts(o); emit("move", self.name, check(x, "x", "move_to"), check(y, "y", "move_to"), t, e); return self end
function Box:move_by(x, y, o) local t, e = opts(o); emit("nudge", self.name, check(x, "x", "move_by"), check(y, "y", "move_by"), t, e); return self end
function Box:show() emit("show", self.name); return self end
function Box:hide() emit("hide", self.name); return self end
function Box:fade(to, time) emit("fade", self.name, check(to, "opacity", "fade"), time or 0.5); return self end
function Box:spin(deg, time) emit("spin", self.name, check(deg, "degrees", "spin"), time or 0.5); return self end
function Box:scale(n, time) emit("scale", self.name, check(n, "size", "scale"), time or 0.5); return self end
function Box:set_text(s) emit("text", self.name, tostring(s)); return self end
function Box:set_image(n) emit("image", self.name, check(n, "picture number", "set_image")); return self end
function Box:set_style(p, v) emit("style", self.name, tostring(p), tostring(v)); return self end
function Box:on(ev, fn)
  if type(fn) ~= "function" then error("on() needs a function to run", 2) end
  handlers[self.name .. "\0" .. tostring(ev)] = fn
  emit("listen", self.name, tostring(ev))
  return self
end
function Box:bounds()
  local b = bounds[self.name]
  if not b then return 0, 0, 0, 0 end
  return b.x, b.y, b.w, b.h
end

local function timer(sec, fn, rep)
  if type(fn) ~= "function" then error("timers need a function to run", 3) end
  check(sec, "seconds", rep and "every" or "after")
  nextid = nextid + 1
  timers[nextid] = { fn = fn, rep = rep }
  emit("timer", nextid, sec, rep and 1 or 0)
  return nextid
end
function after(sec, fn) return timer(sec, fn, false) end
function every(sec, fn) return timer(sec, fn, true) end
function cancel(id) if timers[id] then timers[id] = nil; emit("cancel", id) end end

function random(a, b)
  if a == nil then return rand_() end
  if b == nil then a, b = 1, a end
  return floor(rand_() * (b - a + 1)) + a
end
math.random = random
math.randomseed = function() end
function now() return now_() end
function mouse() return mx, my end
function page_size() return pw, ph end
-- Every box on the profile, top to bottom, then left to right.
function all_boxes()
  local list = {}
  for name, b in pairs(bounds) do list[#list + 1] = { name = name, x = b.x, y = b.y } end
  table.sort(list, function(p, q) if p.y ~= q.y then return p.y < q.y end return p.x < q.x end)
  for i, p in ipairs(list) do list[i] = box(p.name) end
  return list
end
function on_key(fn)
  if type(fn) ~= "function" then error("on_key() needs a function to run", 2) end
  handlers["\0key"] = fn
  emit("keys")
end
scores = {
  submit = function(n) emit("score", check(n, "score", "scores.submit")) end,
  on_update = function(fn) handlers["\0scores"] = fn end,
  top = function() return board end,
}
-- Shared boards (spaces). A script may only open the spaces its header declares:
-- "--@space name board" for its own, "--@join host/name" for a friend's.
local spacedata, spacehandlers = {}, {}
local Space = {}
Space.__index = Space
Space.__tostring = function(s) return "space(" .. s.name .. ")" end
function space(name)
  if name ~= nil and type(name) ~= "string" then error("space() needs a space name, like space(\"altusrex/starboard\")", 2) end
  name = emit("space-check", name)
  return setmetatable({ name = name }, Space)
end
local function sd(s) return spacedata[s.name] or {} end
-- Boards
function Space:submit(n) emit("space", self.name, check(n, "score", "submit")); return self end
function Space:top() return sd(self).top or {} end
-- Stores: each visitor writes only their own entries.
function Space:set(key, value) emit("space-set", self.name, key, value); return self end
function Space:entries() return sd(self).entries or {} end
function Space:get(key)
  for _, e in ipairs(sd(self).entries or {}) do if e.key == key then return e.value end end
  return nil
end
function Space:mine(key)
  for _, e in ipairs(sd(self).entries or {}) do if e.mine and e.key == key then return e.value end end
  return nil
end
-- Counters
function Space:add(n) emit("space-add", self.name, check(n or 1, "amount", "add")); return self end
function Space:value() return sd(self).value or 0 end
function Space:on_update(fn)
  if type(fn) ~= "function" then error("on_update() needs a function to run", 2) end
  spacehandlers[self.name] = fn
  return self
end
Space.on_change = Space.on_update
local function sound_opts(o, fn)
  if o == nil then return 1, 0, "sine" end
  if type(o) ~= "table" then error(fn .. " options must be a table like { volume = 0.5 }", 3) end
  return o.volume or 1, o.pitch or 0, o.wave or "sine"
end
sound = {
  play = function(name, o)
    local v, p = sound_opts(o, "sound.play")
    emit("sound", tostring(name), check(v, "volume", "sound.play"), check(p, "pitch", "sound.play"))
  end,
  note = function(n, sec, o)
    local v, _, w = sound_opts(o, "sound.note")
    if type(n) ~= "number" and type(n) ~= "string" then error("sound.note needs a note like \"C4\" or a number of Hz", 2) end
    emit("note", n, check(sec or 0.3, "seconds", "sound.note"), check(v, "volume", "sound.note"), tostring(w))
  end,
  names = function() return { __SOUND_NAMES__ } end,
}
function print(...)
  local parts = {}
  for i = 1, select("#", ...) do parts[i] = tostring((select(i, ...))) end
  emit("log", table.concat(parts, " "))
end

return function(kind, a, b, c)
  if kind == "timer" then
    local t = timers[a]
    if t then
      if not t.rep then timers[a] = nil end
      t.fn()
    end
  elseif kind == "event" then
    local h = handlers[a .. "\0" .. b]
    if h then h(box(a)) end
  elseif kind == "key" then
    local h = handlers["\0key"]
    if h then h(a) end
  elseif kind == "mouse" then
    mx, my = a, b
  elseif kind == "bounds" then
    bounds, pw, ph = a, b, c
  elseif kind == "scores" then
    board = a
    local h = handlers["\0scores"]
    if h then h(a) end
  elseif kind == "space" then
    spacedata[a] = b
    local h = spacehandlers[a]
    if h then
      if b.kind == "board" then h(b.top) elseif b.kind == "store" then h(b.entries) else h(b.value) end
    end
  end
end
`;

/**
 * `owner` is the box the script is attached to: the script sees it as `self`. A profile-wide
 * script has no owner.
 */
/** Pattern-matching steps one callback may take (each step is one call of Fengari's matcher). */
export const MATCH_STEPS = 2_000_000;
/** Seconds between memory measurements of a running script. */
export const MEMORY_CHECK_INTERVAL = 0.25;
/** Objects one memory measurement may visit before it counts the script as too big. */
const WALK_LIMIT = 4_000_000;

/**
 * Roughly how many bytes a Lua state keeps alive: every string, table entry, closure and
 * coroutine reachable from its registry, globals, stacks and metatables. Stops counting once
 * past `cap` (or after WALK_LIMIT objects) and returns Infinity, so a measurement stays cheap.
 * It reads Fengari's internal objects; test/script-memory.test.ts fails if they change shape.
 */
export function luaLiveBytes(L: any, cap = Infinity): number {
  const seen = new Set<object>();
  const todo: any[] = [];
  let bytes = 0;
  let visits = 0;
  const value = (tv: any) => {
    if (!tv || tv.value === null || typeof tv.value !== "object") return;
    if (!seen.has(tv.value)) {
      seen.add(tv.value);
      todo.push(tv.value);
    }
  };
  const obj = (o: any) => {
    if (o && typeof o === "object" && !seen.has(o)) {
      seen.add(o);
      todo.push(o);
    }
  };
  value(L.l_G.l_registry);
  for (const mt of L.l_G.mt ?? []) obj(mt);
  obj(L);
  while (todo.length) {
    const o = todo.pop();
    if (++visits > WALK_LIMIT || bytes > cap) return Infinity;
    if (o.realstring instanceof Uint8Array) {
      bytes += 32 + o.realstring.length; // a string
    } else if (o.strong instanceof Map) {
      // A table: its live entries, and the dead ones it keeps for next().
      bytes += 64;
      for (const map of [o.strong, o.dead_strong]) {
        for (const e of map.values()) {
          bytes += 48;
          value(e.key);
          value(e.value);
        }
        visits += map.size;
      }
      obj(o.metatable);
    } else if (Array.isArray(o.stack) && o.l_G) {
      // A thread (the main state or a coroutine): its whole stack.
      bytes += 64 + o.stack.length * 16;
      for (const tv of o.stack) value(tv);
      visits += o.stack.length;
    } else if (Array.isArray(o.upvals)) {
      bytes += 32 + o.upvals.length * 16; // a Lua function; its code is capped by the script size
      for (const tv of o.upvals) value(tv);
    } else if (Array.isArray(o.upvalue)) {
      bytes += 32 + o.upvalue.length * 16; // a native function with upvalues
      for (const tv of o.upvalue) value(tv);
    } else if ("uservalue" in o) {
      bytes += 32;
      obj(o.metatable);
      value(o.uservalue);
    }
  }
  return bytes;
}

export function createEngine(source: string, limits: ScriptLimits, host: EngineHost, owner?: string): Engine {
  const L = laux.luaL_newstate();
  let running = false;
  let started = false;
  let strikes = 0;
  let budget = 0;
  // Memory: measured now and then (see luaLiveBytes). Once over the limit the script is stopped
  // for good, not just this callback: what it holds stays allocated until it's let go.
  const maxBytes = limits.maxMemoryMB * 1024 * 1024;
  let lastMeasure = -Infinity;
  let tooBig = false;
  const TOO_BIG = `this script used more than ${limits.maxMemoryMB} MB of memory and was stopped`;
  const overMemory = (): boolean => {
    if (tooBig) return true;
    const t = host.now();
    if (t - lastMeasure < MEMORY_CHECK_INTERVAL) return false;
    lastMeasure = t;
    tooBig = luaLiveBytes(L, maxBytes) > maxBytes;
    return tooBig;
  };
  let windowStart = 0;
  let sentThisSecond = 0;
  const live = new Map<number, boolean>(); // timer id -> repeats
  const spaceNames = declaredSpaceNames(parseSpaceTags(source));

  for (const [name, open] of [
    ["_G", (baseMod as any).luaopen_base],
    ["string", (strMod as any).luaopen_string],
    ["math", (mathMod as any).luaopen_math],
    ["table", (tabMod as any).luaopen_table],
    ["utf8", (utf8Mod as any).luaopen_utf8],
    ["coroutine", (coMod as any).luaopen_coroutine],
  ] as const) {
    laux.luaL_requiref(L, toLua(name), open, 1);
    lua.lua_pop(L, 1);
  }
  for (const name of ["dofile", "loadfile", "load", "loadstring", "require", "collectgarbage", "module", "rawequal"]) {
    lua.lua_pushnil(L);
    lua.lua_setglobal(L, toLua(name));
  }
  // string.dump would hand out bytecode; it's useless here and only adds risk.
  lua.lua_getglobal(L, toLua("string"));
  lua.lua_pushnil(L);
  lua.lua_setfield(L, -2, toLua("dump"));
  lua.lua_pop(L, 1);

  // Each callback gets `instructionsPerCall`; the hook fires every 1,000 instructions.
  lua.lua_sethook(
    L,
    (L2: unknown) => {
      budget -= 1000;
      if (budget < 0) laux.luaL_error(L2, toLua("this script took too long and was stopped (is there a loop that never ends?)"));
      if (overMemory()) laux.luaL_error(L2, toLua(TOO_BIG));
    },
    lua.LUA_MASKCOUNT,
    1000,
  );

  // Natives can be called from inside a coroutine, so they read arguments from the state they're given.
  let Lc: unknown = L;
  const argNum = (i: number): number | null => (lua.lua_type(Lc, i) === lua.LUA_TNUMBER ? Number(lua.lua_tonumber(Lc, i)) : null);
  const argStr = (i: number): string | null => (lua.lua_type(Lc, i) === lua.LUA_TSTRING ? String(lua.lua_tojsstring(Lc, i)) : null);
  // Whole numbers go in as Lua integers, so they print as "12", not "12.0".
  const pushNum = (n: number) => (Number.isInteger(n) && Math.abs(n) < 2 ** 31 ? lua.lua_pushinteger(L, n) : lua.lua_pushnumber(L, n));

  const finite = (n: number | null, min: number, max: number): number | null =>
    n !== null && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : null;

  const send = (cmd: Command) => {
    const t = host.now();
    if (t - windowStart >= 1) {
      windowStart = t;
      sentThisSecond = 0;
    }
    if (++sentThisSecond > limits.commandsPerSecond) return;
    host.emit(cmd);
  };

  lua.lua_pushjsfunction(L, (state: unknown) => {
    Lc = state;
    const op = argStr(1);
    const box = argStr(2);
    const okBox = box !== null && BOX_NAME.test(box);
    switch (op) {
      case "move":
      case "nudge": {
        const x = finite(argNum(3), -10000, 10000);
        const y = finite(argNum(4), -10000, 10000);
        const ease = argStr(6) ?? "ease";
        if (okBox && x !== null && y !== null)
          send({ op, box: box!, x, y, time: finite(argNum(5), 0, 30) ?? 0, ease: (EASES as readonly string[]).includes(ease) ? (ease as Ease) : "ease" });
        break;
      }
      case "show":
      case "hide":
        if (okBox) send({ op, box: box! });
        break;
      case "fade": {
        const to = finite(argNum(3), 0, 1);
        if (okBox && to !== null) send({ op, box: box!, to, time: finite(argNum(4), 0, 30) ?? 0 });
        break;
      }
      case "spin": {
        const deg = finite(argNum(3), -36000, 36000);
        if (okBox && deg !== null) send({ op, box: box!, deg, time: finite(argNum(4), 0, 30) ?? 0 });
        break;
      }
      case "scale": {
        const n = finite(argNum(3), 0, 10);
        if (okBox && n !== null) send({ op, box: box!, n, time: finite(argNum(4), 0, 30) ?? 0 });
        break;
      }
      case "text": {
        const text = argStr(3);
        if (okBox && text !== null) send({ op, box: box!, text: text.slice(0, limits.maxText) });
        break;
      }
      case "image": {
        const n = finite(argNum(3), 1, 100);
        if (okBox && n !== null) send({ op, box: box!, n: Math.floor(n) });
        break;
      }
      case "style": {
        const prop = argStr(3);
        const value = argStr(4);
        if (okBox && prop !== null && value !== null) send({ op, box: box!, prop: prop.slice(0, 40), value: value.slice(0, 120) });
        break;
      }
      case "listen": {
        const ev = argStr(3);
        if (okBox && ev !== null && (EVENTS as readonly string[]).includes(ev)) send({ op, box: box!, event: ev as ListenEvent });
        else if (ev !== null && !(EVENTS as readonly string[]).includes(ev)) laux.luaL_error(Lc, toLua(`on() knows "click", "hover" and "leave", not "${ev.slice(0, 20)}"`));
        break;
      }
      case "keys":
        send({ op: "keys" });
        break;
      case "score": {
        const n = finite(argNum(2), -1e12, 1e12);
        if (n !== null) send({ op: "score", n: Math.round(n) });
        break;
      }
      case "space-check": {
        // space() with no name means the one space the header declares.
        let name = argStr(2);
        if (name === null && lua.lua_type(Lc, 2) <= 0 && spaceNames.size === 1) name = [...spaceNames][0];
        name = name?.toLowerCase() ?? null;
        if (name === null || !spaceNames.has(name)) {
          const shown = name === null ? "space()" : `space("${name.slice(0, 60)}")`;
          laux.luaL_error(
            Lc,
            toLua(
              name === null && spaceNames.size > 1
                ? "space() needs a name when the script declares more than one space"
                : `${shown} needs a line at the top of the script: --@join host/name for a friend's space, or --@space name board (or store, or counter) for your own`,
            ),
          );
        }
        lua.lua_pushstring(Lc, toLua(name!));
        return 1;
      }
      case "space": {
        const name = argStr(2);
        const n = finite(argNum(3), -1e12, 1e12);
        if (name !== null && spaceNames.has(name) && n !== null) send({ op: "space", space: name, n: Math.round(n) });
        break;
      }
      case "space-set": {
        const name = argStr(2);
        const key = argStr(3);
        if (key === null || !STORE_KEY.test(key)) laux.luaL_error(Lc, toLua("set() needs a key of 1 to 40 letters, digits, spaces or , . _ : # -"));
        const t = lua.lua_type(Lc, 4);
        let value: SpaceValue | null;
        if (t === lua.LUA_TSTRING) value = (argStr(4) as string).slice(0, MAX_STORE_TEXT);
        else if (t === lua.LUA_TNUMBER) value = finite(argNum(4), -1e12, 1e12);
        else if (t === lua.LUA_TBOOLEAN) value = !!lua.lua_toboolean(Lc, 4);
        else if (t <= 0) value = null;
        else {
          laux.luaL_error(Lc, toLua("set() stores text, a number or true/false (nil removes your entry)"));
          break;
        }
        if (name !== null && spaceNames.has(name)) send({ op: "space-set", space: name, key: key!, value });
        break;
      }
      case "space-add": {
        const name = argStr(2);
        const n = finite(argNum(3), -MAX_COUNTER_STEP, MAX_COUNTER_STEP);
        if (name !== null && spaceNames.has(name) && n !== null && Math.round(n) !== 0) send({ op: "space-add", space: name, n: Math.round(n) });
        break;
      }
      case "sound": {
        const name = argStr(2);
        if (name === null || !isSoundName(name)) laux.luaL_error(Lc, toLua(`sound.play knows ${SOUND_NAMES.map((n) => `"${n}"`).join(", ")}, not "${String(name).slice(0, 20)}"`));
        if (limits.soundsPerSecond > 0) send({ op: "sound", name: name!, volume: finite(argNum(3), 0, 1) ?? 1, pitch: finite(argNum(4), -12, 12) ?? 0 });
        break;
      }
      case "note": {
        const freq = noteFrequency(lua.lua_type(Lc, 2) === lua.LUA_TNUMBER ? (argNum(2) as number) : (argStr(2) ?? ""));
        if (freq === null) laux.luaL_error(Lc, toLua(`sound.note needs a note from "C1" to "B7" (like "A4" or "C#5"), or 40 to 4000 Hz`));
        const wave = argStr(5) ?? "sine";
        if (limits.soundsPerSecond > 0)
          send({ op: "note", freq: freq!, time: finite(argNum(3), 0.02, MAX_NOTE) ?? 0.3, volume: finite(argNum(4), 0, 1) ?? 1, wave: (WAVES as readonly string[]).includes(wave) ? (wave as Wave) : "sine" });
        break;
      }
      case "log": {
        const text = argStr(2);
        if (text !== null) send({ op: "log", text: text.slice(0, 500) });
        break;
      }
      case "timer": {
        const id = argNum(2);
        const sec = finite(argNum(3), limits.minInterval, 86400);
        if (id === null || sec === null) break;
        if (live.size >= limits.maxTimers) laux.luaL_error(Lc, toLua(`too many timers waiting at once (the limit is ${limits.maxTimers})`));
        live.set(id, argNum(4) === 1);
        host.setTimer(id, sec, argNum(4) === 1);
        break;
      }
      case "cancel": {
        const id = argNum(2);
        if (id !== null && live.delete(id)) host.clearTimer(id);
        break;
      }
    }
    return 0;
  });
  lua.lua_setglobal(L, toLua("__emit"));
  lua.lua_pushjsfunction(L, () => {
    pushNum(Math.round(host.now() * 1000) / 1000);
    return 1;
  });
  lua.lua_setglobal(L, toLua("__now"));
  lua.lua_pushjsfunction(L, () => {
    lua.lua_pushnumber(L, host.random());
    return 1;
  });
  lua.lua_setglobal(L, toLua("__random"));

  // Load the prelude and keep its dispatch function in the registry, out of the script's reach.
  const prelude = toLua(PRELUDE.replace("__SOUND_NAMES__", SOUND_NAMES.map((n) => JSON.stringify(n)).join(", ")));
  if (laux.luaL_loadbufferx(L, prelude, prelude.length, toLua("=prelude"), toLua("t")) !== lua.LUA_OK) {
    throw new Error("prelude failed to load: " + lua.lua_tojsstring(L, -1));
  }
  budget = 1e9;
  if (lua.lua_pcall(L, 0, 1, 0) !== lua.LUA_OK) throw new Error("prelude failed: " + lua.lua_tojsstring(L, -1));
  const dispatchRef = laux.luaL_ref(L, lua.LUA_REGISTRYINDEX);
  if (owner && BOX_NAME.test(owner)) {
    lua.lua_getglobal(L, toLua("box"));
    lua.lua_pushstring(L, toLua(owner));
    if (lua.lua_pcall(L, 1, 1, 0) !== lua.LUA_OK) throw new Error("self failed: " + lua.lua_tojsstring(L, -1));
    lua.lua_setglobal(L, toLua("self"));
  }

  const stop = (reason: string) => {
    if (!running) return;
    running = false;
    for (const id of live.keys()) host.clearTimer(id);
    live.clear();
    host.stopped(reason);
  };

  /** Stops the script and lets go of everything it holds, so the memory can be reclaimed. */
  const release = (reason: string) => {
    stop(reason);
    lua.lua_settop(L, 0);
    lua.lua_pushglobaltable(L);
    lua.lua_pushnil(L);
    while (lua.lua_next(L, -2) !== 0) {
      lua.lua_pop(L, 1);
      lua.lua_pushvalue(L, -1);
      lua.lua_pushnil(L);
      lua.lua_rawset(L, -4);
    }
    lua.lua_settop(L, 0);
    laux.luaL_unref(L, lua.LUA_REGISTRYINDEX, dispatchRef);
  };

  /** Runs the function on top of the stack (with `nargs` args above it) under a fresh budget. */
  const call = (nargs: number): string | null => {
    budget = limits.instructionsPerCall;
    L.l_G.matchsteps = MATCH_STEPS; // read by the patched pattern matcher (scripts/build-runtime.mjs)
    const status = lua.lua_pcall(L, nargs, 0, 0);
    if (status === lua.LUA_OK && overMemory()) {
      host.emit({ op: "log", text: `Error: ${TOO_BIG}` });
      release(TOO_BIG);
      return TOO_BIG;
    }
    if (status === lua.LUA_OK) return null;
    const msg = lua.lua_type(L, -1) === lua.LUA_TSTRING ? String(lua.lua_tojsstring(L, -1)) : "the script stopped with an error";
    lua.lua_pop(L, 1);
    const clean = msg.replace(/^script:/, "line ").replace(/^prelude:\d+: /, "");
    host.emit({ op: "log", text: `Error: ${clean}`.slice(0, 500) });
    if (tooBig) release(TOO_BIG);
    else if (++strikes >= limits.strikes) stop(clean);
    return clean;
  };

  // Before start(), only state (box bounds) may be handed in; after a stop, nothing runs.
  const dispatch = (push: () => number) => {
    if (started && !running) return;
    lua.lua_rawgeti(L, lua.LUA_REGISTRYINDEX, dispatchRef);
    call(push());
  };

  /** Pushes a board as a Lua list of { name = ..., score = ... } tables. */
  const pushBoard = (list: { name: string; score: number }[]) => {
    const rows = Array.isArray(list) ? list.slice(0, 100) : [];
    lua.lua_createtable(L, rows.length, 0);
    rows.forEach((row, i) => {
      lua.lua_createtable(L, 0, 2);
      lua.lua_pushstring(L, toLua(String(row?.name ?? "").slice(0, 60)));
      lua.lua_setfield(L, -2, toLua("name"));
      pushNum(Number.isFinite(row?.score) ? row.score : 0);
      lua.lua_setfield(L, -2, toLua("score"));
      lua.lua_rawseti(L, -2, i + 1);
    });
  };

  return {
    _L: L,
    get running() {
      return running;
    },
    start() {
      started = true;
      if (new TextEncoder().encode(source).length > limits.maxBytes) {
        host.stopped(`the script is bigger than ${Math.round(limits.maxBytes / 1024)} KB`);
        return `the script is bigger than ${Math.round(limits.maxBytes / 1024)} KB`;
      }
      const buf = toLua(source);
      if (laux.luaL_loadbufferx(L, buf, buf.length, toLua("=script"), toLua("t")) !== lua.LUA_OK) {
        const msg = String(lua.lua_tojsstring(L, -1)).replace(/^script:/, "line ");
        lua.lua_pop(L, 1);
        host.stopped(msg);
        return msg;
      }
      started = running = true;
      const err = call(0);
      // A top level that never finishes would leave half a script running.
      if (err && /took too long/.test(err)) stop(err);
      return err;
    },
    timer(id) {
      if (!live.has(id)) return;
      if (!live.get(id)) live.delete(id);
      dispatch(() => {
        lua.lua_pushliteral(L, "timer");
        lua.lua_pushinteger(L, id);
        return 2;
      });
    },
    event(box, event) {
      if (!BOX_NAME.test(box) || !(EVENTS as readonly string[]).includes(event)) return;
      dispatch(() => {
        lua.lua_pushliteral(L, "event");
        lua.lua_pushstring(L, toLua(box));
        lua.lua_pushstring(L, toLua(event));
        return 3;
      });
    },
    key(key) {
      if (!KEY_NAME.test(key)) return;
      dispatch(() => {
        lua.lua_pushliteral(L, "key");
        lua.lua_pushstring(L, toLua(key === " " ? "Space" : key));
        return 2;
      });
    },
    mouse(x, y) {
      if (!running || !Number.isFinite(x) || !Number.isFinite(y)) return;
      lua.lua_rawgeti(L, lua.LUA_REGISTRYINDEX, dispatchRef);
      lua.lua_pushliteral(L, "mouse");
      pushNum(Math.round(x));
      pushNum(Math.round(y));
      call(3);
    },
    bounds(all, page) {
      dispatch(() => {
        lua.lua_pushliteral(L, "bounds");
        lua.lua_createtable(L, 0, 0);
        for (const [name, b] of Object.entries(all)) {
          if (!BOX_NAME.test(name)) continue;
          lua.lua_createtable(L, 0, 4);
          for (const k of ["x", "y", "w", "h"] as const) {
            pushNum(Number.isFinite(b[k]) ? Math.round(b[k]) : 0);
            lua.lua_setfield(L, -2, toLua(k));
          }
          lua.lua_setfield(L, -2, toLua(name));
        }
        pushNum(Number.isFinite(page?.w) ? Math.round(page!.w) : 0);
        pushNum(Number.isFinite(page?.h) ? Math.round(page!.h) : 0);
        return 4;
      });
    },
    space(name, data) {
      if (!spaceNames.has(name) || !data) return;
      dispatch(() => {
        lua.lua_pushliteral(L, "space");
        lua.lua_pushstring(L, toLua(name));
        lua.lua_createtable(L, 0, 2);
        lua.lua_pushstring(L, toLua(data.kind));
        lua.lua_setfield(L, -2, toLua("kind"));
        if (data.kind === "board") {
          pushBoard(data.top);
          lua.lua_setfield(L, -2, toLua("top"));
        } else if (data.kind === "store") {
          const rows = data.entries.slice(0, 1000);
          lua.lua_createtable(L, rows.length, 0);
          rows.forEach((e, i) => {
            lua.lua_createtable(L, 0, 3);
            lua.lua_pushstring(L, toLua(e.key));
            lua.lua_setfield(L, -2, toLua("key"));
            if (typeof e.value === "string") lua.lua_pushstring(L, toLua(e.value));
            else if (typeof e.value === "boolean") lua.lua_pushboolean(L, e.value);
            else pushNum(Number.isFinite(e.value) ? e.value : 0);
            lua.lua_setfield(L, -2, toLua("value"));
            lua.lua_pushboolean(L, e.mine === true);
            lua.lua_setfield(L, -2, toLua("mine"));
            lua.lua_rawseti(L, -2, i + 1);
          });
          lua.lua_setfield(L, -2, toLua("entries"));
        } else {
          pushNum(Number.isFinite(data.value) ? data.value : 0);
          lua.lua_setfield(L, -2, toLua("value"));
        }
        return 3;
      });
    },
    scores(list) {
      dispatch(() => {
        lua.lua_pushliteral(L, "scores");
        pushBoard(list);
        return 2;
      });
    },
  };
}

/** Checks a script for syntax errors without running it. Returns null, or "line N: message". */
export function checkSyntax(source: string): string | null {
  const L = laux.luaL_newstate();
  const buf = toLua(source);
  if (laux.luaL_loadbufferx(L, buf, buf.length, toLua("=script"), toLua("t")) === lua.LUA_OK) return null;
  return String(lua.lua_tojsstring(L, -1)).replace(/^script:/, "line ");
}
