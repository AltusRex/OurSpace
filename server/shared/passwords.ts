/**
 * Password storage: "server relief" hashing.
 *
 * Workers on the free plan get 10 ms of CPU per request, and Cloudflare caps PBKDF2 at 100,000
 * iterations. Measured on a modern x86 core, PBKDF2-SHA256 costs about 20 ms per 100,000
 * iterations, so a strong server-side hash cannot fit. Instead:
 *
 * 1. The browser derives a key: PBKDF2-SHA256(password, salt "ourspace/v1/<username>",
 *    600,000 iterations, OWASP's 2023+ recommendation). The raw password never leaves the
 *    browser. (Logic duplicated in server/site/client.ts, which the browser runs.)
 * 2. The server stores HMAC-SHA256(pepper, random per-user salt || that key). The pepper comes
 *    from AUTH_SECRET, which lives in Worker secrets, never in the database.
 *
 * Stealing the database alone gives nothing to crack without the pepper. With the pepper too,
 * every guess still costs the attacker 600,000 PBKDF2 rounds. Server CPU per sign-in: one HMAC.
 *
 * The client salt is the username, so usernames can't be renamed without a password reset.
 */
import { fromHex, hmac, concat, randomBytes, timingSafeEqual, toHex, type Bytes } from "./crypto.js";

export const PASSWORD_SCHEME = 1;
export const CLIENT_ITERATIONS = 600_000;
export const CLIENT_SALT_PREFIX = "ourspace/v1/";
export const MIN_PASSWORD_LENGTH = 10;

export const USERNAME_RE = /^[a-z0-9_]{3,20}$/;
export const normalizeUsername = (s: string): string => s.trim().toLowerCase();

/** What the browser computes. Kept here so tests (and any future native client) match exactly. */
export async function deriveClientKey(username: string, password: string, iterations = CLIENT_ITERATIONS): Promise<string> {
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: enc.encode(CLIENT_SALT_PREFIX + normalizeUsername(username)), iterations },
    base,
    256,
  );
  return toHex(bits);
}

/** The client key arrives as 64 hex characters. Anything else (e.g. a raw password) is refused. */
export const parseClientKey = (value: string | null | undefined): Bytes | null => (value ? fromHex(value, 32) : null);

export async function hashForStorage(pepper: CryptoKey, clientKey: Bytes): Promise<{ salt: string; hash: string }> {
  const salt = randomBytes(16);
  return { salt: toHex(salt), hash: toHex(await hmac(pepper, concat(salt, clientKey))) };
}

export async function verifyPassword(pepper: CryptoKey, clientKey: Bytes, saltHex: string, hashHex: string): Promise<boolean> {
  const salt = fromHex(saltHex);
  const stored = fromHex(hashHex);
  if (!salt || !stored) return false;
  return timingSafeEqual(await hmac(pepper, concat(salt, clientKey)), stored);
}

/** A fixed record to verify against when the username doesn't exist, so both paths do the same work. */
export const DUMMY_RECORD = { pw_salt: "00".repeat(16), pw_hash: "00".repeat(32) };
