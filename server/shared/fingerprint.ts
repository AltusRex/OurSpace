/**
 * Photo fingerprints: a 128-bit tag written into every uploaded photo that names the account
 * which first put it on OurSpace, readable only by the server.
 *
 * The tag is one AES-256 block (keyed from AUTH_SECRET) over a fixed layout:
 *
 *   "OSF" | version 2 | 6 random bytes | user id (48-bit, big-endian)
 *
 * - Every photo gets its own tag (the random bytes), so two photos can't be linked to one
 *   account by comparing tags. Admins can still read the account out of any of them.
 * - Without the key it's 16 random-looking bytes: nobody can tell which account it names.
 * - It proves itself: a tag only counts when it decrypts to the "OSF" + version layout, which a
 *   made-up or edited tag does with odds of 1 in 2^32, and the server also keeps every tag it
 *   minted in the photos table. A real tag in an uploaded file is kept as it is, so a photo saved
 *   and re-uploaded by someone else still names its first uploader.
 *
 * Single-block AES is used like ECB through WebCrypto's AES-CBC with a zero IV (only the first
 * output block is kept). That's safe here because each plaintext is one block that already
 * carries 48 random bits.
 */
import type { Bytes } from "./crypto.js";
import { fromHex, toHex } from "./crypto.js";

const MAGIC = [0x4f, 0x53, 0x46]; // "OSF"
const VERSION = 2;
const MAX_ID = 2 ** 48 - 1;
const ZERO_IV = new Uint8Array(16);

export async function makeFingerprint(key: CryptoKey, userId: number): Promise<string> {
  if (!Number.isSafeInteger(userId) || userId < 1 || userId > MAX_ID) throw new Error("bad user id");
  const block = new Uint8Array(16);
  block.set(MAGIC, 0);
  block[3] = VERSION;
  crypto.getRandomValues(block.subarray(4, 10));
  const view = new DataView(block.buffer);
  view.setUint16(10, Math.floor(userId / 2 ** 32));
  view.setUint32(12, userId >>> 0);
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
    if (p.length !== 16 || MAGIC.some((m, i) => p[i] !== m) || p[3] !== VERSION) return null;
    const view = new DataView(p.buffer, p.byteOffset);
    const id = view.getUint16(10) * 2 ** 32 + view.getUint32(12);
    return id > 0 ? id : null;
  } catch {
    return null;
  }
}
