/**
 * Runs a profile's Lua scripts in the preview, offline, the way visitors' browsers will.
 *
 * The live site loads the runtime from the content origin. Here the same runtime (built from
 * src/script/frame.ts and worker.ts with the same Fengari patches) is bundled into the page and
 * put inline into an opaque-origin frame, allowed by its hash in the frame's CSP. Nothing else in
 * the frame can run: the profile HTML went through the same sanitizer, and the CSP lists only
 * that one script. A small console shim before the runtime forwards print(), errors and pause
 * notices to the page, which shows them in the Console tab.
 */

declare const __LUA_RUNTIME__: string;
declare const __LUA_RUNTIME_HASH__: string;

/** Placeholder address the renderer writes into the script tag; swapped for the inline runtime. */
export const RUNTIME_URL = "https://runtime.invalid/lua-runtime.js";

/** Pretend shared spaces: what scripts wrote while running, kept until the page reloads. */
export type MockSpace =
  | { kind: "board"; top: { name: string; score: number }[] }
  | { kind: "store"; entries: { key: string; value: string | number | boolean }[] }
  | { kind: "counter"; value: number };

export type LogLevel = "log" | "error" | "warn" | "info" | "event";

/**
 * Turns a rendered, preview-ready profile document into one that runs its scripts here.
 * `doc` must have come from renderProfileDocument with `script.runtimeUrl` = RUNTIME_URL.
 */
export function inlineRuntime(doc: string): string {
  const tag = `<script src="${RUNTIME_URL}" defer></script>`;
  if (!doc.includes(tag)) return doc;
  // The runtime looks for the profile when it starts, so it goes at the end of the body.
  doc = doc.replace(tag, "");
  doc = doc.replace(/(<meta http-equiv="Content-Security-Policy" content=")([^"]*)"/, (_m, a: string, csp: string) => {
    const kept = csp.split(";").map((d) => d.trim()).filter((d) => d && !/^(script-src|worker-src)\b/.test(d));
    return `${a}${[...kept, `script-src '${__LUA_RUNTIME_HASH__}'`, "worker-src blob:"].join("; ")}"`;
  });
  const at = doc.lastIndexOf("</body>");
  const script = `<script>${__LUA_RUNTIME__}</script>`;
  return at < 0 ? doc + script : doc.slice(0, at) + script + doc.slice(at);
}

export interface Runner {
  readonly running: boolean;
  start(doc: string): void;
  stop(): void;
  log(level: LogLevel, text: string): void;
  clear(): void;
  /** Forget what scripts wrote to pretend shared spaces. */
  resetSpaces(): void;
}

export interface RunnerEls {
  frame: HTMLIFrameElement;
  outer: HTMLElement;
  list: HTMLOListElement;
  count: HTMLElement;
  /** Whether writes to shared spaces should be kept and sent back, like the site would. */
  keepSpaces: () => boolean;
  onChange: (running: boolean) => void;
}

const MAX_LINES = 500;

export function createRunner(els: RunnerEls): Runner {
  let running = false;
  let unseen = 0;
  const spaces = new Map<string, MockSpace>();

  function log(level: LogLevel, text: string) {
    const li = document.createElement("li");
    li.className = level;
    const t = document.createElement("time");
    t.textContent = new Date().toLocaleTimeString();
    li.append(t, document.createTextNode(text));
    els.list.append(li);
    while (els.list.childElementCount > MAX_LINES) els.list.firstElementChild?.remove();
    li.scrollIntoView({ block: "nearest" });
    if (els.list.offsetParent === null) {
      unseen++;
      els.count.textContent = String(unseen);
      els.count.hidden = false;
    }
  }

  // The badge only counts lines that arrive while the Console is hidden.
  new IntersectionObserver((e) => {
    if (e.some((x) => x.isIntersecting)) {
      unseen = 0;
      els.count.hidden = true;
    }
  }).observe(els.list);

  function send(space: string, data: MockSpace) {
    els.frame.contentWindow?.postMessage({ type: "ourspace:space-data", space, names: [space], data }, "*");
  }

  function write(space: string, change: (s: MockSpace | undefined) => MockSpace) {
    if (!els.keepSpaces()) return;
    const next = change(spaces.get(space));
    spaces.set(space, next);
    send(space, next);
  }

  window.addEventListener("message", (e) => {
    if (e.source !== els.frame.contentWindow || !running) return;
    const m = e.data ?? {};
    switch (m.type) {
      case "ourspace:builder-log": {
        const text = String(m.text ?? "");
        const level: LogLevel = m.level === "warn" ? "warn" : m.level === "error" || text.startsWith("Error:") ? "error" : "log";
        log(level, text);
        break;
      }
      case "ourspace:space-watch":
        for (const n of Array.isArray(m.names) ? m.names : []) {
          if (typeof n !== "string") continue;
          log("info", `Script uses the shared space "${n}".`);
          const known = spaces.get(n);
          if (known) send(n, known);
        }
        break;
      case "ourspace:score":
        log("event", `Score sent: ${Number(m.score)} (the site saves it to your High scores box).`);
        break;
      case "ourspace:space-score": {
        const score = Number(m.score) || 0;
        log("event", `Score ${score} sent to shared board "${m.space}". The site asks the visitor to join first.`);
        write(String(m.space), (s) => {
          const top = s?.kind === "board" ? s.top.filter((r) => r.name !== "You") : [];
          const best = Math.max(score, (s?.kind === "board" && s.top.find((r) => r.name === "You")?.score) || -Infinity);
          top.push({ name: "You", score: best });
          top.sort((a, b) => b.score - a.score);
          return { kind: "board", top: top.slice(0, 10) };
        });
        break;
      }
      case "ourspace:space-write": {
        const space = String(m.space);
        if (m.op === "add") {
          log("event", `Counter "${space}" + ${Number(m.n)}.`);
          write(space, (s) => ({ kind: "counter", value: (s?.kind === "counter" ? s.value : 0) + (Number(m.n) || 0) }));
        } else {
          log("event", `Store "${space}": ${String(m.key)} = ${JSON.stringify(m.value)}.`);
          write(space, (s) => {
            const entries = s?.kind === "store" ? s.entries.filter((x) => x.key !== String(m.key)) : [];
            return { kind: "store", entries: [{ key: String(m.key), value: m.value }, ...entries].slice(0, 100) };
          });
        }
        break;
      }
    }
  });

  return {
    get running() {
      return running;
    },
    start(doc) {
      running = true;
      els.outer.classList.add("running");
      els.frame.hidden = false;
      els.frame.srcdoc = doc;
      log("info", "Scripts started.");
      els.onChange(true);
    },
    stop() {
      if (!running) return;
      running = false;
      els.frame.srcdoc = "";
      els.frame.hidden = true;
      els.outer.classList.remove("running");
      log("info", "Scripts stopped.");
      els.onChange(false);
    },
    log,
    clear() {
      els.list.replaceChildren();
      unseen = 0;
      els.count.hidden = true;
    },
    resetSpaces() {
      spaces.clear();
    },
  };
}
