/**
 * Design mode: a drag-and-drop editor drawn OVER the rendered profile.
 *
 * The profile itself stays a script-free sandboxed document. This editor lives in the parent
 * page: it reads where each box was drawn, puts outlines and handles on top, and turns every
 * gesture into an edit of the Layout (placement, style, props). The compiler then re-checks it
 * like any other edit, so the visual editor can never produce something raw CSS couldn't.
 */
import { CONTAINER_TYPES, containerType, EXTRA_HTML_KEY, EMBED_PROVIDERS, type PropSpec } from "../src/containers.js";
import type { ContainerInstance, FreePlacement, GridPlacement, Layout, Placement } from "../src/model.js";
import { allIds, eachBox, findBox, renameCopy, renameRefs, uniqueId, type Store } from "./store.js";
import { htmlFields } from "./html-tab.js";
import { htmlTree, previewNodePath, previewElement } from "./html-tree.js";
import { UPLOAD_LABELS } from "./samples.js";
import { ENTER_EFFECTS, HOVER_EFFECTS, IDLE_EFFECTS, WEATHER, type BoxEffects, type PageEffects } from "../src/effects.js";
import { STARTER_BOX_HTML } from "./presets.js";
import { STOCK_HTML } from "./stock.js";
import { isCustomBox, PERSONAL_BOX_TYPES } from "../src/steal.js";
import { readVisualCss, updateVisualCss, renameDirectCss, duplicateDirectCss, type VisualTarget } from "./css-bridge.js";
import { applyClassicOrder, canNest, classicSlot, columnOf, moveIntoGroup, moveToPage, parentOf, setClassicColumn, setSplit, SPLIT_DEFAULT, SPLIT_MAX, SPLIT_MIN, toSections, type ArrangeItem, type ClassicColumn } from "./arrange.js";

const GRID = 8;
const EDGE_SNAP = 6;
const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
type Handle = (typeof HANDLES)[number] | "move" | "rotate";
/** Angles a turning box sticks to (unless snapping is off), and how close it has to come. */
const ANGLE_STOPS = [-180, -90, -45, 0, 45, 90, 180];
const ANGLE_SNAP = 4;

export const STYLE_MODIFIERS = [
  { label: "Rounded corners", property: "border-radius", value: "12px" },
  { label: "Soft shadow", property: "box-shadow", value: "0 4px 12px rgba(0,0,0,.2)" },
  { label: "Outline", property: "border", value: "2px solid currentColor" },
  { label: "Center text", property: "text-align", value: "center" },
  { label: "Extra padding", property: "padding", value: "16px" },
  { label: "Translucent", property: "opacity", value: "0.75" },
] as const;

const STYLE_FONTS = ["", "Verdana, sans-serif", "Arial, sans-serif", "Tahoma, sans-serif", "Trebuchet MS, sans-serif", "Georgia, serif", "Times New Roman, serif", "Courier New, monospace", "Comic Sans MS, cursive", "Impact, sans-serif"];
const THEME_TOKENS: [string, string, string][] = [
  ["bg", "Page background", "#e5e5e5"],
  ["text", "Text", "#000000"],
  ["link", "Links", "#003399"],
  ["accent", "Headings", "#ff6600"],
  ["box-bg", "Box background", "#ffffff"],
  ["box-border", "Box border", "#6699cc"],
  ["title-bg", "Title bar", "#6699cc"],
  ["title-text", "Title text", "#ffffff"],
  ["label-bg", "Labels", "#b1d0f0"],
];

/** Starting settings for a newly added box, so it shows something right away. */
export const STARTERS: Record<string, { props?: Record<string, unknown>; title?: string; w: number; h: number }> = {
  header: { w: 560, h: 190 },
  contact: { w: 300, h: 110 },
  blurbs: { w: 420, h: 260, props: { aboutMe: "<p>Tell people about yourself.</p>", meet: "<p>Who would you like to meet?</p>" } },
  interests: { w: 360, h: 220, props: { general: "drawing, music, staying up late", music: "your favorite bands" } },
  top8: { w: 460, h: 300 },
  comments: { w: 460, h: 320, props: { count: 3 } },
  "music-player": { w: 320, h: 130, props: { track: "media:song", song: "Song title", artist: "Artist" } },
  embed: { w: 420, h: 120, props: { provider: "youtube", id: "dQw4w9WgXcQ" } },
  image: { w: 220, h: 220, props: { src: "media:me", alt: "" } },
  box: { w: 300, h: 160, title: "My box", props: { html: STARTER_BOX_HTML } },
  links: { w: 280, h: 160, props: { items: [{ label: "my art blog", url: "https://example.org/art" }] } },
  marquee: { w: 400, h: 40, props: { text: "~*~ thanks for the add ~*~" } },
  group: { w: 600, h: 220, props: { direction: "row", gap: 8 } },
};

/** What the picture/song picker offers. The live site swaps these for its built-in art. */
export const MEDIA_PICKER = {
  labels: Object.fromEntries(Object.entries(UPLOAD_LABELS).filter(([key]) => key !== "media:song")) as Record<string, string>,
  audioLabels: { "media:song": UPLOAD_LABELS["media:song"] } as Record<string, string>,
  audioLibrary: undefined as string | undefined,
  hint: "On the real site you'd upload a file. Web addresses are copied to our server.",
  /** Picture choices shown as clickable thumbnails (the live site fills in the member's photos). */
  thumbs: {} as Record<string, string>,
  /** Uploads a picture and returns its `media:` reference; only on the live site. */
  uploadPhoto: undefined as ((file: File) => Promise<string>) | undefined,
};

export interface EditorEls {
  frame: HTMLIFrameElement;
  overlay: HTMLDivElement;
  panel: HTMLDivElement;
}

export class Editor {
  active = false;
  designMode = true;
  selectedHtml: {field:string;path:string} | null = null;
  private contentMode = false;
  onHtmlContentOpen?:()=>void;
  private previewLayout: Layout | null = null;
  selectionListeners: ((id: string | null, inner: {field:string;path:string} | null) => void)[] = [];
  contentInspector?: (box: ContainerInstance) => HTMLElement | null;
  /** Extra sections for the "Add a box" panel (e.g. My boxes). */
  paletteExtras: (() => HTMLElement | null)[] = [];
  /** Extra sections for a selected box's inspector (e.g. its script, Save to My boxes). */
  inspectorExtras: ((box: ContainerInstance) => HTMLElement | null)[] = [];
  selected: string | null = null;
  snap = true;
  private paletteDrag: string | null = null;
  private modifierDrag: number | null = null;
  private toolboxOpen = true;
  private themeOpen = false;
  private modifiersOpen = false;
  private drag: null | {
    id: string;
    handle: Handle;
    startX: number;
    startY: number;
    start: Required<Pick<FreePlacement, "x" | "y" | "w" | "h">>;
    now: Required<Pick<FreePlacement, "x" | "y" | "w" | "h">>;
    moved: boolean;
    /** Turning: the box's centre on screen, the pointer's starting angle and the box's tilt. */
    turn?: { cx: number; cy: number; from: number; rot: number; now: number };
    /** Rearranging and reshaping without free placement: where the box will land, or its new shape. */
    arrange?: Arrange;
    /** A free-placement move that will drop the box into a group instead. */
    into?: GroupDrop | null;
  } = null;

  constructor(private store: Store, private els: EditorEls) {
    const ov = els.overlay;
    ov.addEventListener("pointerdown", (e) => this.onDown(e));
    ov.addEventListener("pointermove", (e) => this.onMove(e));
    ov.addEventListener("pointerup", (e) => this.onUp(e));
    ov.addEventListener("pointercancel", (e) => this.onUp(e));
    ov.addEventListener("dragover", (e) => {
      if (!this.active || !this.designMode || (this.modifierDrag === null && (!this.paletteDrag || !this.free || this.stacked))) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      ov.classList.add("palette-drop");
    });
    ov.addEventListener("dragleave", () => ov.classList.remove("palette-drop"));
    ov.addEventListener("drop", (e) => {
      const type = this.paletteDrag;
      const modifier = this.modifierDrag;
      this.paletteDrag = null;
      this.modifierDrag = null;
      ov.classList.remove("palette-drop");
      if (modifier !== null && this.active && this.designMode) {
        e.preventDefault();
        const id = this.boxAt(e.clientX, e.clientY);
        if (id) this.applyModifier(id, modifier);
        return;
      }
      if (!type || !this.active || !this.designMode || !this.free || this.stacked) return;
      e.preventDefault();
      const canvas = this.doc?.querySelector(".sc-free")?.getBoundingClientRect();
      if (!canvas) return;
      const frame = this.els.frame.getBoundingClientRect();
      this.add(type, { x: (e.clientX - frame.left) / this.scale - canvas.left, y: (e.clientY - frame.top) / this.scale - canvas.top });
    });
    window.addEventListener("keydown", (e) => this.onKey(e));
    window.addEventListener("resize", () => this.refresh());
  }

  get doc(): Document | null {
    try {
      return this.els.frame.contentDocument;
    } catch {
      return null;
    }
  }
  /** At phone width the profile falls back to one column, so positions there aren't the real ones. */
  private get stacked(): boolean {
    return this.els.frame.clientWidth <= 640;
  }
  /** How much the preview is scaled down to fit (1 = actual size). */
  private get scale(): number {
    const f = this.els.frame;
    return f.offsetWidth ? f.getBoundingClientRect().width / f.offsetWidth : 1;
  }
  private get free(): boolean {
    return this.store.layout.canvas?.mode === "free";
  }
  private get grid(): boolean {
    return this.store.layout.canvas?.mode === "grid";
  }
  private get classic(): boolean {
    const m = this.store.layout.canvas?.mode;
    return m !== "free" && m !== "grid";
  }
  private columnOfBox(id: string): ClassicColumn {
    const b = this.store.layout.containers.find((c) => c.id === id);
    return b ? columnOf(b) : "left";
  }

  setActive(on: boolean, design = this.designMode) {
    this.designMode = design;
    this.active = on;
    this.els.overlay.classList.toggle("on", on);
    const hint = document.getElementById("design-mode-hint");
    const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
    if (hint) hint.textContent = on
      ? design
        ? touch ? "Tap a box to edit it. Use Move up and Move down in its settings to rearrange." : "Click content to select an element; Alt-click selects its box. Drag box titles or handles to move."
        : touch ? "Tap a box or element to see its source." : "Click a box or HTML element to inspect its source; drag a box to move it."
      : "Preview only.";
    document.getElementById("edit-design")?.setAttribute("aria-pressed", String(on && design));
    this.refresh();
    this.renderPanel();
  }

  /**
   * Effects hold still while you edit, so boxes stay where the handles say and entrances don't
   * replay on every change. They play in Preview, as visitors see them.
   */
  private pauseEffects() {
    const doc = this.doc;
    if (!doc?.head) return;
    let style = doc.getElementById("ed-fx-pause");
    if (this.active && !style) {
      style = doc.createElement("style");
      style.id = "ed-fx-pause";
      style.textContent = ".sc-root .sc-box{animation:none!important}.sc-weather{display:none!important}";
      doc.head.append(style);
    } else if (!this.active && style) style.remove();
  }

  /** Called after every render of the profile. */
  attachFrame() {
    this.refresh();
  }

  setPreviewLayout(layout: Layout) { this.previewLayout = layout; this.refresh(); }

  /**
   * Every box as an outline: groups with their boxes indented, each named by its title or the
   * start of its text. Picking one selects it and brings it into view in the preview.
   */
  private boxOutline(layout: Layout): HTMLElement {
    const wrapEl = document.createElement("div");
    wrapEl.className = "design-picker box-outline-wrap";
    const label = document.createElement("span");
    label.className = "box-outline-label";
    label.id = "box-outline-label";
    label.textContent = "Your boxes";
    const list = document.createElement("ul");
    list.className = "box-outline";
    list.setAttribute("aria-labelledby", label.id);
    const item = (text: string, sub: string, id: string | null, depth: number) => {
      const li = document.createElement("li");
      const b = button("", () => { this.select(id); if (id) this.revealBox(id); });
      b.className = "box-outline-item" + (id === this.selected || (!id && !this.selected) ? " current" : "");
      b.style.paddingLeft = `${8 + depth * 14}px`;
      b.setAttribute("aria-pressed", String(id === this.selected || (!id && !this.selected)));
      const name = document.createElement("span");
      name.textContent = text;
      b.append(name);
      if (sub) {
        const small = document.createElement("small");
        small.textContent = sub;
        b.append(small);
      }
      li.append(b);
      list.append(li);
    };
    item("Page (theme, background, effects)", "", null, 0);
    const walk = (boxes: ContainerInstance[], depth: number) => {
      for (const box of boxes) {
        const kind = CONTAINER_TYPES[box.type]?.label || box.type;
        const named = boxLabel(box);
        item(named || kind, named ? kind : `#${box.id}`, box.id, depth);
        if (box.children) walk(box.children, depth + 1);
      }
    };
    walk(layout.containers, 0);
    wrapEl.append(label, list);
    // Keep the current box in sight in a long list.
    queueMicrotask(() => list.querySelector<HTMLElement>(".current")?.scrollIntoView({ block: "nearest" }));
    return wrapEl;
  }

