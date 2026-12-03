/**
 * Built-in art anyone can use in a layout (`media:stars`, `media:glitter`, ...). It's the same
 * art the playground uses, served by the content Worker, so templates look right on the live
 * site without uploads.
 */
import { UPLOADS } from "../../playground/samples.js";

export const STICKER_LABELS: Record<string, string> = {
  "media:stars": "Starry night (built in)",
  "media:glitter": "Pink glitter (built in)",
  "media:glitter-blue": "Blue glitter (built in)",
  "media:me": "Cartoon face (built in)",
};

/** key ("stars") -> SVG source. */
export const STICKERS: Record<string, string> = Object.fromEntries(
  Object.keys(STICKER_LABELS).map((ref) => {
    const uri = UPLOADS[ref];
    const svg = decodeURIComponent(uri.slice(uri.indexOf(",") + 1));
    return [ref.slice("media:".length), svg];
  }),
);

export const stickerUrl = (contentOrigin: string, key: string): string => `${new URL(contentOrigin).origin}/s/${key}.svg`;
