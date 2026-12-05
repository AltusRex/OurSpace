/**
 * Runs inside a Web Worker that the profile frame creates (see frame.ts). It has no access to
 * the page: everything the scripts do comes out as batched Commands for the frame to check.
 *
 * A profile can have several scripts (the profile script and one per box). Each runs in its own
 * Lua state with its own limits, so one broken or runaway script is paused on its own.
 */
import { createEngine, type Command, type Engine } from "./engine.js";
import { normalizeLimits } from "./limits.js";
import { cleanSpaceData, type SpaceData } from "./spaces.js";

const self_ = globalThis as unknown as { postMessage(m: unknown): void; onmessage: ((e: { data: any }) => void) | null };
const t0 = performance.now();
const handles = new Map<string, { h: ReturnType<typeof setTimeout>; repeat: boolean }>();
const engines = new Map<string, Engine>();
let bounds: { all: any; page: any } | null = null;
const spaces = new Map<string, SpaceData>();
const rows = (list: any[]) => list.slice(0, 100).map((r: any) => ({ name: String(r?.name ?? ""), score: Number(r?.score) }));
let batch: Command[] = [];

function flush() {
  if (batch.length) {
    self_.postMessage({ t: "cmds", cmds: batch });
    batch = [];
  }
}

function startUnit(unit: string, src: string, owner: string | undefined, rawLimits: unknown) {
  if (engines.has(unit) || engines.size >= 100) return;
  const limits = normalizeLimits(rawLimits as any);
  const key = (id: number) => `${unit}:${id}`;
  const engine = createEngine(
    src,
    limits,
    {
      emit: (c) => batch.push(c),
      now: () => (performance.now() - t0) / 1000,
      random: () => Math.random(),
      setTimer: (id, sec, repeat) => {
        const fire = () => {
          engine.timer(id);
          flush();
        };
        handles.set(key(id), { h: repeat ? setInterval(fire, sec * 1000) : setTimeout(fire, sec * 1000), repeat });
      },
      clearTimer: (id) => {
        const t = handles.get(key(id));
        if (t) (t.repeat ? clearInterval : clearTimeout)(t.h);
        handles.delete(key(id));
      },
      stopped: (reason) => {
        flush();
        self_.postMessage({ t: "stopped", unit, reason });
      },
    },
    owner,
  );
  engines.set(unit, engine);
  if (bounds) engine.bounds(bounds.all, bounds.page);
  for (const [name, data] of spaces) engine.space(name, data);
  engine.start();
}

self_.onmessage = (e) => {
  const m = e.data ?? {};
  if (m.t === "ping") {
    self_.postMessage({ t: "pong" });
    return;
  }
  if (m.t === "bounds" && m.bounds && typeof m.bounds === "object") {
    bounds = { all: m.bounds, page: m.page };
    for (const en of engines.values()) en.bounds(m.bounds, m.page);
  } else if (m.t === "space" && typeof m.name === "string") {
    const data = cleanSpaceData(m.data);
    if (!data || (!spaces.has(m.name) && spaces.size >= 20)) return;
    spaces.set(m.name, data);
    for (const en of engines.values()) en.space(m.name, data);
  } else if (m.t === "start") {
    startUnit(String(m.unit ?? "page"), String(m.src ?? ""), typeof m.owner === "string" ? m.owner : undefined, m.limits);
  } else {
    for (const en of engines.values()) {
      if (m.t === "event") en.event(String(m.box), m.ev);
      else if (m.t === "key") en.key(String(m.key));
      else if (m.t === "mouse") en.mouse(Number(m.x), Number(m.y));
      else if (m.t === "scores" && Array.isArray(m.list)) en.scores(rows(m.list));
    }
  }
  flush();
};