  /** Moves a box one place up or down among its neighbours (its own column, on a classic page). */
  moveStep(id: string, dir: -1 | 1) {
    this.store.update((l) => {
      const parent = parentOf(l, id);
      const list = parent?.children ?? l.containers;
      const at = list.findIndex((b) => b.id === id);
      if (at < 0) return;
      const col = !parent && this.classic ? columnOf(list[at]) : null;
      let j = at + dir;
      while (j >= 0 && j < list.length && col && col !== "full" && columnOf(list[j]) !== col && columnOf(list[j]) !== "full") j += dir;
      if (j < 0 || j >= list.length) return;
      [list[at], list[j]] = [list[j], list[at]];
    }, "inspector", `${id}:move`);
    this.select(id);
    this.revealBox(id);
  }

  /** Scrolls the preview so a box is in view, and flashes its outline. */
  revealBox(id: string) {
    requestAnimationFrame(() => {
      const outline = Array.from(this.els.overlay.querySelectorAll<HTMLElement>(".ov-box.sel"))[0];
      if (!outline) return;
      outline.scrollIntoView({ block: "center", behavior: "smooth" });
      outline.classList.remove("flash");
      void outline.offsetWidth;
      outline.classList.add("flash");
    });
  }

  select(id: string | null, inner: {field:string;path:string} | null = null, stayContent=false) {
    if (id !== this.selected) this.toolboxOpen = id === null;
    if(id && (inner || stayContent) && (!this.contentMode || id!==this.selected))this.onHtmlContentOpen?.();
    this.selected = id;
    this.selectedHtml = inner;
    this.contentMode=!!inner || stayContent;
    this.refresh();
    this.renderPanel();
    for (const listener of this.selectionListeners) listener(id, inner);
  }

  // ---------------------------------------------------------------------------------------
  // Overlay: outlines, handles, guides

  refresh() {
    const ov = this.els.overlay;
    ov.replaceChildren();
    this.pauseEffects();
    if (!this.active) return;
    const doc = this.doc;
    if (!doc) return;
    for (const el of Array.from(doc.querySelectorAll<HTMLElement>("section.sc-box"))) {
      const id = el.id.replace(/^u-/, "");
      // Outline the box as drawn, tilt included: its centre stays put when it turns, and
      // offsetWidth/offsetHeight are its size before the tilt.
      const r = el.getBoundingClientRect();
      const w = el.offsetWidth || r.width, h = el.offsetHeight || r.height;
      const rot = this.drag?.turn && this.drag.id === id ? this.drag.turn.now : this.stacked ? 0 : this.rotationOf(id);
      const left = r.left + r.width / 2 - w / 2, top = r.top + r.height / 2 - h / 2;
      const o = document.createElement("div");
      o.className = "ov-box" + (id === this.selected ? " sel" : "");
      Object.assign(o.style, { left: `${left}px`, top: `${top}px`, width: `${w}px`, height: `${h}px`, rotate: rot ? `${rot}deg` : "" });
      if (id === this.selected) {
        const tag = document.createElement("span");
        tag.className = top < 24 && !rot ? "ov-tag inside" : "ov-tag";
        tag.textContent = this.drag?.turn ? `${rot}°` : `#${id}`;
        o.append(tag);
        const shaping = this.designMode && !this.selectedHtml && this.isTopLevel(id) && !this.stacked;
        if (shaping && (this.free || this.grid)) {
          for (const h of HANDLES) {
            const hd = document.createElement("span");
            hd.className = `ov-h ov-${h}`;
            hd.dataset.handle = h;
            o.append(hd);
          }
        }
        if (shaping && this.classic) {
          // Side handles: drag across the middle line to make a box span both columns, or back.
          const col = this.columnOfBox(id);
          for (const side of col === "full" ? (["e", "w"] as const) : col === "left" ? (["e"] as const) : (["w"] as const)) {
            const hd = document.createElement("span");
            hd.className = `ov-h ov-${side} ov-span`;
            hd.dataset.handle = `span-${side}`;
            hd.title = col === "full" ? "Drag toward the middle to put this box back in one column" : "Drag across the middle line to make this box span both columns";
            o.append(hd);
          }
        }
        if (this.designMode && !this.selectedHtml && !this.stacked) {
          const turn = document.createElement("span");
          // Near the top of the preview there's no room above the box, so it goes below.
          turn.className = top < 36 ? "ov-rot below" : "ov-rot";
          turn.dataset.handle = "rotate";
          turn.title = "Drag to turn the box. Hold Shift for 15° steps, Alt to turn freely.";
          o.append(turn);
        }
      }
      ov.append(o);
    }
    if (this.classic && this.designMode && !this.stacked) this.splitBars();
    if (this.selected && this.selectedHtml) {
      const el = this.innerPreview(this.selected,this.selectedHtml);
      if(el) { const r=el.getBoundingClientRect(); const mark=document.createElement("div"); mark.className="ov-inner"; Object.assign(mark.style,{left:r.left+"px",top:r.top+"px",width:r.width+"px",height:r.height+"px"}); ov.append(mark); }
    }
  }

  private guides(xs: number[], ys: number[]) {
    const canvas = this.doc?.querySelector(".sc-free")?.getBoundingClientRect();
    if (!canvas) return;
    for (const x of xs) {
      const g = document.createElement("div");
      g.className = "ov-guide v";
      Object.assign(g.style, { left: `${canvas.left + x}px`, top: "0", height: "100%" });
      this.els.overlay.append(g);
    }
    for (const y of ys) {
      const g = document.createElement("div");
      g.className = "ov-guide h";
      Object.assign(g.style, { top: `${canvas.top + y}px`, left: "0", width: "100%" });
      this.els.overlay.append(g);
    }
  }

  private isTopLevel(id: string) {
    return this.store.layout.containers.some((c) => c.id === id);
  }

  private fieldRoot(id:string,key:string): Element | null {
    const box=Array.from(this.doc?.querySelectorAll("section.sc-box") ?? []).find(el=>el.id==="u-"+id);
    const content=box?.querySelector(":scope > .content");
    const type=findBox(this.store.layout.containers,id)?.box.type;
    if(key===EXTRA_HTML_KEY) return content?.querySelector(":scope > .sc-extra-html") ?? null;
    if(type==="box" && key==="html") return content ?? null;
    if(type==="blurbs") return content?.querySelector(key==="aboutMe"?":scope > .about-me":":scope > .meet") ?? null;
    return null;
  }
  private fieldTree(id:string,key:string) {
    const field=htmlFields(this.store.layout,id).find(f=>f.key===key);
    const painted=this.previewLayout && htmlFields(this.previewLayout,id).find(f=>f.key===key);
    return field && painted && field.value===painted.value ? htmlTree(field.value) : null;
  }
  computedHtmlStyle():Record<string,string>|null {
    if(!this.selected || !this.selectedHtml)return null;const el=this.innerPreview(this.selected,this.selectedHtml);if(!el)return null;
    const computed=this.doc?.defaultView?.getComputedStyle(el);if(!computed)return null;
    return Object.fromEntries(["color","background-color","font-size","font-family","font-weight","line-height","padding","margin","border-radius","opacity"].map(k=>[k,computed.getPropertyValue(k)]));
  }
  private innerPreview(id:string,inner:{field:string;path:string}) {
    const root=this.fieldRoot(id,inner.field), tree=this.fieldTree(id,inner.field);
    return root && tree ? previewElement(tree,root,inner.path) : null;
  }
  private innerAt(id:string,x:number,y:number) {
    const r=this.els.frame.getBoundingClientRect(), s=this.scale;
    const el=this.doc?.elementFromPoint((x-r.left)/s,(y-r.top)/s);
    if(!el)return null;
    for(const f of htmlFields(this.store.layout,id)) {
      const root=this.fieldRoot(id,f.key), tree=this.fieldTree(id,f.key);
      if(root && tree && root!==el && root.contains(el)) { const path=previewNodePath(tree,root,el); if(path!==null)return {field:f.key,path}; }
    }
    return null;
  }

  private boxAt(clientX: number, clientY: number): string | null {
    // Pointer events give page coordinates; elementFromPoint inside the frame needs frame ones.
    const r = this.els.frame.getBoundingClientRect();
    const s = this.scale;
    const el = this.doc?.elementFromPoint((clientX - r.left) / s, (clientY - r.top) / s)?.closest("section.sc-box");
    return el ? el.id.replace(/^u-/, "") : null;
  }

  // ---------------------------------------------------------------------------------------
  // Pointer gestures

  private onDown(e: PointerEvent) {
    if (!this.active || e.button !== 0) return;
    if ((e.target as HTMLElement).dataset?.handle === "split" && this.designMode && this.classic && !this.stacked) {
      // The line between the columns: drag it to change how wide each one is.
      const p = { x: 0, y: 0, w: 0, h: 0 };
      this.drag = { id: "", handle: "move", startX: e.clientX, startY: e.clientY, start: p, now: p, moved: false, arrange: { split: this.store.layout.canvas?.split ?? SPLIT_DEFAULT } };
      this.els.overlay.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }
    const raw = (e.target as HTMLElement).dataset?.handle;
    const span = raw === "span-e" || raw === "span-w" ? (raw.slice(5) as "e" | "w") : null;
    const handle = (span ? undefined : raw) as Handle | undefined;
    const id = (handle || span) && this.selected ? this.selected : this.boxAt(e.clientX, e.clientY);
    const inner = id && !handle && !span && !e.altKey ? this.innerAt(id,e.clientX,e.clientY) : null;
    if (inner) {
      this.select(id,inner);
      // Design continues to select content without moving its box. Code mode also
      // allows a drag to become a box move, but a stationary click selects the HTML.
      if (this.designMode) return;
    } else if (id !== this.selected || this.selectedHtml || !this.designMode) this.select(id);
    if (this.designMode && id && handle === "rotate") {
      // Turning works in every layout mode, on any box, nested ones too.
      const el = this.doc?.getElementById(`u-${id}`);
      if (!el) return;
      const fr = this.els.frame.getBoundingClientRect(), r = el.getBoundingClientRect(), s = this.scale;
      const cx = fr.left + (r.left + r.width / 2) * s, cy = fr.top + (r.top + r.height / 2) * s;
      const rot = this.rotationOf(id);
      const p = this.placementOf(id);
      this.drag = { id, handle, startX: e.clientX, startY: e.clientY, start: p, now: { ...p }, moved: false, turn: { cx, cy, from: Math.atan2(e.clientY - cy, e.clientX - cx), rot, now: rot } };
      this.els.overlay.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }
    if (!id || this.stacked) return;
    const top = this.isTopLevel(id);
    const shape = this.designMode && top;
    let arrange: Arrange | null = null;
    if (shape && span && this.classic) arrange = { span: { side: span, to: null } };
    else if (shape && handle && handle !== "move" && this.grid) {
      const cell = this.gridCellOf(id);
      if (cell) arrange = { resize: { handle, start: cell, now: cell } };
    }
    // Classic and grid layouts, and boxes inside groups: drag a box to another column, spot,
    // grid cell or group.
    else if (!this.free || !top) arrange = {};
    if (arrange) {
      const p = { x: 0, y: 0, w: 0, h: 0 };
      this.drag = { id, handle: "move", startX: e.clientX, startY: e.clientY, start: p, now: p, moved: false, arrange };
      this.els.overlay.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }
    const p = this.placementOf(id);
    this.drag = { id, handle: this.designMode ? handle ?? "move" : "move", startX: e.clientX, startY: e.clientY, start: p, now: { ...p }, moved: false };
    this.els.overlay.setPointerCapture(e.pointerId);
    e.preventDefault();
  }

