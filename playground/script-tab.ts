/**
 * The editor's Script tab, shared by the playground and the live editor.
 *
 * A profile can have a profile-wide script and a script on any box. The tab edits one of them
 * at a time ("Script for"), and a box's inspector links straight to its script. Starter scripts
 * bring the boxes they need and attach themselves to one of them, so starters can sit side by
 * side. There's an instant syntax check when the page can run one.
 */
import type { ContainerInstance, Layout } from "../src/model.js";
import { SCRIPT_STARTERS } from "../src/script/starters.js";
import { button, note, section, type Editor } from "./editor.js";
import { allIds, eachBox, findBox, type Store } from "./store.js";

export interface ScriptTabOptions {
  /** Returns null or "line N: problem". The playground leaves this out. */
  checkSyntax?: (source: string) => string | null;
}

/** "" is the profile-wide script; anything else is a box name. */
type Target = string;

const scriptOf = (layout: Layout, target: Target): string => (target ? findBox(layout.containers, target)?.box.script ?? "" : layout.script ?? "");

/** A copy of the layout with one script replaced (an empty script is removed). */
export function withScript(layout: Layout, target: Target, src: string): Layout {
  const next: Layout = structuredClone(layout);
  if (!target) {
    if (src) next.script = src;
    else delete next.script;
    return next;
  }
  const hit = findBox(next.containers, target);
  if (hit) {
    if (src) hit.box.script = src;
    else delete hit.box.script;
  }
  return next;
}

/** Every script on the layout: the profile script first, then boxes in page order. */
export function scriptTargets(layout: Layout): { target: Target; src: string }[] {
  const out: { target: Target; src: string }[] = [];
  if (layout.script?.trim()) out.push({ target: "", src: layout.script });
  eachBox(layout.containers, (b) => {
    if (b.script?.trim()) out.push({ target: b.id, src: b.script });
  });
  return out;
}

/** Examples for "Insert an example". $BOX becomes self (a box's script) or box("name"). */
export const SNIPPETS: { label: string; code: string }[] = [
  { label: "Spin when clicked", code: `$BOX:on("click", function(b)\n  b:spin(360, 0.6)\n  after(0.6, function() b:spin(0, 0) end)\nend)` },
  { label: "Bob up and down forever", code: `local up = true\nevery(0.8, function()\n  $BOX:move_by(0, up and -8 or 8, { time = 0.8 })\n  up = not up\nend)` },
  { label: "Play a sound when clicked", code: `$BOX:on("click", function()\n  sound.play("coin")\nend)` },
  { label: "Count clicks", code: `local clicks = 0\n$BOX:on("click", function(b)\n  clicks = clicks + 1\n  b:set_text("clicked " .. clicks .. " times")\nend)` },
  { label: "Random message every few seconds", code: `local lines = { "thanks 4 the add!", "pc4pc?", "rawr" }\nevery(3, function()\n  $BOX:set_text(lines[random(1, #lines)])\nend)` },
  { label: "Fade in when the profile opens", code: `$BOX:fade(0, 0)\nafter(0.3, function() $BOX:fade(1, 1) end)` },
  { label: "React to a key", code: `on_key(function(key)\n  if key == " " then $BOX:scale(1.2, 0.2) end\nend)` },
];

