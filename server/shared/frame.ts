/**
 * Signed profile-frame URLs. The main site embeds a profile from the content origin with a
 * short-lived signature, so the content Worker (which never sees cookies) only serves profiles
 * to signed-in members during the invite-only testbed.
 */
import { fromB64url, hmac, timingSafeEqual, toB64url, utf8 } from "./crypto.js";

export const FRAME_TTL_SECONDS = 3600;

const message = (username: string, expires: number) => utf8(`frame:${username}:${expires}`);

/** Expiry is rounded up to the hour so every view in that hour shares one URL (and cache entry). */
export async function signFrame(key: CryptoKey, username: string, now: number): Promise<{ e: string; s: string }> {
  const expires = Math.ceil((now + FRAME_TTL_SECONDS) / 3600) * 3600;
  return { e: String(expires), s: toB64url(await hmac(key, message(username, expires))) };
}

export async function verifyFrame(key: CryptoKey, username: string, e: string | null, s: string | null, now: number): Promise<boolean> {
  if (!e || !s || !/^\d{1,12}$/.test(e)) return false;
  const expires = Number(e);
  if (expires <= now || expires > now + 2 * FRAME_TTL_SECONDS) return false;
  const given = fromB64url(s);
  return given !== null && timingSafeEqual(await hmac(key, message(username, expires)), given);
}