  private onMove(e: PointerEvent) {
    const d = this.drag;
    if (!d) {
      const over = this.active ? this.boxAt(e.clientX, e.clientY) : null;
      this.els.overlay.style.cursor = over ? (!this.stacked ? "move" : "pointer") : "default";
      return;
    }
    const sc = this.scale;
    if (!d.moved && Math.abs(e.clientX - d.startX) + Math.abs(e.clientY - d.startY) < 3) return;
    const dx = (e.clientX - d.startX) / sc, dy = (e.clientY - d.startY) / sc;
    if (!d.moved && !this.designMode && this.selectedHtml) this.select(d.id);
    d.moved = true;
    if (d.arrange) return this.arrangeMove(d.id, d.arrange, e.clientX, e.clientY, dx, dy);
    if (d.turn) {
      const t = d.turn;
      const a = Math.atan2(e.clientY - t.cy, e.clientX - t.cx);
      t.now = turnAngle(t.rot + ((a - t.from) * 180) / Math.PI, { steps: e.shiftKey, snap: this.snap && !e.altKey });
      const el = this.doc?.getElementById(`u-${d.id}`);
      if (el) el.style.rotate = `${t.now}deg`;
      this.refresh();
      const field = document.getElementById("rotate-field") as HTMLInputElement | null;
      if (field) field.value = String(t.now);
      return;
    }
    const s = d.start;
    let { x, y, w, h } = s;
    const hd = d.handle;
    const tilt = this.rotationOf(d.id);
    if (hd === "move") {
      x = s.x + dx;
      y = s.y + dy;
    } else if (tilt) {
      // A tilted box: resize along its own sides, keeping the opposite side where it is.
      ({ x, y, w, h } = resizeTilted(s, hd, dx, dy, tilt));
    } else {
      if (hd.includes("e")) w = s.w + dx;
      if (hd.includes("s")) h = s.h + dy;
      if (hd.includes("w")) (x = s.x + dx), (w = s.w - dx);
      if (hd.includes("n")) (y = s.y + dy), (h = s.h - dy);
    }
    const snapOn = this.snap && !e.altKey && (hd === "move" || !tilt);
    const gx: number[] = [], gy: number[] = [];
    if (snapOn) {
      const others = this.store.layout.containers.filter((c) => c.id !== d.id).map((c) => this.placementOf(c.id));
      const width = this.canvasWidth();
      const xTargets = [0, width / 2, width, ...others.flatMap((o) => [o.x, o.x + o.w, o.x + o.w / 2])];
      const yTargets = [0, ...others.flatMap((o) => [o.y, o.y + o.h, o.y + o.h / 2])];
      const snapAxis = (pos: number, size: number, edges: "both" | "start" | "end", targets: number[], out: number[]) => {
        const cands = edges === "both" ? [0, size / 2, size] : edges === "start" ? [0] : [size];
        let best: { delta: number; at: number } | null = null;
        for (const c of cands)
          for (const t of targets) {
            const delta = t - (pos + c);
            if (Math.abs(delta) <= EDGE_SNAP && (!best || Math.abs(delta) < Math.abs(best.delta))) best = { delta, at: t };
          }
        if (best) out.push(best.at);
        return best ? best.delta : null;
      };
      if (hd === "move") {
        const sx = snapAxis(x, w, "both", xTargets, gx);
        x = sx !== null ? x + sx : Math.round(x / GRID) * GRID;
        const sy = snapAxis(y, h, "both", yTargets, gy);
        y = sy !== null ? y + sy : Math.round(y / GRID) * GRID;
      } else {
        if (hd.includes("e")) { const sx = snapAxis(x, w, "end", xTargets, gx); w = sx !== null ? w + sx : Math.round((x + w) / GRID) * GRID - x; }
        if (hd.includes("w")) { const sx = snapAxis(x, w, "start", xTargets, gx); const nx = sx !== null ? x + sx : Math.round(x / GRID) * GRID; w += x - nx; x = nx; }
        if (hd.includes("s")) { const sy = snapAxis(y, h, "end", yTargets, gy); h = sy !== null ? h + sy : Math.round((y + h) / GRID) * GRID - y; }
        if (hd.includes("n")) { const sy = snapAxis(y, h, "start", yTargets, gy); const ny = sy !== null ? y + sy : Math.round(y / GRID) * GRID; h += y - ny; y = ny; }
      }
    }
    w = Math.max(24, Math.round(w));
    h = Math.max(24, Math.round(h));
    x = Math.round(Math.min(Math.max(0, x), this.canvasWidth() - w));
    y = Math.round(Math.max(0, y));
    d.now = { x, y, w, h };
    // Live preview: move the drawn box directly; the real edit is committed on release.
    const el = this.doc?.getElementById(`u-${d.id}`);
    if (el) Object.assign(el.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
    this.refresh();
    this.guides(gx, gy);
    this.showPlacement(d.now);
    if (hd === "move") {
      // Over a group, the box goes inside it on release.
      const fr = this.els.frame.getBoundingClientRect();
      d.into = this.groupDrop(d.id, (e.clientX - fr.left) / sc, (e.clientY - fr.top) / sc);
    }
  }

  private onUp(e: PointerEvent) {
    const d = this.drag;
    this.drag = null;
    if (this.els.overlay.hasPointerCapture(e.pointerId)) this.els.overlay.releasePointerCapture(e.pointerId);
    if (d?.arrange) {
      const a = d.arrange, id = d.id;
      // Put the drawn page back; the layout edit re-renders it in its new shape.
      const el = id ? this.doc?.getElementById(`u-${id}`) : null;
      if (el) Object.assign(el.style, { translate: "", opacity: "", zIndex: "", position: "" });
      const main = this.doc?.querySelector<HTMLElement>(".sc-classic");
      if (a.split !== undefined && main) (main.style.removeProperty("--sc-left"), main.style.removeProperty("--sc-right"));
      if (!d.moved) return this.refresh();
      if (a.split !== undefined) return this.store.update((l) => setSplit(l, a.split!), "design");
      if (a.span) {
        const to = a.span.to;
        if (!to) return this.refresh();
        if (to !== "full") return this.store.update((l) => setClassicColumn(l, id, to), "design");
        // Full width from where the box starts: boxes that start above it stay above it.
        const r = el?.getBoundingClientRect();
        const slot = r && classicSlot(this.classicItems(id), id, "full", r.top);
        return slot ? this.store.update((l) => applyClassicOrder(l, id, "full", slot.order), "design") : this.refresh();
      }
      if (a.resize) return this.setGridCell(id, a.resize.now);
      const nested = !this.isTopLevel(id);
      if (a.into) return this.store.update((l) => void moveIntoGroup(l, id, a.into!.id, a.into!.before), "design");
      if (a.classic) {
        const c = a.classic;
        return this.store.update((l) => {
          if (nested) moveToPage(l, id, { column: c.column });
          applyClassicOrder(l, id, c.column, c.order);
        }, "design");
      }
      if (a.grid) return nested ? this.store.update((l) => void moveToPage(l, id, { ...a.grid! }), "design") : this.setGridCell(id, a.grid);
      if (a.page) return this.store.update((l) => void moveToPage(l, id, { ...a.page!, z: this.topZ() + 1 }), "design");
      return this.refresh();
    }
    if (!d || !d.moved) return;
    if (d.turn) return this.setRotation(d.id, d.turn.now);
    if (d.into) {
      const into = d.into;
      return this.store.update((l) => void moveIntoGroup(l, d.id, into.id, into.before), "design");
    }
    this.setPlacement(d.id, d.now);
  }

  private onKey(e: KeyboardEvent) {
    const t = e.target as HTMLElement;
    const typing = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !typing && e.key.toLowerCase() === "z") {
      e.preventDefault();
      e.shiftKey ? this.store.redo() : this.store.undo();
      return;
    }
    if (mod && !typing && e.key.toLowerCase() === "y") {
      e.preventDefault();
      this.store.redo();
      return;
    }
    if (!this.active || typing || !this.selected) return;
    if (e.key === "Escape") return this.select(null);
    if (!this.designMode || this.selectedHtml) return;
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      return this.remove(this.selected);
    }
    if (mod && e.key.toLowerCase() === "d") {
      e.preventDefault();
      return this.duplicate(this.selected);
    }
    if (e.key === "[" || e.key === "]") {
      // Turn the selected box a degree at a time (15° with Shift).
      e.preventDefault();
      const step = (e.shiftKey ? 15 : 1) * (e.key === "[" ? -1 : 1);
      return this.setRotation(this.selected, wrapAngle(this.rotationOf(this.selected) + step), "turn-key");
    }
    const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (arrows[e.key] && this.free && this.isTopLevel(this.selected)) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      const p = this.placementOf(this.selected);
      this.setPlacement(this.selected, { ...p, x: Math.max(0, p.x + arrows[e.key][0] * step), y: Math.max(0, p.y + arrows[e.key][1] * step) }, "nudge");
    }
  }

  // ---------------------------------------------------------------------------------------
  // Layout edits

  private canvasWidth() {
    return this.store.layout.canvas?.width ?? 960;
  }

  placementOf(id: string): Required<Pick<FreePlacement, "x" | "y" | "w" | "h">> & FreePlacement {
    const hit = findBox(this.store.layout.containers, id);
    const p = hit?.box.placement as FreePlacement | undefined;
    if (p && "x" in p) return { ...p, x: p.x, y: p.y, w: p.w, h: p.h };
    // No stored placement yet: use where it is drawn now.
    const el = this.doc?.getElementById(`u-${id}`);
    const canvas = this.doc?.querySelector(".sc-layout");
    if (el && canvas) {
      const r = el.getBoundingClientRect(), c = canvas.getBoundingClientRect();
      return { x: Math.round(r.left - c.left), y: Math.round(r.top - c.top), w: Math.round(r.width), h: Math.round(r.height) };
    }
    return { x: 0, y: 0, w: 300, h: 200 };
  }

  // ---------------------------------------------------------------------------------------
  // Rearranging in classic and grid layouts

  private mark(left: number, top: number, width: number, height: number, cls: string) {
    const m = document.createElement("div");
    m.className = cls;
    Object.assign(m.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
    this.els.overlay.append(m);
  }

  private arrangeMove(id: string, a: Arrange, clientX: number, clientY: number, dx: number, dy: number) {
    const doc = this.doc;
    if (!doc) return;
    const fr = this.els.frame.getBoundingClientRect(), s = this.scale;
    const px = (clientX - fr.left) / s, py = (clientY - fr.top) / s;
    const layout = this.store.layout;

    if (a.split !== undefined) {
      // Live preview: the page's own column widths follow the pointer.
      const main = doc.querySelector<HTMLElement>(".sc-classic");
      if (!main) return;
      const r = main.getBoundingClientRect(), gap = this.classicGap(main);
      const p = Math.round(Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, ((px - r.left - gap / 2) / Math.max(1, r.width - gap)) * 100)));
      a.split = p;
      main.style.setProperty("--sc-left", `${p}fr`);
      main.style.setProperty("--sc-right", `${100 - p}fr`);
      this.refresh();
      const tag = document.createElement("div");
      tag.className = "ov-split-tag";
      tag.textContent = `${p} : ${100 - p}`;
      Object.assign(tag.style, { left: `${px}px`, top: `${py}px` });
      this.els.overlay.append(tag);
      return;
    }

    const el = doc.getElementById(`u-${id}`);
    if (!el) return;

    if (a.span) {
      const g = this.classicGeometry();
      if (!g) return;
      const cur = this.columnOfBox(id), side = a.span.side;
      a.span.to = cur === "left" && side === "e" && px > g.mid ? "full"
        : cur === "right" && side === "w" && px < g.mid ? "full"
        : cur === "full" && side === "e" && px < g.mid ? "left"
        : cur === "full" && side === "w" && px > g.mid ? "right"
        : null;
      this.refresh();
      const r = el.getBoundingClientRect();
      const to = a.span.to ?? cur;
      const [l, rr] = to === "full" ? [g.left, g.right] : to === "left" ? [g.left, g.leftEnd] : [g.rightStart, g.right];
      this.mark(l, r.top, rr - l, r.height, "ov-drop");
      return;
    }

    if (a.resize) {
      const grid = doc.querySelector<HTMLElement>(".sc-grid");
      if (!grid) return;
      const m = gridMetrics(grid, layout.canvas?.columns ?? 12, layout.canvas?.rowHeight ?? 40);
      const s0 = a.resize.start, h = a.resize.handle;
      const endCol0 = s0.col + s0.colSpan, endRow0 = s0.row + s0.rowSpan;
      let col = s0.col, endCol = endCol0, row = s0.row, endRow = endRow0;
      if (h.includes("w")) col = Math.min(endCol0 - 1, Math.max(1, m.nearestCol(m.colStart(s0.col) + dx)));
      if (h.includes("e")) endCol = Math.min(m.columns + 1, Math.max(col + 1, m.nearestCol(m.colStart(endCol0) + dx)));
      if (h.includes("n")) row = Math.min(endRow0 - 1, Math.max(1, m.nearestRow(m.rowStart(s0.row) + dy)));
      if (h.includes("s")) endRow = Math.max(row + 1, m.nearestRow(m.rowStart(endRow0) + dy));
      a.resize.now = { ...s0, col, row, colSpan: endCol - col, rowSpan: endRow - row };
      this.refresh();
      const left = m.colStart(col), top = m.rowStart(row);
      this.mark(left, top, m.colStart(endCol) - m.gap - left, m.rowStart(endRow) - m.gap - top, "ov-drop");
      return;
    }

    // Moving: the box follows the pointer, a little see-through, while the overlay shows where it lands.
    Object.assign(el.style, { translate: `${dx}px ${dy}px`, opacity: "0.7", zIndex: "60", position: "relative" });
    this.refresh();
    a.into = a.classic = a.grid = a.page = undefined;
    const nested = !this.isTopLevel(id);
    const into = this.groupDrop(id, px, py);
    if (into) {
      a.into = into;
      return;
    }
    const mode = layout.canvas?.mode;
    if (mode === "grid") {
      const grid = doc.querySelector<HTMLElement>(".sc-grid");
      if (!grid) return;
      const m = gridMetrics(grid, layout.canvas?.columns ?? 12, layout.canvas?.rowHeight ?? 40);
      let cell: GridCell | null;
      if (nested) {
        // Out of a group: the cells under the box as it is drawn now.
        const r = el.getBoundingClientRect();
        const col = Math.min(m.columns, m.nearestCol(r.left));
        cell = { col, row: m.nearestRow(r.top), colSpan: Math.max(1, Math.min(m.columns - col + 1, m.nearestCol(r.right + m.gap) - col)), rowSpan: Math.max(1, m.nearestRow(r.bottom + m.gap) - m.nearestRow(r.top)) };
      } else {
        const c0 = this.gridCellOf(id);
        if (!c0) return;
        // Where the box's top-left corner is now, snapped to the nearest cell.
        cell = { ...c0, col: Math.min(Math.max(1, m.nearestCol(m.colStart(c0.col) + dx)), m.columns - c0.colSpan + 1), row: Math.max(1, m.nearestRow(m.rowStart(c0.row) + dy)) };
      }
      a.grid = cell;
      const left = m.colStart(cell.col), top = m.rowStart(cell.row);
      this.mark(left, top, m.colStart(cell.col + cell.colSpan) - m.gap - left, m.rowStart(cell.row + cell.rowSpan) - m.gap - top, "ov-drop");
      return;
    }
    if (mode === "free") {
      // Only boxes coming out of a group get here: they land where they are drawn.
      const canvas = doc.querySelector(".sc-free")?.getBoundingClientRect();
      if (!canvas) return;
      const r = el.getBoundingClientRect();
      const w = Math.max(24, Math.round(r.width)), h = Math.max(24, Math.round(r.height));
      a.page = { x: Math.max(0, Math.round(r.left - canvas.left)), y: Math.max(0, Math.round(r.top - canvas.top)), w, h };
      this.mark(canvas.left + a.page.x, canvas.top + a.page.y, w, h, "ov-drop");
      return;
    }
    // Classic: a column box goes to the column under the pointer; a full-width box stays wide.
    const g = this.classicGeometry();
    if (!g) return;
    const column: ClassicColumn = !nested && this.columnOfBox(id) === "full" ? "full" : px < g.mid ? "left" : "right";
    const slot = classicSlot(this.classicItems(id), id, column, py);
    if (!slot) return;
    a.classic = { column, order: slot.order };
    const [l, r] = column === "full" ? [g.left, g.right] : column === "left" ? [g.left, g.leftEnd] : [g.rightStart, g.right];
    const y = slot.y + (slot.after ? g.gap / 2 : -g.gap / 2);
    this.mark(l, y - 2, r - l, 4, "ov-drop line");
  }

  private classicGap(main: Element): number {
    const cs = getComputedStyle(main);
    return parseFloat(cs.columnGap) || parseFloat(cs.rowGap) || 12;
  }

  /** A classic page's columns as drawn: its edges, each column's span and the middle line. */
  private classicGeometry() {
    const doc = this.doc;
    const main = doc?.querySelector<HTMLElement>(".sc-classic");
    if (!main) return null;
    const r = main.getBoundingClientRect(), gap = this.classicGap(main);
    const left = doc!.querySelector(".column.left")?.getBoundingClientRect();
    const right = doc!.querySelector(".column.right")?.getBoundingClientRect();
    // Measure the real columns when there are some (Your CSS may move them), else work them out.
    const split = this.store.layout.canvas?.split ?? SPLIT_DEFAULT;
    const leftEnd = left && right && left.width && right.width ? left.right : r.left + ((r.width - gap) * split) / 100;
    const rightStart = left && right && left.width && right.width ? right.left : leftEnd + gap;
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, leftEnd, rightStart, mid: (leftEnd + rightStart) / 2, gap };
  }

  /** The other top-level boxes in page order, where they are drawn now. */
  private classicItems(id: string): ArrangeItem[] {
    const doc = this.doc;
    const l = structuredClone(this.store.layout);
    toSections(l);
    const out: ArrangeItem[] = [];
    for (const b of l.containers) {
      const r = b.id !== id ? doc?.getElementById(`u-${b.id}`)?.getBoundingClientRect() : null;
      if (r) out.push({ id: b.id, column: columnOf(b), top: r.top, bottom: r.bottom });
    }
    return out;
  }

  /** The lines between the columns, one for each section, to drag. */
  private splitBars() {
    const doc = this.doc, g = this.classicGeometry();
    if (!doc || !g) return;
    const spans: { top: number; height: number }[] = [];
    const sections = Array.from(doc.querySelectorAll<HTMLElement>(".sc-cols"));
    if (sections.length) for (const sec of sections) {
      const r = sec.getBoundingClientRect();
      spans.push({ top: r.top, height: r.height });
    }
    else {
      const cols = Array.from(doc.querySelectorAll<HTMLElement>(".column")).map((c) => c.getBoundingClientRect());
      if (cols.length) {
        const top = Math.min(...cols.map((c) => c.top)), bottom = Math.max(...cols.map((c) => c.bottom));
        spans.push({ top, height: bottom - top });
      }
    }
    for (const sp of spans) {
      if (sp.height < 8) continue;
      const bar = document.createElement("div");
      bar.className = "ov-split" + (this.drag?.arrange?.split !== undefined ? " on" : "");
      bar.dataset.handle = "split";
      bar.title = "Drag to change how wide the columns are";
      Object.assign(bar.style, { left: `${g.mid}px`, top: `${sp.top}px`, height: `${sp.height}px` });
      this.els.overlay.append(bar);
    }
  }

  /**
   * The group under the pointer that a dragged box would go into, and the box it would go before.
   * Near a group's edges the pointer still means "next to the group", so the middle counts only.
   */
  private groupDrop(id: string, px: number, py: number): GroupDrop | null {
    const doc = this.doc;
    const dragged = doc?.getElementById(`u-${id}`);
    if (!doc || !dragged) return null;
    for (const node of doc.elementsFromPoint(px, py)) {
      if (!(node instanceof doc.defaultView!.HTMLElement) || !node.matches('section.sc-box[data-type="group"]')) continue;
      if (dragged.contains(node)) continue;
      const gid = node.id.replace(/^u-/, "");
      if (!canNest(this.store.layout, id, gid)) continue;
      const inner = node.querySelector<HTMLElement>(":scope > .content > .group-inner") ?? node;
      const ir = inner.getBoundingClientRect(), nr = node.getBoundingClientRect();
      const edge = Math.min(10, nr.width / 4, nr.height / 4);
      if (px < nr.left + edge || px > nr.right - edge || py < nr.top + edge || py > nr.bottom - edge) continue;
      const group = findBox(this.store.layout.containers, gid)?.box;
      const row = group?.props?.direction === "row";
      const kids = Array.from(inner.children).filter((c): c is HTMLElement => c instanceof doc.defaultView!.HTMLElement && c.matches("section.sc-box") && c !== dragged);
      const before = kids.find((c) => {
        const r = c.getBoundingClientRect();
        return row ? px < r.left + r.width / 2 : py < r.top + r.height / 2;
      });
      this.mark(nr.left, nr.top, nr.width, nr.height, "ov-drop");
      const last = kids[kids.length - 1]?.getBoundingClientRect();
      if (row) {
        const x = before ? before.getBoundingClientRect().left - 4 : last ? last.right + 4 : ir.left + 2;
        this.mark(x - 2, ir.top, 4, Math.max(16, ir.height), "ov-drop line");
      } else {
        const y = before ? before.getBoundingClientRect().top - 4 : last ? last.bottom + 4 : ir.top + 2;
        this.mark(ir.left, y - 2, ir.width, 4, "ov-drop line");
      }
      return { id: gid, before: before ? before.id.replace(/^u-/, "") : null };
    }
    return null;
  }

  /** A grid box's cells: its stored ones, or where the grid put it. */
  private gridCellOf(id: string): GridCell | null {
    const box = findBox(this.store.layout.containers, id)?.box;
    const p = box?.placement as Partial<GridCell> | undefined;
    if (p && typeof p.col === "number" && typeof p.row === "number") return { col: p.col, row: p.row, colSpan: p.colSpan ?? 1, rowSpan: p.rowSpan ?? 1, ...(p.layer ? { layer: p.layer } : {}) };
    const doc = this.doc, el = doc?.getElementById(`u-${id}`), grid = doc?.querySelector<HTMLElement>(".sc-grid");
    if (!el || !grid) return null;
    const layout = this.store.layout;
    const m = gridMetrics(grid, layout.canvas?.columns ?? 12, layout.canvas?.rowHeight ?? 40);
    const r = el.getBoundingClientRect();
    const col = m.nearestCol(r.left), row = m.nearestRow(r.top);
    const colSpan = Math.max(1, Math.min(m.columns - col + 1, m.nearestCol(r.right + m.gap) - col));
    return { col, row, colSpan, rowSpan: Math.max(1, m.nearestRow(r.bottom + m.gap) - row) };
  }

  private setGridCell(id: string, cell: GridCell) {
    this.store.update((l) => {
      const hit = findBox(l.containers, id);
      if (hit) hit.box.placement = { ...cell };
    }, "design");
  }

  /** A box's tilt in degrees (its own `rotate`, or the old free-placement one). */
  rotationOf(id: string): number {
    const b = findBox(this.store.layout.containers, id)?.box;
    const v = b?.rotate ?? (this.free ? (b?.placement as FreePlacement | undefined)?.rotate : 0) ?? 0;
    return typeof v === "number" && Number.isFinite(v) ? Math.round(v) : 0;
  }

  setRotation(id: string, deg: number, key?: string) {
    const v = Math.max(-180, Math.min(180, Math.round(deg)));
    this.store.update((l) => {
      const hit = findBox(l.containers, id);
      if (!hit) return;
      if (v) hit.box.rotate = v;
      else delete hit.box.rotate;
      // The tilt lives on the box now, so it stays when the layout mode changes.
      if (hit.box.placement && "rotate" in hit.box.placement) delete (hit.box.placement as FreePlacement).rotate;
    }, "design", key ? `${key}:${id}` : undefined);
  }

  setPlacement(id: string, p: FreePlacement, key?: string) {
    this.store.update((l) => {
      const hit = findBox(l.containers, id);
      if (!hit) return;
      const old = (hit.box.placement ?? {}) as FreePlacement;
      hit.box.placement = { x: p.x, y: p.y, w: p.w, h: p.h, ...(old.z || p.z ? { z: p.z ?? old.z } : {}), ...(old.rotate || p.rotate ? { rotate: p.rotate ?? old.rotate } : {}) };
    }, "design", key ? `${key}:${id}` : undefined);
  }

  /** Puts a box from a group back on the page, just after the top-level box that held it. */
  moveOutOfGroup(id: string) {
    const top = this.store.layout.containers.find((b) => b.id !== id && !!findBox(b.children ?? [], id));
    if (!top) return;
    const el = this.doc?.getElementById(`u-${id}`), canvas = this.doc?.querySelector(".sc-free");
    let placement: Placement | undefined;
    if (this.free && el && canvas) {
      const r = el.getBoundingClientRect(), c = canvas.getBoundingClientRect();
      placement = { x: Math.max(0, Math.round(r.left - c.left)), y: Math.max(0, Math.round(r.top - c.top)), w: Math.max(24, Math.round(r.width)), h: Math.max(24, Math.round(r.height)), z: this.topZ() + 1 };
    } else if (this.classic) placement = { column: this.columnOfBox(top.id) === "full" ? "left" : this.columnOfBox(top.id) };
    this.store.update((l) => {
      const at = l.containers.findIndex((b) => b.id === top.id);
      moveToPage(l, id, placement, at + 1);
    }, "design");
    this.select(id);
  }

  /** Measure where every top-level box is drawn now and switch the layout to free placement. */
  convertToFree() {
    const doc = this.doc;
    const canvas = doc?.querySelector(".sc-layout");
    if (!doc || !canvas) return;
    const c = canvas.getBoundingClientRect();
    const measured = new Map<string, FreePlacement>();
    for (const box of this.store.layout.containers) {
      const el = doc.getElementById(`u-${box.id}`);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      measured.set(box.id, { x: Math.round(r.left - c.left), y: Math.round(r.top - c.top), w: Math.round(r.width), h: Math.round(r.height) });
    }
    this.store.update((l) => {
      l.canvas = { mode: "free", width: Math.round(c.width) };
      for (const box of l.containers) {
        const m = measured.get(box.id);
        if (m) box.placement = m;
      }
    }, "design");
  }

  add(type: string, drop?: { x: number; y: number }) {
    if (!Object.hasOwn(CONTAINER_TYPES, type)) return;
    const start = STARTERS[type] ?? { w: 300, h: 160 };
    const id = uniqueId(type === "music-player" ? "music" : type, allIds(this.store.layout.containers));
    const box: ContainerInstance = { id, type, ...(start.title ? { title: start.title } : {}), ...(start.props ? { props: structuredClone(start.props) } : {}) };
    if (this.free) {
      // Drop the new box near the top of what's visible on screen.
      const frameTop = this.els.frame.getBoundingClientRect().top;
      const visibleTop = Math.max(0, -frameTop) / this.scale;
      const canvas = this.doc?.querySelector(".sc-free")?.getBoundingClientRect();
      const top = Math.max(0, Math.round(visibleTop + 40 - (canvas ? canvas.top : 0)));
      const w = Math.min(start.w, this.canvasWidth());
      const snap = (n: number) => this.snap ? Math.round(n / GRID) * GRID : Math.round(n);
      box.placement = { x: drop ? Math.max(0, Math.min(this.canvasWidth() - w, snap(drop.x))) : Math.min(24, this.canvasWidth() - w), y: Math.max(0, snap(drop?.y ?? top)), w, h: start.h, z: this.topZ() + 1 };
    }
    this.store.update((l) => l.containers.push(box), "design");
    this.select(id);
  }

  private topZ() {
    return Math.max(0, ...this.store.layout.containers.map((c) => ((c.placement as FreePlacement)?.z ?? 0)));
  }

  remove(id: string) {
    this.store.update((l) => {
      const hit = findBox(l.containers, id);
      if (hit) hit.list.splice(hit.list.indexOf(hit.box), 1);
    }, "design");
    this.select(null);
  }

  /** Adds a ready-made box (from My boxes) near the top of what's on screen, with fresh names. */
  insert(box: ContainerInstance) {
    const copy = structuredClone(box);
    renameCopy(copy, allIds(this.store.layout.containers));
    const size = copy.placement as FreePlacement | undefined;
    delete copy.placement;
    if (this.free) {
      const frameTop = this.els.frame.getBoundingClientRect().top;
      const visibleTop = Math.max(0, -frameTop) / this.scale;
      const canvas = this.doc?.querySelector(".sc-free")?.getBoundingClientRect();
      const top = Math.max(0, Math.round(visibleTop + 40 - (canvas ? canvas.top : 0)));
      const w = size && "w" in size ? size.w : 300;
      const h = size && "h" in size ? size.h : 160;
      copy.placement = { x: 24, y: Math.round(top / GRID) * GRID, w: Math.min(w, this.canvasWidth()), h, z: this.topZ() + 1 };
    }
    this.store.update((l) => l.containers.push(copy), "design");
    this.select(copy.id);
  }

  duplicate(id: string) {
    const hit = findBox(this.store.layout.containers, id);
    if (!hit) return;
    const copy = structuredClone(hit.box);
    const renames = renameCopy(copy, allIds(this.store.layout.containers));
    const css = duplicateDirectCss(this.store.layout.css ?? "", renames);
    if (css === null) { alert("Finish or shorten Your CSS before duplicating this box, so its styles can be preserved."); return; }
    const p = copy.placement as FreePlacement | undefined;
    if (p && "x" in p) copy.placement = { ...p, x: p.x + 24, y: p.y + 24, z: this.topZ() + 1 };
    this.store.update((l) => {
      const h = findBox(l.containers, id)!;
      h.list.splice(h.list.indexOf(h.box) + 1, 0, copy);
      l.css = css;
    }, "design");
    this.select(copy.id);
  }

  layer(id: string, dir: 1 | -1) {
    const p = this.placementOf(id);
    this.setPlacement(id, { ...p, z: Math.max(0, Math.min(100, (p.z ?? 0) + dir)) });
  }

  // ---------------------------------------------------------------------------------------
  // Side panel: page settings, add-a-box palette, and the selected box's inspector

  renderPanel() {
    if (!this.designMode) return;
    const panel = this.els.panel;
    const layout = this.store.layout;
    const parts: HTMLElement[] = [];

    parts.push(this.boxOutline(layout));

    const toolbox = document.createElement("details");
    toolbox.className = "design-toolbox";
    toolbox.open = this.toolboxOpen;
    const heading = document.createElement("summary");
    heading.textContent = "Add a box • Toolbox";
    const grid = document.createElement("div");
    grid.className = "palette";
    for (const t of Object.values(CONTAINER_TYPES)) {
      const b = button(t.label, () => this.add(t.name));
      b.title = t.description;
      // Only desktop free placement supports dropping at precise coordinates.
      b.draggable = this.free && !this.stacked;
      b.addEventListener("dragstart", (e) => {
        if (!this.active || !this.designMode || !this.free || this.stacked || !e.dataTransfer) { e.preventDefault(); return; }
        this.paletteDrag = t.name;
        e.dataTransfer.effectAllowed = "copy";
        e.dataTransfer.setData("application/x-ourspace-box", t.name);
      });
      b.addEventListener("dragend", () => {
        this.paletteDrag = null;
        this.els.overlay.classList.remove("palette-drop");
      });
      grid.append(b);
    }
    toolbox.append(heading, note(this.free && !this.stacked
      ? "Click to add, or drag a box onto the preview."
      : "Click to add. Rearrange by dragging boxes in the preview, or with Move up and Move down in a box's settings."), grid);
    for (const extra of this.paletteExtras) {
      const el = extra();
      if (el) toolbox.append(el);
    }
    toolbox.addEventListener("toggle", () => { if (toolbox.isConnected) this.toolboxOpen = toolbox.open; });
    parts.push(toolbox);

    const modifiers = document.createElement("details");
    modifiers.className = "design-toolbox";
    modifiers.open = this.modifiersOpen;
    modifiers.addEventListener("toggle", () => { if (modifiers.isConnected) this.modifiersOpen = modifiers.open; });
    const modifierTitle = document.createElement("summary");
    modifierTitle.textContent = "Style modifiers";
    const modifierGrid = document.createElement("div");
    modifierGrid.className = "palette";
    STYLE_MODIFIERS.forEach((modifier, index) => {
      const b = button(modifier.label, () => { if (this.selected) this.applyModifier(this.selected, index); });
      b.draggable = true;
      b.title = this.selected ? "Apply to selected box, or drag onto another box" : "Drag onto a box, or select a box first";
      b.setAttribute("aria-label", modifier.label + " modifier");
      b.addEventListener("dragstart", e => {
        if (!this.active || !this.designMode || !e.dataTransfer) { e.preventDefault(); return; }
        this.modifierDrag = index;
        e.dataTransfer.effectAllowed = "copy";
        e.dataTransfer.setData("application/x-ourspace-modifier", String(index));
      });
      b.addEventListener("dragend", () => {
        this.modifierDrag = null;
        this.els.overlay.classList.remove("palette-drop");
      });
      modifierGrid.append(b);
    });
    modifiers.append(modifierTitle, note("Drag onto a box, or select a box and click a modifier. Changes appear in CSS."), modifierGrid);
    parts.push(modifiers);

    const hit = this.selected ? findBox(layout.containers, this.selected) : null;
    if (hit) {
      const content=this.contentInspector?.(hit.box);
      if(content) {
        const nav=document.createElement("div"); nav.className="inspector-nav"; nav.setAttribute("role","group"); nav.setAttribute("aria-label","Selected box editing tools");
        const a=button("Box & styles",()=>this.select(hit.box.id)), b=button("HTML content",()=>this.select(hit.box.id,null,true));
        a.setAttribute("aria-pressed",String(!this.contentMode)); b.setAttribute("aria-pressed",String(this.contentMode));
        nav.append(a,b); parts.push(nav);
        if(this.contentMode) parts.push(content); else parts.push(this.inspector(hit.box,hit.depth));
      } else parts.push(this.inspector(hit.box,hit.depth));
    }
    else {
      parts.push(note("Select a box above or click its outline in the preview to edit content and styles."));
      const theme = document.createElement("details");
      theme.className = "insp-section";
      theme.open = this.themeOpen;
      const title = document.createElement("summary");
      title.textContent = "Page theme & settings";
      theme.append(title, this.pageSettings(layout));
      theme.addEventListener("toggle", () => { if (theme.isConnected) this.themeOpen = theme.open; });
      parts.push(theme);
      if (!this.free) {
        const how = this.classic
          ? "Drag boxes to rearrange them, or onto a group to put them inside it. Drag a box's side handle across the middle line to make it full width, and drag the line between the columns to resize them."
          : "Drag boxes to other cells, or onto a group to put them inside it. Drag a selected box's corner and side handles to resize it.";
        parts.push(section("Placement", note(how), note("Free placement allows any position and size on desktop."),
          button("Switch to free placement", () => this.convertToFree(), "primary")));
      }
      if (this.free && this.stacked) parts.push(note("Phone-width previews stack boxes. Use a wider preview to position and resize them."));
    }
    panel.replaceChildren(...parts);
  }

  private pageSettings(layout: Layout): HTMLElement {
    const rows: HTMLElement[] = [];
    const target: VisualTarget = { page: true };
    const styles = readVisualCss(layout, target);
    for (const [token, label, dflt] of THEME_TOKENS) {
      const prop = `--${token}`;
      rows.push(
        cssValueField(label, prop, styles.values[prop], styles.direct.has(prop), styles.editable, v => this.editCss(target, prop, v), { color: dflt }),
      );
    }
    rows.unshift(note(styles.editable ? "Theme controls write CSS variables into Your CSS. Direct profile, body or html rules synchronize here; other selectors may override them." : "Finish or repair Your CSS before changing visual styles. Your source is preserved."));
    if (this.free) {
      rows.push(
        numberField("Canvas width (px)", layout.canvas?.width ?? 960, 320, 2400, (v) =>
          this.store.update((l) => (l.canvas = { ...(l.canvas ?? { mode: "free" }), width: v }), "inspector", "canvas-width"),
        ),
      );
      rows.push(checkField("Snap to grid and other boxes", this.snap, (v) => (this.snap = v)));
    }
    if (this.classic) {
      rows.push(
        numberField("Left column width (%)", layout.canvas?.split ?? SPLIT_DEFAULT, SPLIT_MIN, SPLIT_MAX, (v) =>
          this.store.update((l) => setSplit(l, v), "inspector", "canvas-split"),
        ),
        note("40% is the classic 2:3 split. You can also drag the line between the columns."),
      );
    }
    rows.push(...this.pageEffectRows(layout));
    return section("Page", ...rows);
  }

  /** No-code effects for one box: pick from lists, no script or CSS needed. */
  private effectsSection(box: ContainerInstance): HTMLElement {
    const id = box.id;
    const fx: BoxEffects = box.effects ?? {};
    const options = (table: Record<string, { label: string }>): [string, string][] => [["", "None"], ...Object.entries(table).map(([k, v]) => [k, v.label] as [string, string])];
    const set = (key: keyof BoxEffects, v: string) =>
      this.store.update((l) => {
        const h = findBox(l.containers, id);
        if (!h) return;
        const next: Record<string, string> = { ...(h.box.effects ?? {}) };
        if (v && !(key === "speed" && v === "normal")) next[key] = v;
        else delete next[key];
        if (Object.keys(next).some((k) => k !== "speed")) h.box.effects = next as BoxEffects;
        else delete h.box.effects;
      }, "inspector", `${id}:fx-${key}`);
    return section(
      "Effects",
      selectField("All the time", fx.idle ?? "", options(IDLE_EFFECTS), (v) => set("idle", v)),
      selectField("When the mouse is over it", fx.hover ?? "", options(HOVER_EFFECTS), (v) => set("hover", v)),
      selectField("When the profile opens", fx.enter ?? "", options(ENTER_EFFECTS), (v) => set("enter", v)),
      selectField("Speed", fx.speed ?? "normal", [["slow", "Slow"], ["normal", "Normal"], ["fast", "Fast"]], (v) => set("speed", v)),
      note("No code needed. Effects hold still while you edit; press Preview to watch them. Visitors who turned on reduced motion in their system settings see the box still."),
    );
  }

  /** Page-wide effects such as falling snow. */
  private pageEffectRows(layout: Layout): HTMLElement[] {
    const fx: PageEffects = layout.effects ?? {};
    const set = (patch: Partial<PageEffects>) =>
      this.store.update((l) => {
        const next: PageEffects = { ...(l.effects ?? {}), ...patch };
        if (!next.weather) delete l.effects;
        else {
          if (next.amount === "some") delete next.amount;
          if (!next.color) delete next.color;
          l.effects = next;
        }
      }, "inspector", "page-fx");
    // Picking or clearing an effect shows or hides its extra settings.
    const pick = (v: string) => {
      set({ weather: v || undefined });
      if (!!v !== !!fx.weather) this.renderPanel();
    };
    const rows: HTMLElement[] = [
      selectField("Page effect", fx.weather ?? "", [["", "None"], ...Object.entries(WEATHER).map(([k, v]) => [k, v.label] as [string, string])], pick),
    ];
    if (fx.weather) {
      rows.push(
        selectField("How many", fx.amount ?? "some", [["few", "A few"], ["some", "Some"], ["lots", "Lots"]], (v) => set({ amount: v as PageEffects["amount"] })),
        colorField("Effect colour", fx.color, WEATHER[fx.weather]?.color || null, (v) => set({ color: v ?? undefined })),
      );
    }
    rows.push(note("Drifts over your whole profile without getting in the way of clicks. Press Preview to watch it."));
    return rows;
  }

  private inspector(box: ContainerInstance, depth: number): HTMLElement {
    const type = containerType(box.type);
    const id = box.id;
    const edit = (fn: (b: ContainerInstance) => void, key: string) =>
      this.store.update((l) => {
        const h = findBox(l.containers, id);
        if (h) fn(h.box);
      }, "inspector", `${id}:${key}`);

    const head = document.createElement("div");
    head.className = "insp-head";
    const h = document.createElement("h3");
    h.textContent = type ? type.label : box.type;
    const idTag = document.createElement("code");
    idTag.textContent = `#${id}`;
    head.append(h, idTag);

    const actions = document.createElement("div");
    actions.className = "insp-actions";
    actions.append(button("Done", () => this.select(null)), button("Duplicate", () => this.duplicate(id)));
    if (this.free && depth === 0) actions.append(button("Bring forward", () => this.layer(id, 1)), button("Send back", () => this.layer(id, -1)));
    // Tap-friendly moving, for phones and anyone who'd rather not drag.
    if ((this.classic && depth === 0) || depth > 0) actions.append(button("Move up", () => this.moveStep(id, -1)), button("Move down", () => this.moveStep(id, 1)));
    actions.append(button("Delete", () => this.remove(id), "danger"));

    const out: HTMLElement[] = [head, actions];

    // Title
    const titleRows: HTMLElement[] = [];
    const defaultTitle = type?.defaultTitle ?? "";
    const titleField = textField("Title", box.title ?? defaultTitle, 120, (v) => edit((b) => (b.title = v), "title"), "Shown in the box's title bar. {name} is your name.");
    // The box's name is its id: scripts find it with box("name"), CSS with #name.
    const nameInput = document.createElement("input");
    nameInput.id = fieldId();
    nameInput.value = id;
    nameInput.maxLength = 32;
    nameInput.spellcheck = false;
    const nameRow = labelled("Name", nameInput, `Scripts find this box with box("${id}"), CSS with #${id}. Direct CSS rules follow a rename; complex selectors stay in source. Lowercase letters, numbers and dashes.`);
    nameInput.addEventListener("change", () => {
      const next = nameInput.value.trim().toLowerCase();
      if (next === id) return;
      const hint = nameRow.querySelector("small");
      if (!/^[a-z][a-z0-9-]{0,31}$/.test(next)) {
        if (hint) hint.textContent = "Start with a letter; use only lowercase letters, numbers and dashes.";
        nameInput.value = id;
        return;
      }
      if (allIds(this.store.layout.containers).has(next)) {
        if (hint) hint.textContent = `Another box is already called "${next}".`;
        nameInput.value = id;
        return;
      }
      const css = renameDirectCss(this.store.layout.css ?? "", id, next);
      if (css === null) { if (hint) hint.textContent = "Finish Your CSS before renaming so the box styles can follow it."; nameInput.value = id; return; }
      this.store.update((l) => {
        const found = findBox(l.containers, id);
        if (found) found.box.id = next;
        l.css = css;
        // Scripts that use the old name follow the box to its new name.
        const renames = new Map([[id, next]]);
        if (typeof l.script === "string") l.script = renameRefs(l.script, renames);
        eachBox(l.containers, (b) => {
          if (typeof b.script === "string") b.script = renameRefs(b.script, renames);
        });
      }, "inspector", `${id}:rename`);
      this.select(next);
    });
    titleRows.push(nameRow);
    const turn = numberField("Rotate (°)", this.rotationOf(id), -180, 180, (v) => this.setRotation(id, v, "rotate"));
    turn.querySelector("input")!.id = "rotate-field";
    const straight = button("Straighten", () => this.setRotation(id, 0));
    const turnRow = document.createElement("div");
    turnRow.className = "turn-row";
    turnRow.append(turn, straight);
    titleRows.push(turnRow, note("Or drag the round handle above the box. Shift turns in 15° steps; [ and ] turn it a degree at a time."));
    if (depth === 0 && !PERSONAL_BOX_TYPES.has(box.type) && isCustomBox(box, STOCK_HTML)) {
      // Visitors get a "Steal this!" button on the owner's own boxes (a script, or HTML that isn't
      // a template's) unless the owner keeps one to themselves. Stock boxes never get one.
      titleRows.push(
        checkField("Visitors can “Steal this!”", box.noSteal !== true, (v) => edit((b) => (v ? delete b.noSteal : (b.noSteal = true)), "noSteal")),
        note("A copy goes to their editor, without hidden boxes or your uploaded photos and songs. Settings can switch it off for your whole profile."),
      );
    }
    // What's in the box comes first, then how it looks, then effects; the rest waits below.
    const settingsRows = type && type.props.length
      ? type.props.filter(spec=>spec.kind!=="html" || !this.contentInspector).map((spec) => this.propField(spec, box, (v) => edit((b) => ((b.props ??= {})[spec.key] = v), `prop:${spec.key}`)))
      : [];
    out.push(section("Content", titleField, ...settingsRows));
    out.push(this.lookSection(box));
    out.push(this.effectsSection(box));

    // Shape and place in classic and grid layouts, and leaving a group.
    if (depth === 0 && this.classic) {
      out.push(section("Placement",
        selectField("Width", this.columnOfBox(id), [["left", "Left column"], ["right", "Right column"], ["full", "Both columns (full width)"]], (v) =>
          this.store.update((l) => setClassicColumn(l, id, v as ClassicColumn), "inspector", `${id}:column`)),
        note("Or drag the handle on the box's side across the middle line. Drag a box up or down to move it; full-width boxes can go anywhere on the page."),
      ));
    }
    if (depth === 0 && this.grid) {
      const cell = this.gridCellOf(id);
      if (cell) {
        const cols = this.store.layout.canvas?.columns ?? 12;
        const set = (k: keyof GridCell, v: number) => {
          const now = this.gridCellOf(id);
          if (!now) return;
          const next = { ...now, [k]: v };
          next.col = Math.min(next.col, cols);
          next.colSpan = Math.min(next.colSpan, cols - next.col + 1);
          this.setGridCell(id, next);
        };
        const pos = document.createElement("div");
        pos.className = "pos-grid";
        pos.append(
          numberField("Column", cell.col, 1, cols, (v) => set("col", v)),
          numberField("Row", cell.row, 1, 200, (v) => set("row", v)),
          numberField("Width (cells)", cell.colSpan, 1, cols, (v) => set("colSpan", v)),
          numberField("Height (cells)", cell.rowSpan, 1, 200, (v) => set("rowSpan", v)),
        );
        out.push(section("Placement", pos, note("Or drag the handles on the box's corners and sides.")));
      }
    }
    if (depth > 0) {
      out.push(section("Group", note("This box is inside a group. Drag it out onto the page, onto another group, or to another spot in this group."),
        button("Move out of the group", () => this.moveOutOfGroup(id))));
    }

    // Position
    if (this.free && depth === 0) {
      const p = this.placementOf(id);
      const pos = document.createElement("div");
      pos.className = "pos-grid";
      pos.id = "pos-fields";
      const set = (k: keyof FreePlacement, v: number) => this.setPlacement(id, { ...this.placementOf(id), [k]: v }, `pos-${k}`);
      pos.append(
        numberField("X", p.x, 0, 2400, (v) => set("x", v)),
        numberField("Y", p.y, 0, 20000, (v) => set("y", v)),
        numberField("Width", p.w, 24, 2400, (v) => set("w", v)),
        numberField("Height", p.h, 24, 4000, (v) => set("h", v)),
        numberField("Layer", p.z ?? 0, 0, 100, (v) => set("z", v)),
      );
      out.push(section("Position", pos));
    }

    out.push(foldout("More box options", "insp-more", titleRows));
    out.push(foldout("Advanced styles (CSS)", "insp-advanced", this.styleFields(box)));
    for (const extra of this.inspectorExtras) {
      const el = extra(box);
      if (el) out.push(el);
    }
    return wrap(out);
  }

  private propField(spec: PropSpec, box: ContainerInstance, set: (v: unknown) => void): HTMLElement {
    const v = box.props?.[spec.key];
    switch (spec.kind) {
      case "text":
        return textField(spec.label, typeof v === "string" ? v : spec.default ?? "", spec.maxLength, set);
      case "html":
        return areaField(spec.label, typeof v === "string" ? v : spec.default ?? "", set, "HTML works: <b>, <i>, <font>, <marquee>, <img>, links.");
      case "number":
        return numberField(spec.label, typeof v === "number" ? v : spec.default, spec.min, spec.max, set);
      case "boolean":
        return checkField(spec.label, typeof v === "boolean" ? v : spec.default, set);
      case "select": {
        let options = spec.options.map((o) => [o, o] as [string, string]);
        if (spec.key === "provider") options = Object.entries(EMBED_PROVIDERS).map(([k, p]) => [k, p.label]);
        if (spec.key === "kind" && box.type === "embed") {
          const prov = EMBED_PROVIDERS[(box.props?.provider as string) ?? "youtube"];
          if (prov) options = Object.keys(prov.kinds).map((k) => [k, k]);
        }
        return selectField(spec.label, typeof v === "string" ? v : spec.default, options, set);
      }
      case "media":
        return mediaField(spec.label, typeof v === "string" ? v : "", set, spec.assetKind === "audio");
      case "link":
        return textField(spec.label, typeof v === "string" ? v : "", 2000, (s) => set(s || undefined), "Must start with https://. Store and donation links are removed.");
      case "links":
        return linksField(spec.label, Array.isArray(v) ? (v as { label: string; url: string }[]) : [], spec.max, set);
    }
  }

  private applyModifier(id: string, index: number) {
    const modifier = STYLE_MODIFIERS[index];
    if (!modifier || !findBox(this.store.layout.containers, id)) return;
    if (!this.editCss({ box: id }, modifier.property, modifier.value)) {
      alert("Finish or repair your CSS before applying a visual modifier.");
      return;
    }
    this.select(id);
  }

  private editCss(target: VisualTarget, property: string, value: string | null): boolean {
    const next = structuredClone(this.store.layout);
    if (!updateVisualCss(next, target, property, value)) return false;
    this.store.set(next, "inspector", `css:${"box" in target ? target.box : "page"}:${property}`);
    return true;
  }

  /** The few style controls most people want, in plain words. Every one writes to Your CSS. */
  private lookSection(box: ContainerInstance): HTMLElement {
    const target: VisualTarget = { box: box.id }, styles = readVisualCss(this.store.layout, target);
    const field = (label: string, prop: string, options: CssFieldOptions = {}) =>
      cssValueField(label, prop, styles.values[prop], styles.direct.has(prop), styles.editable, v => this.editCss(target, prop, v), { ...options, plain: true });
    const px = (min: number, max: number): CssFieldOptions => ({ number: { min, max, step: 1, unit: "px" } });
    return section("Look",
      ...(styles.editable ? [] : [note("Your CSS has an unfinished rule, so these controls are paused. Fix it in Code mode, under CSS.")]),
      field("Text colour", "color", { color: "#000000" }),
      field("Font", "font-family", { choices: STYLE_FONTS.filter(Boolean) }),
      field("Text size", "font-size", px(8, 96)),
      field("Background colour", "background-color", { color: "#ffffff" }),
      field("Background gradient", "background-image", { choices: ["none", "linear-gradient(90deg, #ffd5e5, #a7c6ff)", "radial-gradient(circle, #fff, #99bbee)"] }),
      field("Border colour", "border-color", { color: "#6699cc" }),
      field("Border style", "border-style", { choices: ["none", "solid", "dashed", "dotted", "double"] }),
      field("Border thickness", "border-width", px(0, 40)),
      field("Rounded corners", "border-radius", px(0, 400)),
      note("Want more? Every CSS property is under Advanced styles below, and the Style modifiers panel has one-click looks."),
    );
  }

  private styleFields(box: ContainerInstance): HTMLElement[] {
    const target: VisualTarget = { box: box.id }, styles = readVisualCss(this.store.layout, target);
    const field = (label: string, prop: string, options: CssFieldOptions = {}) => cssValueField(label, prop, styles.values[prop], styles.direct.has(prop), styles.editable, v => this.editCss(target, prop, v), options);
    const px = (min: number, max: number): CssFieldOptions => ({ number: { min, max, step: 1, unit: "px" } });
    return [
      section("Style · Your CSS", note(styles.editable ? `Edits write to #${box.id} in Your CSS. Direct declarations populate these controls. ${styles.complex ? "Other selectors, shorthand properties, and responsive rules may override these values; they remain in source." : "Shorthand properties may still affect the result."}` : "Your CSS is incomplete or unsupported for visual editing. Repair it in the CSS tab; no source is overwritten.")),
      styleGroup("Typography", field("Text color", "color", { color: "#000000" }), field("Font", "font-family", { choices: STYLE_FONTS.filter(Boolean) }), field("Text size", "font-size", px(8, 96)), field("Weight", "font-weight", { choices: ["normal", "bold", "100", "300", "500", "700", "900"] }), field("Style", "font-style", { choices: ["normal", "italic", "oblique"] }), field("Alignment", "text-align", { choices: ["left", "center", "right", "justify"] }), field("Decoration", "text-decoration", { choices: ["none", "underline", "line-through", "overline"] }), field("Line height", "line-height", { choices: ["normal", "1", "1.25", "1.5", "2"] }), field("Letter spacing", "letter-spacing", px(-5, 30))),
      styleGroup("Appearance", field("Background color", "background-color", { color: "#ffffff" }), field("Background image / gradient", "background-image", { choices: ["none", "linear-gradient(90deg, #ffd5e5, #a7c6ff)", "radial-gradient(circle, #fff, #99bbee)"] }), field("Background repeat", "background-repeat", { choices: ["repeat", "no-repeat", "repeat-x", "repeat-y"] }), field("Background size", "background-size", { choices: ["auto", "cover", "contain"] }), field("Border color", "border-color", { color: "#6699cc" }), field("Border style", "border-style", { choices: ["none", "solid", "dashed", "dotted", "double"] }), field("Border width", "border-width", px(0, 40)), field("Corner rounding", "border-radius", px(0, 400)), field("Opacity", "opacity", { number: { min: 0, max: 1, step: 0.05, unit: "" } })),
      styleGroup("Spacing", field("Padding", "padding", px(0, 100)), field("Margin", "margin", px(-100, 100))),
      styleGroup("Effects", field("Box shadow / glow", "box-shadow", { choices: ["none", "0 0 14px #ff77aa", "4px 4px 8px #00000066"] }), field("Text shadow", "text-shadow", { choices: ["none", "0 0 6px #ff77aa", "2px 2px #777777"] }), field("Filter", "filter", { choices: ["none", "grayscale(1)", "sepia(1)", "saturate(2)", "contrast(1.3)"] })),
      styleGroup("CSS shorthands", field("Background", "background"), field("Border", "border"), field("Font", "font")),
    ];
  }

  /** Keep the position fields in step while dragging, without rebuilding the panel. */
  private showPlacement(p: { x: number; y: number; w: number; h: number }) {
    const box = document.getElementById("pos-fields");
    if (!box) return;
    const inputs = box.querySelectorAll<HTMLInputElement>("input");
    [p.x, p.y, p.w, p.h].forEach((v, i) => inputs[i] && (inputs[i].value = String(v)));
  }
}

