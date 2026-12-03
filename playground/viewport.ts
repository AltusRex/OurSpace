/**
 * Sizes the preview so the whole profile is visible without a scroll area inside the frame.
 *
 * The frame is drawn at the profile's real width (so desktop media queries apply) and at the full
 * height of its content, then scaled down to fit the panel. The page scrolls, not the frame, so
 * the mouse wheel and trackpad behave normally. The editor overlay sits inside the same scaled
 * box, so outlines line up with what is drawn; pointer math divides by `scale`.
 */
export type ViewMode = "fit" | "actual" | "phone";

export const PHONE_WIDTH = 390;

export interface ViewportEls {
  outer: HTMLElement;
  inner: HTMLElement;
  frame: HTMLIFrameElement;
  overlay: HTMLElement;
}

export class Viewport {
  mode: ViewMode = "fit";
  /** Live preview: the profile fills the available width at actual size, like a visitor's window. */
  live = false;
  /** Profile width on a desktop screen: canvas width plus the profile's own padding. */
  desktopWidth = 984;
  scale = 1;
  private bodyObserver: ResizeObserver | null = null;
  private observedBody: HTMLElement | null = null;

  constructor(private els: ViewportEls, private onChange: () => void) {
    new ResizeObserver(() => this.layout()).observe(els.outer);
  }

  get width(): number {
    if (this.mode === "phone") return PHONE_WIDTH;
    return this.live ? Math.max(this.els.outer.clientWidth, 320) : this.desktopWidth;
  }

  setMode(mode: ViewMode) {
    this.mode = mode;
    this.layout();
  }

  setLive(on: boolean) {
    this.live = on;
    this.layout();
  }

  setDesktopWidth(w: number) {
    if (w === this.desktopWidth) return;
    this.desktopWidth = w;
    this.layout();
  }

  /** Re-measure whenever the profile's content changes size (images loading, edits). */
  watch() {
    const body = this.els.frame.contentDocument?.body ?? null;
    if (body && body !== this.observedBody) {
      this.bodyObserver?.disconnect();
      this.bodyObserver = new ResizeObserver(() => this.layout());
      this.bodyObserver.observe(body);
      this.observedBody = body;
    }
    this.layout();
  }

  layout() {
    const { outer, inner, frame, overlay } = this.els;
    const W = this.width;
    frame.style.width = `${W}px`;
    const body = frame.contentDocument?.body;
    const H = Math.max(240, Math.ceil(body ? body.getBoundingClientRect().height : 600));
    frame.style.height = `${H}px`;
    const avail = outer.clientWidth || W;
    const s = this.mode === "actual" || this.live ? 1 : Math.min(1, avail / W);
    const offset = this.mode === "actual" && !this.live ? 0 : Math.max(0, (avail - W * s) / 2);
    Object.assign(inner.style, { width: `${W}px`, height: `${H}px`, transform: `translateX(${offset}px) scale(${s})` });
    outer.style.height = `${Math.ceil(H * s)}px`;
    overlay.style.setProperty("--inv", String(1 / s));
    this.scale = s;
    this.onChange();
  }
}
