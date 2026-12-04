/**
 * Checks uploaded pictures and strips the metadata people don't mean to share.
 *
 * The file type comes from the file's first bytes, never from its name or the browser's claim.
 * Only JPEG, PNG, GIF and WebP are accepted (no SVG: it can carry scripts).
 *
 * Phone photos carry EXIF data, often with the GPS position where they were taken. It is removed
 * before anything is stored: JPEG APP1 (EXIF, XMP), APP13 (IPTC) and comments; PNG text, time and
 * eXIf chunks; WebP EXIF and XMP chunks. A JPEG's orientation is the one EXIF field kept (in a
 * new, minimal EXIF block), so phone photos don't turn sideways.
 */

export type ImageType = "image/jpeg" | "image/png" | "image/gif" | "image/webp";

export const IMAGE_EXT: Record<ImageType, string> = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp" };

export function sniffImage(b: Uint8Array): ImageType | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v)) return "image/png";
  if (b.length >= 6 && ascii(b, 0, 6).match(/^GIF8[79]a$/)) return "image/gif";
  if (b.length >= 12 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") return "image/webp";
  return null;
}

/** Returns a copy without location and other metadata, or null if the file is broken. */
export function stripMetadata(b: Uint8Array, type: ImageType): Uint8Array | null {
  switch (type) {
    case "image/jpeg":
      return stripJpeg(b);
    case "image/png":
      return stripPng(b);
    case "image/webp":
      return stripWebp(b);
    case "image/gif":
      return b; // GIF has no EXIF or location fields.
  }
}

function ascii(b: Uint8Array, at: number, n: number): string {
  return String.fromCharCode(...b.subarray(at, at + n));
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/* ---------------------------------------------------------------- JPEG */

const DROP_JPEG = new Set([0xe1, 0xed, 0xfe]); // APP1 (EXIF, XMP), APP13 (IPTC), COM

function stripJpeg(b: Uint8Array): Uint8Array | null {
  const parts: Uint8Array[] = [b.subarray(0, 2)];
  let orientation = 0;
  let i = 2;
  while (i < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    if (marker === 0xff) {
      i++; // fill byte
      continue;
    }
    if (marker === 0xd9) {
      parts.push(b.subarray(i, i + 2));
      return withOrientation(parts, orientation);
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      parts.push(b.subarray(i, i + 2));
      i += 2;
      continue;
    }
    if (i + 4 > b.length) return null;
    const len = (b[i + 2] << 8) | b[i + 3];
    if (len < 2 || i + 2 + len > b.length) return null;
    const seg = b.subarray(i, i + 2 + len);
    if (marker === 0xe1 && !orientation) orientation = exifOrientation(seg.subarray(4));
    if (!DROP_JPEG.has(marker)) parts.push(seg);
    i += 2 + len;
    if (marker === 0xda) {
      // Start of scan: the compressed picture runs to the end of the file.
      parts.push(b.subarray(i));
      return withOrientation(parts, orientation);
    }
  }
  return null;
}

/** Puts a minimal EXIF block holding only the orientation right after the SOI (and JFIF, if any). */
function withOrientation(parts: Uint8Array[], orientation: number): Uint8Array {
  if (orientation < 2 || orientation > 8) return concat(parts);
  // "Exif\0\0", then a big-endian TIFF header and one IFD with a single SHORT entry (0x0112).
  const tiff = [0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0];
  const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  const len = body.length + 2;
  const app1 = new Uint8Array([0xff, 0xe1, len >> 8, len & 0xff, ...body]);
  const at = parts.length > 1 && parts[1][1] === 0xe0 ? 2 : 1; // after APP0 (JFIF) when present
  return concat([...parts.slice(0, at), app1, ...parts.slice(at)]);
}

/** Reads the Orientation tag (1 to 8) from an APP1 payload, or 0. */
export function exifOrientation(p: Uint8Array): number {
  if (p.length < 14 || ascii(p, 0, 6) !== "Exif\0\0") return 0;
  const t = p.subarray(6);
  const le = t[0] === 0x49 && t[1] === 0x49;
  if (!le && !(t[0] === 0x4d && t[1] === 0x4d)) return 0;
  const u16 = (o: number) => (o + 2 > t.length ? -1 : le ? t[o] | (t[o + 1] << 8) : (t[o] << 8) | t[o + 1]);
  const u32 = (o: number) => (o + 4 > t.length ? -1 : le ? (t[o] | (t[o + 1] << 8) | (t[o + 2] << 16)) + t[o + 3] * 0x1000000 : t[o] * 0x1000000 + ((t[o + 1] << 16) | (t[o + 2] << 8) | t[o + 3]));
  const ifd = u32(4);
  const count = u16(ifd);
  if (ifd < 8 || count < 0) return 0;
  for (let k = 0; k < Math.min(count, 200); k++) {
    const e = ifd + 2 + k * 12;
    if (u16(e) === 0x0112) {
      const v = u16(e + 8);
      return v >= 1 && v <= 8 ? v : 0;
    }
  }
  return 0;
}

/* ---------------------------------------------------------------- PNG */

const DROP_PNG = new Set(["tEXt", "zTXt", "iTXt", "eXIf", "tIME"]);

function stripPng(b: Uint8Array): Uint8Array | null {
  const parts: Uint8Array[] = [b.subarray(0, 8)];
  let i = 8;
  while (i + 12 <= b.length) {
    const len = ((b[i] << 24) >>> 0) + ((b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]);
    const type = ascii(b, i + 4, 4);
    const end = i + 12 + len;
    if (end > b.length) return null;
    if (!DROP_PNG.has(type)) parts.push(b.subarray(i, end));
    i = end;
    if (type === "IEND") return concat(parts);
  }
  return null;
}

/* ---------------------------------------------------------------- WebP */

function stripWebp(b: Uint8Array): Uint8Array | null {
  const parts: Uint8Array[] = [];
  let i = 12;
  while (i + 8 <= b.length) {
    const type = ascii(b, i, 4);
    const len = b[i + 4] | (b[i + 5] << 8) | (b[i + 6] << 16) | (b[i + 7] * 0x1000000);
    const end = i + 8 + len + (len & 1);
    if (i + 8 + len > b.length) return null;
    if (type === "VP8X") {
      const chunk = b.slice(i, Math.min(end, b.length));
      chunk[8] &= ~(0x08 | 0x04); // clear the EXIF and XMP flags
      parts.push(chunk);
    } else if (type !== "EXIF" && type !== "XMP ") {
      parts.push(b.subarray(i, Math.min(end, b.length)));
    }
    i = end;
  }
  const body = concat(parts);
  const size = body.length + 4;
  const header = new Uint8Array([0x52, 0x49, 0x46, 0x46, size & 0xff, (size >> 8) & 0xff, (size >> 16) & 0xff, (size >>> 24) & 0xff, 0x57, 0x45, 0x42, 0x50]);
  return concat([header, body]);
}