// -----------------------------------------------------------------------------------------
// Small form builders (text goes in via textContent/value only)

let fieldSeq = 0;
function fieldId() {
  return `f${++fieldSeq}`;
}
export function section(title: string, ...children: HTMLElement[]): HTMLElement {
  const s = document.createElement("section");
  s.className = "insp-section";
  const h = document.createElement("h4");
  h.textContent = title;
  s.append(h, ...children);
  return s;
}
/** A box's own name for the outline: its title, or the first words of its text. */
export function boxLabel(box: ContainerInstance): string {
  const title = (box.title ?? "").replace(/\{name\}'s\s*/g, "").replace(/\{name\}/g, "you").trim();
  if (title) return title.slice(0, 40);
  for (const v of Object.values(box.props ?? {})) {
    if (typeof v !== "string" || !v.trim() || /^(media:|https?:)/.test(v)) continue;
    const text = v.replace(/<[^>]*>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim();
    if (text.length >= 2) return text.length > 32 ? `${text.slice(0, 30)}…` : text;
  }
  return "";
}

/** A closed-by-default section, remembered while the panel is rebuilt. */
const foldState = new Map<string, boolean>();
function foldout(title: string, key: string, children: HTMLElement[]): HTMLElement {
  const d = document.createElement("details");
  d.className = "insp-section insp-fold";
  d.open = foldState.get(key) ?? false;
  d.addEventListener("toggle", () => foldState.set(key, d.open));
  const sm = document.createElement("summary");
  sm.textContent = title;
  d.append(sm, ...children);
  return d;
}
function wrap(children: HTMLElement[]): HTMLElement {
  const d = document.createElement("div");
  d.append(...children);
  return d;
}
export function note(text: string): HTMLElement {
  const p = document.createElement("p");
  p.className = "insp-note";
  p.textContent = text;
  return p;
}
export function button(label: string, onClick: () => void, kind = ""): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  if (kind) b.className = kind;
  b.addEventListener("click", onClick);
  return b;
}
function labelled(label: string, input: HTMLElement, hint?: string): HTMLElement {
  const row = document.createElement("div");
  row.className = "field";
  const l = document.createElement("label");
  l.htmlFor = input.id;
  l.textContent = label;
  row.append(l, input);
  if (hint) {
    const h = document.createElement("small");
    h.textContent = hint;
    row.append(h);
  }
  return row;
}
function textField(label: string, value: string, max: number, set: (v: string) => void, hint?: string) {
  const i = document.createElement("input");
  i.id = fieldId();
  i.value = value;
  i.maxLength = max;
  i.addEventListener("input", () => set(i.value));
  return labelled(label, i, hint);
}
function areaField(label: string, value: string, set: (v: string) => void, hint?: string) {
  const t = document.createElement("textarea");
  t.id = fieldId();
  t.value = value;
  t.rows = 5;
  t.spellcheck = false;
  t.addEventListener("input", () => set(t.value));
  return labelled(label, t, hint);
}
function numberField(label: string, value: number, min: number, max: number, set: (v: number) => void) {
  const i = document.createElement("input");
  i.id = fieldId();
  i.type = "number";
  i.min = String(min);
  i.max = String(max);
  i.value = String(value);
  i.addEventListener("input", () => {
    const n = Number(i.value);
    if (i.value !== "" && Number.isFinite(n)) set(Math.min(max, Math.max(min, Math.round(n))));
  });
  return labelled(label, i);
}

interface CssFieldOptions { color?: string; choices?: string[]; number?: { min: number; max: number; step: number; unit: string }; /** No CSS words in the hint (the Look section). */ plain?: boolean }
function styleGroup(title: string, ...fields: HTMLElement[]): HTMLElement {
  const details = document.createElement("details"); details.className = "insp-section"; details.open = title === "Typography" || title === "Appearance";
  const summary = document.createElement("summary"); summary.textContent = title; details.append(summary, ...fields); return details;
}

/** Every property has an exact authored-value input plus a visual shortcut when appropriate. */
function cssValueField(label: string, property: string, value: string | undefined, direct: boolean, editable: boolean, set: (v: string | null) => boolean, options: CssFieldOptions): HTMLElement {
  const row = document.createElement("div"); row.className = "field css-value-field";
  const input = document.createElement("input"); input.id = fieldId(); input.value = value ?? ""; input.placeholder = "Default / inherited"; input.maxLength = 2048; input.spellcheck = false; input.disabled = !editable;
  const l = document.createElement("label"); l.htmlFor = input.id; l.textContent = label;
  const hint = document.createElement("small");
  let current = value;
  let origin = direct ? "Your CSS" : value === undefined ? "Default / inherited" : "Legacy visual style";
  const show = () => { hint.textContent = options.plain ? "" : `${property} · ${origin}`; };
  const tools = document.createElement("div"); tools.className = "css-value-tools";
  let syncShortcut = () => {};
  function apply(next: string | null) {
    const normalized = next?.trim() || null;
    if (!set(normalized)) { hint.textContent = options.plain ? "Not changed. Try a value like 12px or #ff66cc." : `${property} · Not changed: finish the CSS source or enter one complete CSS value.`; return; }
    current = normalized ?? undefined; origin = normalized ? "Your CSS" : "Default / inherited";
    input.value = current ?? ""; syncShortcut(); show();
  }
  if (options.color) {
    const picker = document.createElement("input"); picker.type = "color"; picker.setAttribute("aria-label", `${label} color picker`); picker.disabled = !editable;
    syncShortcut = () => { picker.value = toHex(current) ?? options.color!; picker.title = current && !toHex(current) ? "Custom CSS color: use the text field to see the actual value" : "Choose a color"; };
    picker.addEventListener("input", () => apply(picker.value)); tools.append(picker);
  } else if (options.number) {
    const { min, max, step, unit } = options.number;
    const n = document.createElement("input"); n.type = "number"; n.min = String(min); n.max = String(max); n.step = String(step); n.placeholder = unit || "number"; n.disabled = !editable; n.setAttribute("aria-label", `${label} numeric control${unit ? ` (${unit})` : ""}`);
    syncShortcut = () => { const raw = current ?? "", match = /^-?\d+(?:\.\d+)?$/.test(unit && raw.endsWith(unit) ? raw.slice(0, -unit.length) : unit ? raw === "0" ? raw : "" : raw); n.value = match ? unit && raw.endsWith(unit) ? raw.slice(0, -unit.length) : raw : ""; };
    n.addEventListener("change", () => { if (n.value && Number.isFinite(Number(n.value))) apply(`${Math.min(max, Math.max(min, Number(n.value)))}${unit}`); }); tools.append(n);
  } else if (options.choices) {
    const select = document.createElement("select"); select.disabled = !editable; select.setAttribute("aria-label", `${label} presets`);
    syncShortcut = () => { select.replaceChildren(Object.assign(document.createElement("option"), { textContent: "Choose preset…", value: "" }), ...options.choices!.map(v => Object.assign(document.createElement("option"), { textContent: v, value: v }))); select.value = options.choices!.includes(current ?? "") ? current! : ""; };
    select.addEventListener("change", () => { if (select.value) apply(select.value); }); tools.append(select);
  }
  const clear = button("Reset", () => apply(null)); clear.disabled = !editable; tools.append(clear);
  input.addEventListener("change", () => apply(input.value));
  input.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); input.blur(); } });
  syncShortcut(); show(); row.append(l, input, tools, hint); return row;
}
function checkField(label: string, value: boolean, set: (v: boolean) => void) {
  const row = document.createElement("div");
  row.className = "field check";
  const i = document.createElement("input");
  i.id = fieldId();
  i.type = "checkbox";
  i.checked = value;
  i.addEventListener("change", () => set(i.checked));
  const l = document.createElement("label");
  l.htmlFor = i.id;
  l.textContent = label;
  row.append(i, l);
  return row;
}
function selectField(label: string, value: string, options: [string, string][], set: (v: string) => void) {
  const s = document.createElement("select");
  s.id = fieldId();
  for (const [v, text] of options) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = text;
    s.append(o);
  }
  s.value = value;
  s.addEventListener("change", () => set(s.value));
  return labelled(label, s);
}
function colorField(label: string, value: string | undefined, dflt: string | null, set: (v: string | null) => void) {
  const row = document.createElement("div");
  row.className = "field color";
  const i = document.createElement("input");
  i.id = fieldId();
  i.type = "color";
  const hex = toHex(value) ?? dflt ?? "#ffffff";
  i.value = hex;
  const l = document.createElement("label");
  l.htmlFor = i.id;
  l.textContent = label;
  const state = document.createElement("small");
  state.textContent = value ? value : dflt ? "default" : "not set";
  const clear = button("Clear", () => {
    set(null);
    state.textContent = dflt ? "default" : "not set";
  });
  clear.className = "link";
  i.addEventListener("input", () => {
    set(i.value);
    state.textContent = i.value;
  });
  row.append(l, i, state, clear);
  return row;
}
function mediaField(label: string, value: string, set: (v: string) => void, audio = false) {
  const row = document.createElement("div");
  row.className = "field";
  const s = document.createElement("select");
  s.id = fieldId();
  for (const [k, text] of [...Object.entries(audio ? MEDIA_PICKER.audioLabels : MEDIA_PICKER.labels), ["url", "From a web address…"]]) {
    const o = document.createElement("option");
    o.value = k;
    o.textContent = text;
    s.append(o);
  }
  const url = document.createElement("input");
  url.placeholder = "https://…";
    const isUpload = Object.hasOwn(audio ? MEDIA_PICKER.audioLabels : MEDIA_PICKER.labels, value);
  s.value = isUpload ? value : "url";
  url.value = isUpload ? "" : value;
  url.hidden = isUpload;
  s.addEventListener("change", () => {
    url.hidden = s.value !== "url";
    set(s.value === "url" ? url.value : s.value);
  });
  url.addEventListener("input", () => set(url.value));
  const l = document.createElement("label");
  l.htmlFor = s.id;
  l.textContent = label;
  const hint = document.createElement("small");
  hint.textContent = MEDIA_PICKER.hint;
  row.append(l, s, url);
  if (!audio) row.append(photoPicker(s, url, set));
  row.append(hint);
  if (audio && MEDIA_PICKER.audioLibrary) { const link = document.createElement("a"); link.href = MEDIA_PICKER.audioLibrary; link.target = "_blank"; link.rel = "noopener"; link.textContent = "Upload or manage MP3s (new tab)"; row.append(link); }
  return row;
}
/** Thumbnails of the member's photos, plus an upload button when the site offers one. */
function photoPicker(s: HTMLSelectElement, url: HTMLInputElement, set: (v: string) => void): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "media-thumbs";
  const strip = document.createElement("div");
  strip.className = "media-thumb-strip";
  strip.setAttribute("role", "group");
  strip.setAttribute("aria-label", "Your photos");
  const choose = (ref: string) => {
    if (![...s.options].some((o) => o.value === ref)) {
      const o = document.createElement("option");
      o.value = ref;
      o.textContent = MEDIA_PICKER.labels[ref] ?? ref;
      s.insertBefore(o, s.options[s.options.length - 1]);
    }
    s.value = ref;
    url.hidden = true;
    for (const b of strip.querySelectorAll<HTMLButtonElement>("button")) b.setAttribute("aria-pressed", String(b.dataset.ref === ref));
    set(ref);
  };
  const thumb = (ref: string, src: string, front = false) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "media-thumb";
    b.dataset.ref = ref;
    b.title = MEDIA_PICKER.labels[ref] ?? ref;
    b.setAttribute("aria-pressed", String(s.value === ref));
    const img = document.createElement("img");
    img.src = src;
    img.alt = MEDIA_PICKER.labels[ref] ?? "Photo";
    img.loading = "lazy";
    b.append(img);
    b.addEventListener("click", () => choose(ref));
    if (front) strip.prepend(b);
    else strip.append(b);
  };
  for (const [ref, src] of Object.entries(MEDIA_PICKER.thumbs)) thumb(ref, src);
  if (strip.childElementCount) wrap.append(strip);
  const upload = MEDIA_PICKER.uploadPhoto;
  if (upload) {
    const pick = document.createElement("input");
    pick.type = "file";
    pick.accept = "image/jpeg,image/png,image/gif,image/webp";
    pick.hidden = true;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "secondary small";
    btn.textContent = "Upload a photo…";
    const note = document.createElement("small");
    note.setAttribute("role", "status");
    btn.addEventListener("click", () => pick.click());
    pick.addEventListener("change", async () => {
      const file = pick.files?.[0];
      pick.value = "";
      if (!file) return;
      btn.disabled = true;
      note.textContent = `Uploading ${file.name}…`;
      try {
        const ref = await upload(file);
        if (!strip.isConnected) wrap.prepend(strip);
        thumb(ref, MEDIA_PICKER.thumbs[ref], true);
        choose(ref);
        note.textContent = "Uploaded and added to your photos.";
      } catch (e) {
        note.textContent = (e as Error).message || "That upload didn't work. Try again.";
      } finally {
        btn.disabled = false;
      }
    });
    wrap.append(btn, pick, note);
  }
  return wrap;
}
function linksField(label: string, value: { label: string; url: string }[], max: number, set: (v: unknown) => void) {
  const row = document.createElement("div");
  row.className = "field links";
  const l = document.createElement("span");
  l.className = "label";
  l.textContent = label;
  const list = document.createElement("div");
  let items = value.map((x) => ({ label: x.label ?? "", url: x.url ?? "" }));
  const draw = () => {
    list.replaceChildren(
      ...items.map((it, i) => {
        const r = document.createElement("div");
        r.className = "link-row";
        const a = document.createElement("input");
        a.placeholder = "Label";
        a.value = it.label;
        a.addEventListener("input", () => ((items[i].label = a.value), set(structuredClone(items))));
        const b = document.createElement("input");
        b.placeholder = "https://…";
        b.value = it.url;
        b.addEventListener("input", () => ((items[i].url = b.value), set(structuredClone(items))));
        const x = button("Remove", () => ((items = items.filter((_, j) => j !== i)), set(structuredClone(items)), draw()), "link");
        r.append(a, b, x);
        return r;
      }),
    );
  };
  draw();
  const add = button("Add link", () => {
    if (items.length >= max) return;
    items.push({ label: "", url: "" });
    draw();
  });
  const hint = document.createElement("small");
  hint.textContent = "Links to your other socials are fine. Store and donation links are removed.";
  row.append(l, list, add, hint);
  return row;
}

