/**
 * Authenticator-app codes (RFC 6238 TOTP: HMAC-SHA1, 6 digits, 30-second steps), used for
 * account recovery instead of email. Codes from one step either side are accepted to allow for
 * clock drift, and a step can only be used once (the caller stores the last accepted step).
 */
import { randomBytes, type Bytes } from "./crypto.js";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const TOTP_PERIOD = 30;
export const TOTP_DIGITS = 6;

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/** Accepts the forms people paste: any case, spaces, and trailing padding. Null if invalid. */
export function base32Decode(input: string): Bytes | null {
  const s = input.replace(/[\s=]/g, "").toUpperCase();
  if (!/^[A-Z2-7]*$/.test(s)) return null;
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of s) {
    value = (value << 5) | ALPHABET.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

/** A new 160-bit secret, the size RFC 4226 recommends for HMAC-SHA1. */
export const newTotpSecret = (): Bytes => randomBytes(20);

export async function totpAt(secret: Bytes, step: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const counter = new Uint8Array(8);
  new DataView(counter.buffer).setBigUint64(0, BigInt(step));
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, counter));
  const offset = mac[mac.length - 1] & 15;
  const bin = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(bin % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, "0");
}

export const stepAt = (unixSeconds: number): number => Math.floor(unixSeconds / TOTP_PERIOD);

/**
 * Returns the time step the code matched, or null. Steps at or before `lastUsedStep` are
 * refused, so a code someone watched you type can't be replayed.
 */
export async function verifyTotp(secret: Bytes, code: string, unixSeconds: number, lastUsedStep = 0): Promise<number | null> {
  const clean = code.replace(/\s/g, "");
  if (!new RegExp(`^\\d{${TOTP_DIGITS}}$`).test(clean)) return null;
  const now = stepAt(unixSeconds);
  let matched: number | null = null;
  // Check every candidate (no early exit) so timing doesn't reveal which step matched.
  for (const step of [now - 1, now, now + 1]) {
    if (step <= lastUsedStep) continue;
    if ((await totpAt(secret, step)) === clean && matched === null) matched = step;
  }
  return matched;
}

export function otpauthUri(secretB32: string, account: string): string {
  const label = encodeURIComponent(`OurSpace:${account}`);
  return `otpauth://totp/${label}?secret=${secretB32}&issuer=OurSpace&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_PERIOD}`;
}

/** AES-GCM associated data for a user's stored secret: a row copied onto another user won't decrypt. */
export const totpContext = (username: string): string => `totp:${username}`;
