/** Small WebCrypto helpers shared by both Workers. Everything here runs in Workers and Node 22. */

export type Bytes = Uint8Array<ArrayBuffer>;

const encoder = new TextEncoder();
export const utf8 = (s: string): Bytes => encoder.encode(s) as Bytes;

export function randomBytes(n: number): Bytes {
  return crypto.getRandomValues(new Uint8Array(n));
}

export function toHex(bytes: Uint8Array | ArrayBuffer): string {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (const x of b) s += x.toString(16).padStart(2, "0");
  return s;
}

/** Strict: lowercase or uppercase hex of exactly `length` bytes when given, else null. */
export function fromHex(hex: string, length?: number): Bytes | null {
  if (!/^(?:[0-9a-fA-F]{2})*$/.test(hex)) return null;
  if (length !== undefined && hex.length !== length * 2) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function toB64url(bytes: Uint8Array): string {
  let bin = "";
  for (const x of bytes) bin += String.fromCharCode(x);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64url(s: string): Bytes | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
  try {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export async function sha256Hex(data: string | Bytes): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", typeof data === "string" ? utf8(data) : data));
}

export async function hmac(key: CryptoKey, data: Bytes): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, data));
}

/** Constant-time comparison for equal-length secrets. */
export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/**
 * Keys derived from the one AUTH_SECRET both Workers share. Each purpose gets its own key via
 * HKDF, so a leak or misuse of one never weakens another.
 */
export interface Keys {
  /** HMAC key mixed into every stored password hash. A stolen database alone can't be cracked. */
  pepper: CryptoKey;
  /** AES-GCM key that encrypts authenticator secrets at rest. */
  totp: CryptoKey;
  /** HMAC key that signs profile frame URLs, so the content origin only serves members. */
  frame: CryptoKey;
  /** HMAC key that signs media proxy URLs, so the content origin is never an open proxy. */
  media: CryptoKey;
  /** AES key behind photo fingerprints (server/shared/fingerprint.ts): only the server can read who a fingerprint names. */
  fingerprint: CryptoKey;
}

export class ConfigError extends Error {}

const keyCache = new Map<string, Promise<Keys>>();

export function deriveKeys(secret: string | undefined): Promise<Keys> {
  if (!secret || secret.length < 32) {
    return Promise.reject(new ConfigError("AUTH_SECRET is missing or shorter than 32 characters"));
  }
  let keys = keyCache.get(secret);
  if (!keys) {
    keys = (async () => {
      const base = await crypto.subtle.importKey("raw", utf8(secret), "HKDF", false, ["deriveKey"]);
      const derive = (info: string, alg: HmacImportParams | AesKeyGenParams, usages: KeyUsage[]) =>
        crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: utf8("ourspace"), info: utf8(info) }, base, alg, false, usages);
      const hmacAlg: HmacImportParams = { name: "HMAC", hash: "SHA-256", length: 256 };
      return {
        pepper: await derive("password pepper v1", hmacAlg, ["sign"]),
        totp: await derive("totp secret encryption v1", { name: "AES-GCM", length: 256 }, ["encrypt", "decrypt"]),
        frame: await derive("profile frame signing v1", hmacAlg, ["sign"]),
        media: await derive("media proxy signing v1", hmacAlg, ["sign"]),
        fingerprint: await derive("photo fingerprint v1", { name: "AES-CBC", length: 256 }, ["encrypt", "decrypt"]),
      };
    })();
    keyCache.set(secret, keys);
  }
  return keys;
}

/** AES-GCM with a random 96-bit IV. Output: base64url(iv || ciphertext). `context` is bound as AAD. */
export async function encrypt(key: CryptoKey, plaintext: Bytes, context: string): Promise<string> {
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8(context) }, key, plaintext);
  return toB64url(concat(iv, new Uint8Array(ct)));
}

export async function decrypt(key: CryptoKey, sealed: string, context: string): Promise<Bytes | null> {
  const raw = fromB64url(sealed);
  if (!raw || raw.length < 12 + 16) return null;
  try {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12), additionalData: utf8(context) }, key, raw.slice(12));
    return new Uint8Array(pt);
  } catch {
    return null;
  }
}
