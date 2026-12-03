/**
 * The media proxy. Pictures, songs and fonts in a layout come from web addresses (uploads need
 * R2, which isn't on yet). At save time the site replaces each address with a signed URL on the
 * content origin; the content Worker fetches the original on demand, checks its type and size,
 * and serves it from Cloudflare's cache. Visitors' browsers only ever talk to OurSpace, the
 * original host never learns who viewed a profile, and nobody can use the proxy for addresses
 * that didn't go through a save (the signature covers the kind and the exact URL).
 */
import type { AssetKind } from "../../src/hooks.js";
import { fromB64url, hmac, timingSafeEqual, toB64url, utf8 } from "./crypto.js";

export const MEDIA_KINDS: Record<AssetKind, { types: RegExp; maxBytes: number }> = {
  image: { types: /^image\/(png|jpeg|gif|webp|avif|svg\+xml|bmp|x-icon|vnd\.microsoft\.icon)$/, maxBytes: 8 * 1024 * 1024 },
  cursor: { types: /^image\/(png|gif|x-icon|vnd\.microsoft\.icon|svg\+xml)$/, maxBytes: 512 * 1024 },
  font: { types: /^(font\/(woff2?|ttf|otf)|application\/(font-woff2?|x-font-woff|x-font-ttf|vnd\.ms-fontobject|octet-stream))$/, maxBytes: 2 * 1024 * 1024 },
  audio: { types: /^(audio\/(mpeg|mp3|mp4|aac|ogg|wav|x-wav|wave|webm|flac|x-m4a)|application\/ogg)$/, maxBytes: 40 * 1024 * 1024 },
};

const isKind = (k: string): k is AssetKind => Object.prototype.hasOwnProperty.call(MEDIA_KINDS, k);

const message = (kind: string, url: string) => utf8(`media:${kind}:${url}`);

export function isProxyableUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password && url.length <= 2048;
  } catch {
    return false;
  }
}

export async function signMediaUrl(key: CryptoKey, contentOrigin: string, kind: AssetKind, url: string): Promise<string> {
  const sig = toB64url((await hmac(key, message(kind, url))).slice(0, 18));
  return `${new URL(contentOrigin).origin}/m/${kind}/${sig}/${toB64url(utf8(url))}`;
}

/** Parses and checks a /m/... path. Returns the original URL and kind, or null. */
export async function verifyMediaPath(key: CryptoKey, path: string): Promise<{ kind: AssetKind; url: string } | null> {
  const m = /^\/m\/([a-z]+)\/([A-Za-z0-9_-]{24})\/([A-Za-z0-9_-]{1,2800})$/.exec(path);
  if (!m || !isKind(m[1])) return null;
  const raw = fromB64url(m[3]);
  const sig = fromB64url(m[2]);
  if (!raw || !sig) return null;
  const url = new TextDecoder().decode(raw);
  if (!isProxyableUrl(url)) return null;
  const expected = (await hmac(key, message(m[1], url))).slice(0, 18);
  return timingSafeEqual(expected, sig) ? { kind: m[1], url } : null;
}

export function mediaTypeOk(kind: AssetKind, contentType: string | null): boolean {
  const type = (contentType ?? "").split(";")[0].trim().toLowerCase();
  return MEDIA_KINDS[kind].types.test(type);
}
