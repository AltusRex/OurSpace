/**
 * What the playground and the Profile Builder share to work offline: the pretend member, a
 * quick local link check, and swapping media addresses for stand-in pictures in the preview.
 */
import type { Hooks } from "../src/hooks.js";
import type { ProfileData } from "../src/model.js";
import { FRIEND_NAMES, UPLOADS, friendPics, me, placeholder } from "./samples.js";

export const MEDIA = "https://media.ourspace.example";

// Store and donation destinations the anti-hustle rules block (the real list is admin-editable).
const BLOCKED = /(^|\.)(cash\.app|venmo\.com|paypal\.me|paypal\.com|patreon\.com|ko-fi\.com|buymeacoffee\.com|onlyfans\.com|etsy\.com|gumroad\.com|shopify\.com|myshopify\.com|redbubble\.com|teespring\.com|amazon\.[a-z.]+)$/i;
// The real checker follows redirects on the server. The playground fakes one shortener.
const SHORTENED: Record<string, string> = { "bit.ly/stickershop": "https://www.etsy.com/shop/xXEmoKidXx" };

export const hooks: Hooks = {
  async rehostAsset(url, kind) {
    if (url.startsWith("media:") && !(url in UPLOADS)) return null;
    return `${MEDIA}/${kind}/${encodeURIComponent(url)}`;
  },
  async checkLink(url) {
    const u = new URL(url);
    const final = SHORTENED[u.host + u.pathname] ?? url;
    const host = new URL(final).hostname;
    if (BLOCKED.test(host)) return { ok: false, reason: `goes to ${host}, a store or donation page${final !== url ? " (after following the short link)" : ""}` };
    if (/[?&](tag|ref|aff|affiliate)=/i.test(final)) return { ok: false, reason: "affiliate link" };
    return { ok: true, finalUrl: final };
  },
};

/** The sample member the preview shows. Callers get their own copy. */
export const sampleData = (): ProfileData => structuredClone(SAMPLE);
const SAMPLE: ProfileData = {
  user: { name: "xXEmoKidXx", picture: `${MEDIA}/image/${encodeURIComponent("media:me")}`, headline: "rawr means i love you in dinosaur", mood: "creative", status: "is listening to Helena for the 40th time", online: true },
  friends: FRIEND_NAMES.map((name, i) => ({ name, url: `#u${i}`, picture: `${MEDIA}/pfp/${i}` })),
  comments: [
    { author: "Tom", authorUrl: "#tom", picture: `${MEDIA}/pfp/0`, date: "Dec 3, 2026 7:12 PM", text: "Thanks for the add!" },
    { author: "~*Jess*~", authorUrl: "#jess", picture: `${MEDIA}/pfp/2`, date: "Dec 2, 2026 11:48 PM", text: "omg ur layout is soooo cute!! did u make it?? pc4pc <3" },
    { author: "drummer_dan", authorUrl: "#dan", picture: `${MEDIA}/pfp/6`, date: "Dec 1, 2026 4:03 PM", text: "show friday?? bring the sharpies" },
    { author: "LuLu", authorUrl: "#lulu", picture: `${MEDIA}/pfp/9`, date: "Nov 29, 2026 9:30 AM", text: "u r in my top 8 forever" },
  ],
  blog: [
    { title: "best. show. EVER.", url: "#blog1", date: "Dec 3, 2026", mood: "ecstatic" },
    { title: "ok who stole my sharpies", url: "#blog2", date: "Nov 30, 2026", mood: "annoyed" },
    { title: "new layout!!!", url: "#blog3", date: "Nov 27, 2026", mood: "creative" },
  ],
  blogUrl: "#blog",
  actions: [
    { label: "Add to Friends", url: "#add" },
    { label: "Send Message", url: "#msg" },
    { label: "Add to Favorites", url: "#fav" },
    { label: "Block User", url: "#block" },
  ],
};

/** Display-only: swap internal media URLs for the playground's stand-in pictures. */
export function forPreview(doc: string): string {
  const safe = (s: string) => s.replace(/'/g, "%27").replace(/\(/g, "%28").replace(/\)/g, "%29");
  // The preview frame is sized to its content, so the profile's "fill the screen" min-height would only ever grow it.
  doc = doc.replace("</head>", "<style>.sc-root{min-height:0!important}</style></head>");
  doc = doc.replace(/<meta http-equiv="Content-Security-Policy" content="[^"]*">/, `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'; frame-src https://www.youtube-nocookie.com">`);
  return doc.replace(/https:\/\/media\.ourspace\.example\/([a-z]+)\/([^"')\s]+)/g, (_m, kind: string, rest: string) => {
    if (kind === "pfp") return safe(friendPics[Number(rest)] ?? me);
    const original = decodeURIComponent(rest);
    if (UPLOADS[original]) return safe(UPLOADS[original]);
    if (kind === "audio") return "";
    let host = "uploaded";
    try { host = new URL(original).hostname; } catch {}
    return safe(placeholder(`copied from ${host}`));
  });
}
