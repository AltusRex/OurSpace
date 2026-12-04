/**
 * Photo fingerprints: a 128-bit tag written into every uploaded photo that names the account
 * which first put it on OurSpace, readable only by the server.
 *
 * The tag is one AES-256 block (keyed from AUTH_SECRET) over a fixed layout:
 *
 *   "OSFP" | version 1 | 3 zero bytes | user id (64-bit, big-endian)
 *
 * - The same account always gets the same tag, so 50 photos from one phone share it.
 * - Without the key it's 16 random-looking bytes: nobody can tell which account it names.
 * - It proves itself: a tag only counts when it decrypts to the "OSFP" layout, which a made-up
 *   or edited tag does with odds of 1 in 2^64. A real tag in an uploaded file is kept as it is,
 *   so a photo saved and re-uploaded by someone else still names its first uploader.
 *
 * Single-block AES is used like ECB through WebCrypto's AES-CBC with a zero IV (only the first
 * output block is kept). That's safe here because each plaintext block is the same for an
 * account by design, and it's never longer than one block.
 */
import type { Bytes } from "./crypto.js";
import { fromHex, toHex } from "./crypto.js";

const MAGIC = [0x4f, 0x53, 0x46, 0x50]; // "OSFP"
const VERSION = 1;
const ZERO_IV = new Uint8Array(16);

export async function makeFingerprint(key: CryptoKey, userId: number): Promise<string> {
  const block = new Uint8Array(16);
  block.set(MAGIC, 0);
  block[4] = VERSION;
  new DataView(block.buffer).setBigUint64(8, BigInt(userId));
  const out = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CBC", iv: ZERO_IV }, key, block));
  return toHex(out.subarray(0, 16));
}

/** The account id a fingerprint names, or null if it isn't a real OurSpace fingerprint. */
export async function readFingerprint(key: CryptoKey, hex: string): Promise<number | null> {
  const c1 = fromHex(hex.trim().toLowerCase(), 16);
  if (!c1) return null;
  try {
    // Build the PKCS#7 padding block CBC decryption expects after c1: E(c1 XOR 0x10...).
    const pad = new Uint8Array(16).fill(16);
    const c2 = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CBC", iv: c1 }, key, pad)).subarray(0, 16);
    const both = new Uint8Array(32);
    both.set(c1, 0);
    both.set(c2, 16);
    const p = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-CBC", iv: ZERO_IV }, key, both as Bytes));
    if (p.length !== 16 || MAGIC.some((m, i) => p[i] !== m) || p[4] !== VERSION || p[5] | p[6] | p[7]) return null;
    const id = new DataView(p.buffer, p.byteOffset).getBigUint64(8);
    return id > 0n && id <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(id) : null;
  } catch {
    return null;
  }
}
