/**
 * The profile frame's script runtime, loaded by profiles that have a Lua script.
 *
 * It starts the script in a Web Worker made from WORKER_SOURCE (bundled in at build time, so no
 * network is needed), then applies the worker's commands to the profile's own boxes after
 * checking each one again. It also keeps a watchdog: a worker that stops answering is ended.
 */
import { PING_MS, watchdogTick, type WatchState } from "./watchdog.js";
import { allowFlash, EASE_CSS, isFlash, safeStyle } from "./commands.js";
import type { BoxBounds, Command } from "./engine.js";
import { isInteractable, normalizeLimits, playBox } from "./limits.js";
import { isSoundName, MAX_NOTE, playEffect, playNote, WAVES } from "./sound.js";
import { cleanSpaceData, declaredSpaceNames, mergeSpaceTags, type SpaceData } from "./spaces.js";

declare const WORKER_SOURCE: string;

(() => {
  const holder = document.getElementById("sc-script");
  const layout = document.querySelector<HTMLElement>(".sc-layout");
  if (!holder || !layout) return;
  const source = holder.getAttribute("data-src") ?? "";
  let limits = normalizeLimits(null);
  try {
    limits = normalizeLimits(JSON.parse(holder.getAttribute("data-limits") ?? "{}"));
  } catch {}
  const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  // The profile script, then each box's script. A box script sees its box as `self`.
  interface Unit {
    id: string;
    src: string;
    owner?: string;
  }
  const units: Unit[] = [];
  if (source.trim()) units.push({ id: "page", src: source });
  try {
    const list = JSON.parse(holder.getAttribute("data-boxes") ?? "[]");
    if (Array.isArray(list))
      for (const b of list.slice(0, 100))
        if (typeof b?.box === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(b.box) && typeof b.script === "string" && b.script.trim())
          units.push({ id: `box:${b.box}`, src: b.script, owner: b.box });
  } catch {}
  if (!units.length) return;
  // Shared spaces: only the spaces the scripts' headers declare may be read or written.
  const spaceNames = declaredSpaceNames(mergeSpaceTags(units.map((u) => u.src)));
  const lastSpaceScore = new Map<string, number>();
  const spaceWrites: number[] = [];
  // Spaces as they were when the page was made, by every name a script may use for them.
  const spaces = new Map<string, SpaceData>();
  try {
    const initial = JSON.parse(holder.getAttribute("data-boards") ?? "[]");
    if (Array.isArray(initial))
      for (const b of initial.slice(0, 20)) {
        const data = cleanSpaceData(b?.data);
        if (data && Array.isArray(b?.names)) for (const n of b.names.slice(0, 4)) if (typeof n === "string" && spaceNames.has(n)) spaces.set(n, data);
      }
  } catch {}
  // The page around the frame keeps stores and counters fresh while the profile is open.
  if (spaceNames.size) window.parent.postMessage({ type: "ourspace:space-watch", names: [...spaceNames].slice(0, 20) }, "*");

  interface BoxState {
    el: HTMLElement;
    homeX: number;
    homeY: number;
    x: number;
    y: number;
    rot: number;
    scale: number;
    moveTime: number;
    ease: string;
    fadeTime: number;
    flashes: number[];
  }
  const boxes = new Map<string, BoxState>();
  const byEl = new WeakMap<HTMLElement, BoxState>();
  const listening = new Set<string>();
  let worker: Worker | null = null;
  let lastPong = 0;
  let lastScore = -Infinity;
  let mouseQueued = false;

  const origin = () => layout.getBoundingClientRect();
  const findBox = (name: string): HTMLElement | null => {
    const el = document.getElementById(`u-${name}`);
    return el && el.classList.contains("sc-box") && layout.contains(el) ? el : null;
  };
  const stateFor = (name: string): BoxState | null => {
    const known = boxes.get(name);
    if (known) return known;
    const el = findBox(name);
    if (!el) return null;
    const home = homeOf(el);
    const st: BoxState = { el, homeX: home.x, homeY: home.y, x: 0, y: 0, rot: 0, scale: 1, moveTime: 0, ease: "ease", fadeTime: 0, flashes: [] };
    boxes.set(name, st);
    byEl.set(el, st);
    return st;
  };
  // Where a box sits in the layout with no script movement: its own and its scripted parents'
  // translations taken away. The live (possibly mid-animation) translation is read from the
  // computed style, so this is right even while a box is moving. Rotation and scale turn and
  // grow a box about its center, so the center is what is measured.
  const shift = (el: HTMLElement): { x: number; y: number } => {
    const st = byEl.get(el);
    if (!st) return { x: 0, y: 0 };
    const m = getComputedStyle(el).transform;
    if (m && m !== "none" && typeof DOMMatrixReadOnly !== "undefined") {
      try {
        const d = new DOMMatrixReadOnly(m);
        return { x: d.e, y: d.f };
      } catch {}
    }
    return { x: st.x, y: st.y };
  };
  function homeOf(el: HTMLElement): { x: number; y: number } {
    const o = origin();
    const r = el.getBoundingClientRect();
    let cx = r.left + r.width / 2 - o.left;
    let cy = r.top + r.height / 2 - o.top;
    for (let n: HTMLElement | null = el; n && n !== layout; n = n.parentElement) {
      const t = shift(n);
      cx -= t.x;
      cy -= t.y;
    }
    const w = el.offsetWidth || r.width;
    const h = el.offsetHeight || r.height;
    return { x: cx - w / 2, y: cy - h / 2 };
  }
  // When the page reflows (a details box opens, an embed or picture loads, the window resizes),
  // boxes the script has touched may now sit somewhere else. Measure their homes again so the
  // next move_to lands where the script asked, and tell the scripts the new bounds.
  let reflowQueued = false;
  const reflow = () => {
    if (reflowQueued) return;
    reflowQueued = true;
    requestAnimationFrame(() => {
      reflowQueued = false;
      for (const st of boxes.values()) {
        const home = homeOf(st.el);
        st.homeX = home.x;
        st.homeY = home.y;
      }
      worker?.postMessage({ t: "bounds", bounds: allBounds(), page: pageSize() });
    });
  };
  const paint = (st: BoxState) => {
    st.el.style.transition = `transform ${st.moveTime}s ${st.ease}, opacity ${st.fadeTime}s ease`;
    st.el.style.transform = `translate(${st.x}px, ${st.y}px) rotate(${st.rot}deg) scale(${st.scale})`;
  };
  const allBounds = (): Record<string, BoxBounds> => {
    const o = origin();
    const out: Record<string, BoxBounds> = {};
    layout.querySelectorAll<HTMLElement>(".sc-box[id^='u-']").forEach((el) => {
      const r = el.getBoundingClientRect();
      out[el.id.slice(2)] = { x: r.left - o.left, y: r.top - o.top, w: r.width, h: r.height };
    });
    return out;
  };

  const pageSize = () => ({ w: layout.scrollWidth, h: layout.scrollHeight });

  function badge(text: string) {
    let b = document.getElementById("sc-script-badge");
    if (!b) {
      b = document.createElement("div");
      b.id = "sc-script-badge";
      b.setAttribute("role", "status");
      b.style.cssText = "position:fixed;left:8px;bottom:8px;z-index:2147483647;max-width:90vw;background:#fff8d6;color:#000;border:1px solid #c90;padding:4px 8px;font:12px/1.4 Verdana,sans-serif";
      document.body.appendChild(b);
    }
    b.textContent = text;
  }

  /** Fills the High scores boxes for this profile's own board, or for one shared board (`space`). */
  function renderBoard(list: { name: string; score: number }[], space: string | null = null) {
    document.querySelectorAll(".sc-t-high-scores ol.high-scores").forEach((ol) => {
      if (ol.getAttribute("data-space") !== space) return;
      const max = Number(ol.getAttribute("data-count")) || 10;
      ol.replaceChildren(
        ...list.slice(0, max).map((row) => {
          const li = document.createElement("li");
          const name = document.createElement("span");
          name.className = "who";
          name.textContent = String(row.name);
          const score = document.createElement("span");
          score.className = "score";
          score.textContent = String(row.score);
          li.append(name, " ", score);
          return li;
        }),
      );
      ol.closest(".content")?.querySelector(".empty")?.remove();
    });
  }

  // Sound: nothing plays until the visitor has clicked or pressed a key in the profile, and they
  // can mute it. Every sound is made here from the built-in list; scripts only name them.
  let heard = false;
  let muted = false;
  let audio: { ctx: AudioContext; out: GainNode } | null = null;
  let soundWindow = 0;
  let soundsThisSecond = 0;
  const wake = () => (heard = true);
  document.addEventListener("pointerdown", wake, true);
  document.addEventListener("keydown", wake, true);

  function muteButton() {
    if (document.getElementById("sc-sound-mute")) return;
    const b = document.createElement("button");
    b.id = "sc-sound-mute";
    b.type = "button";
    const label = () => {
      b.textContent = muted ? "\u{1F507} Sound off" : "\u{1F50A} Sound on";
      b.setAttribute("aria-pressed", String(muted));
    };
    label();
    b.title = "Mute or unmute this profile's sounds";
    b.style.cssText = "position:fixed;right:8px;bottom:8px;z-index:2147483647;font:12px Verdana,sans-serif;padding:3px 8px;background:#fff;color:#000;border:1px solid #888;border-radius:4px;cursor:pointer;opacity:.85";
    b.addEventListener("click", () => {
      muted = !muted;
      label();
      if (muted) audio?.ctx.suspend().catch(() => {});
      else audio?.ctx.resume().catch(() => {});
    });
    document.body.appendChild(b);
  }

  function sound(cmd: Extract<Command, { op: "sound" | "note" }>) {
    if (!heard || muted || limits.soundsPerSecond <= 0) return;
    const now = performance.now();
    if (now - soundWindow >= 1000) {
      soundWindow = now;
      soundsThisSecond = 0;
    }
    if (++soundsThisSecond > limits.soundsPerSecond) return;
    try {
      if (!audio) {
        const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AC) return;
        const ctx = new AC();
        const out = ctx.createGain();
        out.gain.value = 1;
        out.connect(ctx.destination);
        audio = { ctx, out };
      }
      if (audio.ctx.state === "suspended") audio.ctx.resume().catch(() => {});
      const volume = Math.max(0, Math.min(1, Number(cmd.volume) || 0));
      if (cmd.op === "sound" && isSoundName(cmd.name)) playEffect(audio.ctx, audio.out, cmd.name, volume, Math.max(-12, Math.min(12, Number(cmd.pitch) || 0)));
      else if (cmd.op === "note" && Number.isFinite(cmd.freq) && cmd.freq >= 40 && cmd.freq <= 4000)
        playNote(audio.ctx, audio.out, cmd.freq, Math.min(MAX_NOTE, Number(cmd.time) || 0.3), volume, WAVES.includes(cmd.wave) ? cmd.wave : "sine");
      muteButton();
    } catch {}
  }

  function apply(cmd: Command) {
    if (cmd.op === "sound" || cmd.op === "note") return sound(cmd);
    if (cmd.op === "log") {
      console.log("[profile script]", cmd.text);
      return;
    }
    if (cmd.op === "score") {
      const now = performance.now();
      if (now - lastScore < limits.scoreInterval * 1000) return;
      lastScore = now;
      window.parent.postMessage({ type: "ourspace:score", score: cmd.n }, "*");
      return;
    }
    if (cmd.op === "space") {
      // The page around the frame (the site) asks the visitor before anything is saved.
      if (!spaceNames.has(cmd.space) || !Number.isFinite(cmd.n)) return;
      const now = performance.now();
      if (now - (lastSpaceScore.get(cmd.space) ?? -Infinity) < limits.scoreInterval * 1000) return;
      lastSpaceScore.set(cmd.space, now);
      window.parent.postMessage({ type: "ourspace:space-score", space: cmd.space, score: Math.round(cmd.n) }, "*");
      return;
    }
    if (cmd.op === "space-set" || cmd.op === "space-add") {
      // At most 10 store and counter writes a second leave the frame; the server limits more.
      if (!spaceNames.has(cmd.space)) return;
      const now = performance.now();
      while (spaceWrites.length && now - spaceWrites[0] >= 1000) spaceWrites.shift();
      if (spaceWrites.length >= 10) return;
      spaceWrites.push(now);
      window.parent.postMessage(
        cmd.op === "space-set"
          ? { type: "ourspace:space-write", space: cmd.space, op: "set", key: cmd.key, value: cmd.value }
          : { type: "ourspace:space-write", space: cmd.space, op: "add", n: cmd.n },
        "*",
      );
      return;
    }
    if (cmd.op === "keys") {
      if (!listening.has("\0keys")) {
        listening.add("\0keys");
        document.addEventListener("keydown", (e) => {
          if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", " "].includes(e.key)) e.preventDefault();
          worker?.postMessage({ t: "key", key: e.key });
        });
      }
      return;
    }
    const st = stateFor(cmd.box);
    if (!st) return;
    if (isFlash(cmd) && !allowFlash(st.flashes, performance.now(), limits.flashesPerSecond)) return;
    switch (cmd.op) {
      case "move":
      case "nudge":
        st.x = cmd.op === "move" ? cmd.x - st.homeX : st.x + cmd.x;
        st.y = cmd.op === "move" ? cmd.y - st.homeY : st.y + cmd.y;
        st.moveTime = cmd.time;
        st.ease = EASE_CSS[cmd.ease] ?? "ease";
        paint(st);
        break;
      case "spin":
        st.rot = cmd.deg;
        st.moveTime = cmd.time;
        paint(st);
        break;
      case "scale":
        st.scale = cmd.n;
        st.moveTime = cmd.time;
        paint(st);
        break;
      case "show":
      case "hide":
        st.el.style.visibility = cmd.op === "hide" ? "hidden" : "";
        break;
      case "fade":
        st.fadeTime = cmd.time;
        paint(st);
        st.el.style.opacity = String(cmd.to);
        break;
      case "text": {
        const target = st.el.querySelector<HTMLElement>(":scope > .content") ?? st.el;
        target.textContent = cmd.text;
        break;
      }
      case "image":
        st.el.querySelectorAll<HTMLElement>("img").forEach((img, i) => (img.style.display = i === cmd.n - 1 ? "" : "none"));
        break;
      case "style": {
        const v = safeStyle(cmd.prop, cmd.value);
        if (v !== null) st.el.style.setProperty(cmd.prop.trim().toLowerCase(), v);
        break;
      }
      case "listen": {
        const key = `${cmd.box}\0${cmd.event}`;
        if (listening.has(key)) break;
        listening.add(key);
        const dom = cmd.event === "click" ? "click" : cmd.event === "hover" ? "mouseenter" : "mouseleave";
        st.el.addEventListener(dom, () => worker?.postMessage({ t: "event", box: cmd.box, ev: cmd.event }));
        if (cmd.event === "click") st.el.style.cursor = st.el.style.cursor || "pointer";
        break;
      }
    }
  }

  function stop(reason: string) {
    worker?.terminate();
    worker = null;
    badge(`Profile scripts paused: ${reason}`);
  }

  function ensureWorker(): Worker | null {
    if (worker) return worker;
    try {
      worker = new Worker(URL.createObjectURL(new Blob([WORKER_SOURCE], { type: "text/javascript" })));
    } catch {
      badge("This browser couldn't start the profile's scripts.");
      return null;
    }
    lastPong = performance.now();
    worker.onmessage = (e) => {
      const m = e.data ?? {};
      if (m.t === "pong") lastPong = performance.now();
      else if (m.t === "cmds" && Array.isArray(m.cmds)) m.cmds.forEach(apply);
      else if (m.t === "stopped") {
        const unit = String(m.unit ?? "");
        const where = unit.startsWith("box:") ? `The script on box "${unit.slice(4)}"` : "The profile script";
        badge(`${where} paused: ${String(m.reason ?? "it stopped")}`);
      }
    };
    worker.onerror = () => stop("they hit an error");
    worker.postMessage({ t: "bounds", bounds: allBounds(), page: pageSize() });
    for (const [name, data] of spaces) worker.postMessage({ t: "space", name, data });

    const watch: WatchState = { lastTick: performance.now(), lastPong };
    const watchdog = setInterval(() => {
      if (!worker) return clearInterval(watchdog);
      watch.lastPong = Math.max(watch.lastPong, lastPong);
      if (watchdogTick(watch, performance.now())) {
        clearInterval(watchdog);
        stop("they stopped responding");
        return;
      }
      lastPong = watch.lastPong;
      worker.postMessage({ t: "ping" });
    }, PING_MS);

    // Listen on the whole document, not just the layout: the layout is a centered column, and
    // the page margins beside it are still the profile. Positions stay relative to the layout,
    // so they can be negative or wider than it out there.
    let pointer: { x: number; y: number } | null = null;
    let pending = false;
    const sendMouse = () => {
      if (!pointer || mouseQueued || !worker) return;
      mouseQueued = true;
      setTimeout(() => {
        mouseQueued = false;
        // A move that came in while throttled is sent now, so the last position is never lost.
        if (pending) {
          pending = false;
          sendMouse();
        }
      }, 33);
      const o = origin();
      worker.postMessage({ t: "mouse", x: pointer.x - o.left, y: pointer.y - o.top });
    };
    const queueMouse = () => {
      if (mouseQueued) pending = true;
      else sendMouse();
    };
    document.addEventListener("pointermove", (e) => {
      pointer = { x: e.clientX, y: e.clientY };
      queueMouse();
    });
    // Scrolling moves the page under a still cursor: its position in the layout changes even
    // though the pointer did not move, so send it again.
    window.addEventListener("scroll", queueMouse, { passive: true });
    if (typeof ResizeObserver !== "undefined") new ResizeObserver(reflow).observe(layout!);
    window.addEventListener("resize", reflow);
    // Opening a details box reflows the page too, sometimes without changing the layout's size.
    document.addEventListener("toggle", reflow, true);
    return worker;
  }

  function start(u: Unit) {
    ensureWorker()?.postMessage({ t: "start", unit: u.id, src: u.src, owner: u.owner, limits });
  }

  window.addEventListener("message", (e) => {
    if (e.source !== window.parent) return;
    const m = e.data;
    if (m?.type === "ourspace:scores" && Array.isArray(m.list)) {
      const list = m.list.slice(0, 100).map((r: any) => ({ name: String(r?.name ?? "").slice(0, 60), score: Number(r?.score) || 0 }));
      renderBoard(list);
      worker?.postMessage({ t: "scores", list });
    } else if (m?.type === "ourspace:space-data" && typeof m.space === "string" && Array.isArray(m.names)) {
      // `space` is the full name (host/name), `names` every name a script here uses for it.
      const data = cleanSpaceData(m.data);
      if (!data) return;
      if (data.kind === "board") renderBoard(data.top, m.space.slice(0, 60));
      for (const n of m.names.slice(0, 4)) {
        if (typeof n !== "string" || !spaceNames.has(n)) continue;
        spaces.set(n, data);
        worker?.postMessage({ t: "space", name: n, data });
      }
    }
  });

  const playButton = (label: string) => {
    const play = document.createElement("button");
    play.type = "button";
    play.className = "sc-script-play";
    play.textContent = "\u25B6 Play";
    play.setAttribute("aria-label", label);
    play.style.cssText =
      "font:bold 18px Verdana,sans-serif;padding:10px 22px;background:#f60;color:#fff;border:2px solid #fff;border-radius:6px;box-shadow:0 2px 6px rgba(0,0,0,.4);cursor:pointer";
    return play;
  };

  // Scripts tagged --@interactable (and every script, for visitors who prefer reduced motion)
  // wait for Play. A box script's Play button covers its own box, or the box named in the tag,
  // so visitors see where the game is and can't click into it before it starts. Scripts with
  // no box to cover share one Play button at the bottom of the window.
  const floating: Unit[] = [];
  for (const u of units) {
    if (!isInteractable(u.src) && !calm) {
      start(u);
      continue;
    }
    const hostName = playBox(u.src) ?? u.owner;
    const host = hostName ? findBox(hostName) : null;
    if (!host || host.querySelector(":scope > .sc-script-cover")) {
      floating.push(u);
      continue;
    }
    if (getComputedStyle(host).position === "static") host.style.position = "relative";
    const cover = document.createElement("div");
    cover.className = "sc-script-cover";
    cover.style.cssText =
      "position:absolute;inset:0;z-index:2147483646;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.45);cursor:pointer";
    cover.appendChild(playButton(calm ? "Play this box's animation" : "Play"));
    host.appendChild(cover);
    cover.addEventListener("click", () => {
      cover.remove();
      start(u);
    });
  }
  if (floating.length) {
    const play = playButton(calm ? "Play the profile's animations" : "Play");
    play.style.cssText += ";position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:2147483647";
    document.body.appendChild(play);
    play.addEventListener("click", () => {
      play.remove();
      floating.forEach(start);
    });
  }
})();
