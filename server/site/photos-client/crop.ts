/**
 * The profile picture cropper's arithmetic, kept apart from the page code so it can be tested.
 * The crop is a square of the picture: `zoom` 1 is the largest square that fits, 4 is a quarter of
 * that across. (cx, cy) is its centre in the picture's own pixels, kept so the square stays inside.
 */
export interface CropState {
  w: number;
  h: number;
  zoom: number;
  cx: number;
  cy: number;
}

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 4;
/** Saved crops are this many pixels square. */
export const CROP_OUT = 512;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The square's side in picture pixels. */
export const cropSize = (s: CropState): number => Math.min(s.w, s.h) / clamp(s.zoom, MIN_ZOOM, MAX_ZOOM);

/** The same state with zoom in range and the square moved back inside the picture. */
export function settle(s: CropState): CropState {
  const zoom = clamp(Number.isFinite(s.zoom) ? s.zoom : 1, MIN_ZOOM, MAX_ZOOM);
  const half = Math.min(s.w, s.h) / zoom / 2;
  return { w: s.w, h: s.h, zoom, cx: clamp(Number.isFinite(s.cx) ? s.cx : s.w / 2, half, s.w - half), cy: clamp(Number.isFinite(s.cy) ? s.cy : s.h / 2, half, s.h - half) };
}

/** A centred crop at zoom 1. */
export const startCrop = (w: number, h: number): CropState => settle({ w, h, zoom: 1, cx: w / 2, cy: h / 2 });

/** The source rectangle to draw: left, top and side, in picture pixels. */
export function cropRect(state: CropState): { sx: number; sy: number; size: number } {
  const s = settle(state);
  const size = cropSize(s);
  return { sx: s.cx - size / 2, sy: s.cy - size / 2, size };
}

/** Moves the square by a drag of (dx, dy) screen pixels on a view `view` pixels wide. */
export function pan(state: CropState, dx: number, dy: number, view: number): CropState {
  const perPixel = cropSize(state) / view;
  return settle({ ...state, cx: state.cx - dx * perPixel, cy: state.cy - dy * perPixel });
}

/** Changes the zoom, keeping the centre where it was (as far as the picture allows). */
export const zoomTo = (state: CropState, zoom: number): CropState => settle({ ...state, zoom });