function toHex(v: string | undefined): string | null {
  if (!v) return null;
  const s = v.trim();
  if (/^#[0-9a-f]{6}$/i.test(s)) return s.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(s)) return "#" + s.slice(1).split("").map((c) => c + c).join("").toLowerCase();
  const m = s.match(/#[0-9a-f]{6}/i);
  return m ? m[0].toLowerCase() : null;
}
function glowColor(v: string | undefined): string | undefined {
  const m = v?.match(/0 0 14px (#[0-9a-f]{3,8})/i);
  return m ? m[1] : undefined;
}

// -----------------------------------------------------------------------------------------
// Turning boxes

/** An angle folded into -180..180. */
export function wrapAngle(deg: number): number {
  let a = ((deg % 360) + 360) % 360;
  if (a > 180) a -= 360;
  return Math.round(a);
}

/** Where a turned box ends up: whole degrees, 15° steps with Shift, sticking near 0/45/90/180. */
export function turnAngle(deg: number, opts: { steps?: boolean; snap?: boolean } = {}): number {
  let a = wrapAngle(deg);
  if (opts.steps) return wrapAngle(Math.round(a / 15) * 15);
  if (opts.snap) for (const stop of ANGLE_STOPS) if (Math.abs(a - stop) <= ANGLE_SNAP) a = stop;
  return a === -180 ? 180 : a;
}

/**
 * Resizing a tilted box from one of its handles: the drag is measured along the box's own
 * sides, and the box moves so the side (or corner) across from the handle stays put on screen.
 */
export function resizeTilted(
  s: { x: number; y: number; w: number; h: number },
  handle: string,
  dx: number,
  dy: number,
  deg: number,
): { x: number; y: number; w: number; h: number } {
  const t = (deg * Math.PI) / 180, cos = Math.cos(t), sin = Math.sin(t);
  // The drag in the box's own directions.
  const lx = dx * cos + dy * sin, ly = -dx * sin + dy * cos;
  let left = 0, right = 0, topE = 0, bottom = 0;
  if (handle.includes("e")) right = lx;
  if (handle.includes("w")) left = lx;
  if (handle.includes("s")) bottom = ly;
  if (handle.includes("n")) topE = ly;
  const w = Math.max(24, s.w + right - left), h = Math.max(24, s.h + bottom - topE);
  // Keep the far side fixed: the centre moves half the change, in the box's own directions.
  const cxl = handle.includes("w") ? (s.w - w) / 2 : (w - s.w) / 2;
  const cyl = handle.includes("n") ? (s.h - h) / 2 : (h - s.h) / 2;
  const cx = s.x + s.w / 2 + cxl * cos - cyl * sin, cy = s.y + s.h / 2 + cxl * sin + cyl * cos;
  return { x: cx - w / 2, y: cy - h / 2, w, h };
}

// -----------------------------------------------------------------------------------------
// Rearranging in classic and grid layouts

type GridCell = GridPlacement;
/** Where a box dragged onto a group lands: the group, and the box it goes before (null: at the end). */
type GroupDrop = { id: string; before: string | null };
/** One rearranging or reshaping gesture outside free placement, and where it will land. */
type Arrange = {
  /** Classic: the box's column and the page's new box order. */
  classic?: { column: ClassicColumn; order: string[] };
  grid?: GridCell;
  into?: GroupDrop;
  /** A box leaving a group onto a free-placement page. */
  page?: FreePlacement;
  /** Classic side handle: the column the box will take, if the pointer crossed the middle. */
  span?: { side: "e" | "w"; to: ClassicColumn | null };
  /** Classic: the left column's share while dragging the line between the columns. */
  split?: number;
  /** Grid corner and edge handles. */
  resize?: { handle: Handle; start: GridCell; now: GridCell };
};

/**
 * A profile grid's lines as drawn, in the frame's coordinates. Rows grow to fit their boxes, so
 * the real row sizes come from the page; below the last row, rows are the layout's row height.
 */
function gridMetrics(grid: HTMLElement, columns: number, rowHeight: number) {
  const cs = getComputedStyle(grid);
  const gap = parseFloat(cs.rowGap) || parseFloat(cs.columnGap) || 8;
  const g = grid.getBoundingClientRect();
  const cols = Math.max(1, columns);
  const colStep = (g.width + gap) / cols;
  const rows = (cs.gridTemplateRows || "").split(/\s+/).map(parseFloat).filter((n) => Number.isFinite(n));
  const rowStarts = [g.top];
  for (const h of rows) rowStarts.push(rowStarts[rowStarts.length - 1] + h + gap);
  /** Where line n (1-based) of the rows starts. */
  const rowStart = (n: number) => (n <= rowStarts.length ? rowStarts[Math.max(0, n - 1)] : rowStarts[rowStarts.length - 1] + (n - rowStarts.length) * (rowHeight + gap));
  const colStart = (n: number) => g.left + (n - 1) * colStep;
  const nearestCol = (x: number) => Math.min(cols + 1, Math.max(1, Math.round((x - g.left) / colStep) + 1));
  const nearestRow = (y: number) => {
    let best = 1;
    for (let n = 1; n <= rowStarts.length + 200; n++) {
      if (Math.abs(rowStart(n) - y) < Math.abs(rowStart(best) - y)) best = n;
      if (rowStart(n) > y + rowHeight + gap) break;
    }
    return best;
  };
  return { columns: cols, gap, colStart, rowStart, nearestCol, nearestRow };
}