export function setupScriptTab(store: Store, editor: Editor | null, opts: ScriptTabOptions = {}) {
  const box = document.getElementById("script") as HTMLTextAreaElement | null;
  const status = document.getElementById("script-status");
  const starter = document.getElementById("script-starter") as HTMLSelectElement | null;
  if (!box) return;

  // "Script for: [Whole profile | box ...]"
  const pick = document.createElement("select");
  pick.id = "script-target";
  pick.setAttribute("aria-label", "Which script to edit");
  const pickLabel = document.createElement("label");
  pickLabel.append("Script for ", pick);
  (starter?.parentElement ?? box.parentElement)?.prepend(pickLabel);
  let target: Target = "";

  const fillPicker = () => {
    const layout = store.layout;
    const options: HTMLOptionElement[] = [new Option(`Whole profile${layout.script?.trim() ? " ●" : ""}`, "")];
    const visit = (list: ContainerInstance[], depth: number) => {
      for (const b of list) {
        options.push(new Option(`${"  ".repeat(depth)}${b.id}${b.script?.trim() ? " ●" : ""}`, b.id));
        if (b.children) visit(b.children, depth + 1);
      }
    };
    visit(layout.containers, 0);
    if (target && !findBox(layout.containers, target)) target = "";
    pick.replaceChildren(...options);
    pick.value = target;
  };

  let setBadLine = (_n: number) => {};
  const check = () => {
    if (!status) return;
    const src = box.value;
    const where = target ? `the "${target}" box` : "your whole profile";
    const others = scriptTargets(store.layout).filter((t) => t.target !== target).length;
    const more = others ? ` ${others} other script${others === 1 ? "" : "s"} on this profile (marked ●).` : "";
    if (!src.trim()) {
      status.textContent = target
        ? `No script on the "${target}" box. Write one here; it sees this box as self.${more}`
        : `No profile-wide script. Pick a starter above, or pick a box to give it its own script.${more}`;
      status.className = "panel-note";
      return;
    }
    const total = scriptTargets(store.layout).reduce((n, t) => n + new TextEncoder().encode(t.src).length, 0) / 1024;
    const tag = /^\s*--\s*@interactable\b/m.test(src)
      ? ` Visitors press Play to start it (--@interactable)${target ? ", on this box" : ""}.`
      : " It starts as soon as the profile opens.";
    const problem = opts.checkSyntax?.(src) ?? null;
    status.textContent = problem
      ? `Problem on ${problem}`
      : `${opts.checkSyntax ? "Looks good." : "Saved with your layout."} This script is for ${where}.${tag}${more} All scripts: ${total.toFixed(1)} KB.`;
    status.className = problem ? "panel-note bad" : "panel-note";
    const lineNo = problem ? Number(/^line (\d+)/.exec(problem)?.[1] ?? 0) : 0;
    if (lineNo) {
      const jump = document.createElement("button");
      jump.type = "button";
      jump.className = "linklike";
      jump.textContent = `Go to line ${lineNo}`;
      jump.addEventListener("click", () => goToLine(lineNo));
      status.append(" ", jump);
    }
    setBadLine(lineNo);
  };

  const show = (t: Target) => {
    target = t;
    fillPicker();
    box.value = scriptOf(store.layout, target);
    box.placeholder = target
      ? `-- A script for the "${target}" box. Here, self is this box:\n-- self:on("click", function() self:spin(360, 0.5) end)`
      : "-- A script for your whole profile. Pick a starter above to see how scripts work.";
    check();
  };

  // Line numbers beside the code, with the line a problem is on marked.
  const wrap = document.createElement("div");
  wrap.className = "code-wrap";
  const gutter = document.createElement("pre");
  gutter.className = "code-gutter";
  gutter.setAttribute("aria-hidden", "true");
  box.replaceWith(wrap);
  wrap.append(gutter, box);
  let badLine = 0;
  const drawGutter = () => {
    const n = Math.max(1, box.value.split("\n").length);
    const lines: HTMLElement[] = [];
    for (let i = 1; i <= n; i++) {
      const span = document.createElement("span");
      span.textContent = String(i);
      if (i === badLine) span.className = "bad";
      lines.push(span);
    }
    gutter.replaceChildren(...lines);
    gutter.scrollTop = box.scrollTop;
  };
  box.addEventListener("scroll", () => { gutter.scrollTop = box.scrollTop; });
  /** Selects line n in the code, so the problem is right there. */
  const goToLine = (n: number) => {
    const lines = box.value.split("\n");
    const start = lines.slice(0, n - 1).reduce((a, l) => a + l.length + 1, 0);
    box.focus();
    box.setSelectionRange(start, start + (lines[n - 1]?.length ?? 0));
    const lh = parseFloat(getComputedStyle(box).lineHeight) || 20;
    box.scrollTop = Math.max(0, (n - 3) * lh);
  };

  store.on((layout, source) => {
    fillPicker();
    const now = scriptOf(layout, target);
    if (source !== "script" && box.value !== now) box.value = now;
    check();
  });
  show("");

  pick.addEventListener("change", () => show(pick.value));
  box.addEventListener("input", () => {
    store.set(withScript(store.layout, target, box.value), "script", `script-typing:${target}`);
  });
  setBadLine = (n: number) => { badLine = n; drawGutter(); };
  box.addEventListener("input", drawGutter);
  drawGutter();
  box.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // Keep the indent of the line above (one step more after "then", "do", "function(...)" or "{").
      const before = box.value.slice(0, box.selectionStart);
      const line = before.slice(before.lastIndexOf("\n") + 1);
      const indent = /^\s*/.exec(line)![0] + (/(\bthen|\bdo|\bfunction\s*[\w.:]*\([^)]*\)|\belse|\brepeat|\{)\s*$/.test(line) ? "  " : "");
      e.preventDefault();
      box.setRangeText("\n" + indent, box.selectionStart, box.selectionEnd, "end");
      box.dispatchEvent(new Event("input"));
      return;
    }
    if (e.key !== "Tab" || e.shiftKey) return;
    e.preventDefault();
    box.setRangeText("  ", box.selectionStart, box.selectionEnd, "end");
    box.dispatchEvent(new Event("input"));
  });

  // "Insert an example": short snippets that show the OurSpace commands, put in at the cursor.
  const examples = document.createElement("select");
  examples.setAttribute("aria-label", "Insert an example");
  examples.append(new Option("Insert an example…", ""), ...SNIPPETS.map((sn, i) => new Option(sn.label, String(i))));
  examples.addEventListener("change", () => {
    const sn = SNIPPETS[Number(examples.value)];
    examples.value = "";
    if (!sn) return;
    const firstBox = store.layout.containers[0]?.id ?? "about";
    const who = target ? "self" : `box("${firstBox}")`;
    const code = sn.code.replace(/\$BOX/g, who);
    const at = box.selectionStart;
    const pre = at > 0 && box.value[at - 1] !== "\n" ? "\n" : "";
    box.focus();
    box.setRangeText(pre + code + "\n", at, box.selectionEnd, "end");
    box.dispatchEvent(new Event("input"));
  });
  (starter?.parentElement ?? wrap.parentElement)?.append(examples);

  /** Opens the Script tab on one box's script. */
  const openFor = (id: Target) => {
    document.getElementById("tab-script")?.click();
    show(id);
    box.focus();
  };

  // The box inspector shows whether the box has a script, with a link to it.
  editor?.inspectorExtras.push((b) => {
    const has = !!b.script?.trim();
    const lines = has ? b.script!.trim().split("\n").length : 0;
    return section(
      "Script",
      note(has ? `This box has a script (${lines} line${lines === 1 ? "" : "s"}). In it, self is this box.` : "Give this box its own script: games, effects, anything that should travel with the box."),
      button(has ? "Edit this box's script" : "Add a script to this box", () => openFor(b.id)),
    );
  });

  if (starter) {
    for (const [key, s] of Object.entries(SCRIPT_STARTERS)) starter.append(Object.assign(document.createElement("option"), { value: key, textContent: s.label, title: s.description }));
    starter.addEventListener("change", () => {
      const key = starter.value;
      starter.value = "";
      const s = SCRIPT_STARTERS[key];
      if (!s) return;
      const replaced = starterReplaces(store.layout, key);
      const existing = s.scriptBox
        ? findBox(store.layout.containers, s.scriptBox)?.box.script?.trim() && !replaced.includes(s.scriptBox)
        : store.layout.script?.trim();
      const asks = [
        replaced.length ? `replaces your ${replaced.map((id) => `"${id}"`).join(", ")} box${replaced.length === 1 ? "" : "es"}` : "",
        existing ? (s.scriptBox ? `replaces the script on your "${s.scriptBox}" box` : "replaces your whole-profile script") : "",
      ].filter(Boolean);
      if (asks.length && !confirm(`Add "${s.label}"? This ${asks.join(" and ")}. You can undo it.`)) return;
      store.set(withStarter(store.layout, key), "file");
      show(s.scriptBox);
    });
  }
}

