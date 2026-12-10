/** Small, testable pieces of the live editor (app.ts runs on import, so tests can't load it). */
import type { Layout } from "../../../src/model.js";

/**
 * The editor preview can't run the players' own scripts, so a real player would only show the
 * site's error screen. Draw a stand-in of the same size instead; the real one plays on the profile.
 */
export function embedStandIns(doc: string): string {
  return doc.replace(/<iframe class="embed-frame" src="[^"]*" height="(\d+)"[^>]*title="([^"]*) player"><\/iframe>/g, (_m, h: string, label: string) =>
    `<div class="embed-standin" style="height:${Math.min(Number(h) || 80, 600)}px">&#9654; ${label} player &middot; plays on your real profile</div>`,
  );
}


/** Templates offered to members: everything but the playground's attack demo. */
export function galleryPresets<T extends { label: string; layout: Layout }>(presets: Record<string, T>): [string, T][] {
  return Object.entries(presets).filter(([key]) => key !== "attack");
}

/** A template's colours, for its card in the gallery: page, boxes, title bars, accent. */
export function presetSwatches(layout: Layout): string[] {
  const t = (layout.theme ?? {}) as Record<string, string | undefined>;
  return [t["page-bg"] ?? t.bg, t["box-bg"], t["title-bg"], t.accent ?? t.link]
    .filter((c): c is string => typeof c === "string" && /^#[0-9a-f]{3,8}$/i.test(c));
}

/** One line under each template's name in the gallery. */
export const PRESET_BLURBS: Record<string, string> = {
  classic: "Blue title bars, orange accents, two columns. Where everyone started.",
  free: "Boxes you can drag anywhere, tilt and stack. Starts with sample text to replace.",
  emo: "Black, pink and glitter, with a song on load.",
  grid: "A tidy grid of boxes you resize by dragging.",
  pro: "Dark, loud and green, with a montage button.",
  hacker: "Green text on black, like a terminal.",
  neon: "Bright pink and blue on dark.",
  rainy: "Soft and grey, for late-night playlists.",
};
