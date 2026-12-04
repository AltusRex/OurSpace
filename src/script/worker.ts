/**
 * Runs inside a Web Worker that the profile frame creates (see frame.ts). It has no access to
 * the page: everything the script does comes out as batched Commands for the frame to check.
 */
import { createEngine, type Command, type Engine } from "./engine.js";
import { normalizeLimits } from "./limits.js";

const self_ = globalThis as unknown as { postMessage(m: unknown): void; onmessage: ((e: { data: any }) => void) | null };
const t0 = performance.now();
const handles = new Map<number, { h: ReturnType<typeof setTimeout>; repeat: boolean }>();
let engine: Engine | null = null;
let batch: Command[] = [];

function flush() {
  if (batch.length) {
    self_.postMessage({ t: "cmds", cmds: batch });
    batch = [];
  }
}

self_.onmessage = (e) => {
  const m = e.data ?? {};
  if (m.t === "ping") {
    self_.postMessage({ t: "pong" });
    return;
  }
  if (m.t === "start" && !engine) {
    const limits = normalizeLimits(m.limits);
    engine = createEngine(String(m.src ?? ""), limits, {
      emit: (c) => batch.push(c),
      now: () => (performance.now() - t0) / 1000,
      random: () => Math.random(),
      setTimer: (id, sec, repeat) => {
        const fire = () => {
          engine?.timer(id);
          flush();
        };
        handles.set(id, { h: repeat ? setInterval(fire, sec * 1000) : setTimeout(fire, sec * 1000), repeat });
      },
      clearTimer: (id) => {
        const t = handles.get(id);
        if (t) (t.repeat ? clearInterval : clearTimeout)(t.h);
        handles.delete(id);
      },
      stopped: (reason) => {
        flush();
        self_.postMessage({ t: "stopped", reason });
      },
    });
    if (m.bounds && typeof m.bounds === "object") engine.bounds(m.bounds, m.page);
    engine.start();
  } else if (engine) {
    if (m.t === "event") engine.event(String(m.box), m.ev);
    else if (m.t === "key") engine.key(String(m.key));
    else if (m.t === "mouse") engine.mouse(Number(m.x), Number(m.y));
    else if (m.t === "bounds" && m.bounds && typeof m.bounds === "object") engine.bounds(m.bounds, m.page);
    else if (m.t === "scores" && Array.isArray(m.list)) engine.scores(m.list.map((r: any) => ({ name: String(r?.name ?? ""), score: Number(r?.score) })));
  }
  flush();
};