/** Finds a box anywhere in the layout by id. */
function findById(list: ContainerInstance[], id: string): ContainerInstance | null {
  return findBox(list, id)?.box ?? null;
}

/** Removes boxes with these ids anywhere in the layout. */
function without(list: ContainerInstance[], ids: Set<string>): ContainerInstance[] {
  return list.filter((b) => !ids.has(b.id)).map((b) => (b.children ? { ...b, children: without(b.children, ids) } : b));
}

/**
 * Starter boxes that would replace a box you already have: one with the same name but a
 * different type, or one the starter builds from other boxes (like the game, which holds the
 * star). Boxes you already have with the same name and type are kept, with your changes.
 */
export function starterReplaces(layout: Layout, key: string): string[] {
  const out: string[] = [];
  for (const b of SCRIPT_STARTERS[key]?.boxes ?? []) {
    const mine = findById(layout.containers, b.id);
    const parts = [...allIds(b.children ?? [])].filter((id) => findById(layout.containers, id));
    const sameShape = mine && mine.type === b.type;
    // Parts that exist but aren't inside the box the starter builds them into.
    const loose = parts.filter((id) => !(sameShape && findById(mine.children ?? [], id)));
    if ((mine && !sameShape) || loose.length) out.push(...(mine ? [b.id] : []), ...parts);
  }
  return [...new Set(out)];
}

/**
 * The layout with a starter added: any of its boxes that aren't there yet, and its script on
 * its own box. Other scripts on the profile stay as they are.
 */
export function withStarter(layout: Layout, key: string): Layout {
  const s = SCRIPT_STARTERS[key];
  const next: Layout = structuredClone(layout);
  next.containers = without(next.containers, new Set(starterReplaces(layout, key)));
  const taken = allIds(next.containers);
  const free = next.canvas?.mode === "free";
  // On a free canvas, new boxes go below everything that's already there instead of on top of it.
  const bottom = (list: ContainerInstance[]) =>
    Math.max(0, ...list.map((b) => (b.placement && "h" in b.placement && !b.hidden ? b.placement.y + b.placement.h : 0)));
  const adding = s.boxes.filter((b) => !taken.has(b.id));
  const top = Math.min(...adding.map((b) => (b.placement && "y" in b.placement ? b.placement.y : 0)));
  const shift = free && next.containers.length ? bottom(next.containers) + 24 - top : 0;
  for (const b of adding) {
    const copy: ContainerInstance = structuredClone(b);
    if (!free) delete copy.placement;
    else if (copy.placement && "y" in copy.placement) copy.placement.y += shift;
    next.containers.push(copy);
  }
  if (!s.scriptBox) next.script = s.script;
  else {
    const host = findBox(next.containers, s.scriptBox);
    if (host) host.box.script = s.script;
  }
  return next;
}
