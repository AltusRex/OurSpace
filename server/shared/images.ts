/**
 * Checks uploaded pictures and strips the metadata people don't mean to share.
 *
 * The file type comes from the file's first bytes, never from its name or the browser's claim.
 * Only JPEG, PNG, GIF and WebP are accepted (no SVG: it can carry scripts).
 *
 * Phone photos carry EXIF data, often with the GPS position where they were taken, and edited
 * pictures can carry XMP, IPTC or C2PA "content credentials" naming the author, device and edit
 * history. Only what is needed to draw the picture is kept (an allowlist, so new kinds of metadata
 * are dropped too): JPEG JFIF, ICC and Adobe segments plus the image data, nothing after the end
 * marker (no appended motion-photo videos or extra pictures); PNG drawing and color chunks; WebP
 * image, alpha, animation and ICC chunks; GIF images, frame timing and the loop setting. A JPEG's
 * orientation is the one EXIF field kept (in a new, minimal EXIF block), so phone photos don't
 * turn sideways.
 *
 * When given a fingerprint (server/shared/fingerprint.ts), the cleaned file carries it in that
 * new EXIF block (ImageUniqueID, with Software "OurSpace fingerprint"), or in a GIF comment.
 * `findFingerprints` reads candidates back out of an uploaded file before it's cleaned.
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

/**
 * Returns a copy without location and other metadata, or null if the file is broken. With a
 * fingerprint (32 hex characters), the copy carries it.
 */
export function stripMetadata(b: Uint8Array, type: ImageType, fingerprint?: string): Uint8Array | null {
  if (fingerprint !== undefined && !/^[0-9a-f]{32}$/.test(fingerprint)) throw new Error("fingerprint must be 32 lowercase hex characters");
  switch (type) {
    case "image/jpeg":
      return stripJpeg(b, fingerprint);
    case "image/png":
      return stripPng(b, fingerprint);
    case "image/webp":
      return stripWebp(b, fingerprint);
    case "image/gif":
      return stripGif(b, fingerprint);
  }
}

/** Fingerprints an uploaded file claims to carry (unverified; check each with readFingerprint). */
export function findFingerprints(b: Uint8Array, type: ImageType): string[] {
  const found: string[] = [];
  const fromTiff = (t: Uint8Array) => {
    const id = exifImageUniqueId(t);
    if (id) found.push(id);
  };
  try {
    if (type === "image/jpeg") {
      let i = 2;
      while (i + 4 <= b.length && b[i] === 0xff && b[i + 1] !== 0xda && b[i + 1] !== 0xd9) {
        const len = (b[i + 2] << 8) | b[i + 3];
        if (b[i + 1] === 0xe1 && ascii(b, i + 4, 6) === "Exif\0\0") fromTiff(b.subarray(i + 10, i + 2 + len));
        i += 2 + len;
      }
    } else if (type === "image/png") {
      for (let i = 8; i + 12 <= b.length; ) {
        const len = ((b[i] << 24) >>> 0) + ((b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]);
        if (ascii(b, i + 4, 4) === "eXIf") fromTiff(b.subarray(i + 8, i + 8 + len));
        i += 12 + len;
      }
    } else if (type === "image/webp") {
      for (let i = 12; i + 8 <= b.length; ) {
        const len = b[i + 4] | (b[i + 5] << 8) | (b[i + 6] << 16) | (b[i + 7] * 0x1000000);
        if (ascii(b, i, 4) === "EXIF") {
          const d = b.subarray(i + 8, i + 8 + len);
          fromTiff(ascii(d, 0, 6) === "Exif\0\0" ? d.subarray(6) : d);
        }
        i += 8 + len + (len & 1);
      }
    } else {
      const text = ascii(b, 0, b.length);
      for (const m of text.matchAll(/OurSpace fingerprint ([0-9a-f]{32})/g)) found.push(m[1]);
    }
  } catch {
    // A malformed file just has no fingerprint.
  }
  return found;
}

function ascii(b: Uint8Array, at: number, n: number): string {
  let s = "";
  for (const x of b.subarray(at, at + n)) s += String.fromCharCode(x);
  return s;
}

/* ---------------------------------------------------------------- EXIF */

const SOFTWARE = "OurSpace fingerprint";

/**
 * A minimal big-endian TIFF/EXIF block: IFD0 with Orientation (when 2 to 8) and, given a
 * fingerprint, Software "OurSpace fingerprint" plus an Exif IFD holding ImageUniqueID.
 */
export function buildExif(orientation: number, fingerprint?: string): Uint8Array {
  const entries: [tag: number, type: number, count: number, value: number[] | number][] = [];
  if (orientation >= 2 && orientation <= 8) entries.push([0x0112, 3, 1, [0, orientation, 0, 0]]);
  if (!fingerprint) {
    if (!entries.length) return new Uint8Array();
  } else {
    entries.push([0x0131, 2, SOFTWARE.length + 1, -1]); // offset filled below
    entries.push([0x8769, 4, 1, -2]);
  }
  const ifd0Size = 2 + entries.length * 12 + 4;
  const softwareAt = 8 + ifd0Size;
  const exifIfdAt = softwareAt + SOFTWARE.length + 1 + ((SOFTWARE.length + 1) & 1);
  const uniqueAt = exifIfdAt + 2 + 12 + 4;
  const out: number[] = [0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8];
  const u16 = (n: number) => [(n >> 8) & 0xff, n & 0xff];
  const u32 = (n: number) => [(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
  out.push(...u16(entries.length));
  for (const [tag, type, count, value] of entries) {
    out.push(...u16(tag), ...u16(type), ...u32(count), ...(value === -1 ? u32(softwareAt) : value === -2 ? u32(exifIfdAt) : (value as number[])));
  }
  out.push(...u32(0));
  if (fingerprint) {
    out.push(...[...SOFTWARE].map((c) => c.charCodeAt(0)), 0);
    if ((SOFTWARE.length + 1) & 1) out.push(0);
    out.push(...u16(1), ...u16(0xa420), ...u16(2), ...u32(33), ...u32(uniqueAt), ...u32(0));
    out.push(...[...fingerprint].map((c) => c.charCodeAt(0)), 0);
  }
  return new Uint8Array(out);
}

/** Reads one IFD of a TIFF block: tag -> [type, count, offset of the value field]. */
function readIfd(t: Uint8Array, le: boolean, at: number): Map<number, [number, number, number]> {
  const u16 = (o: number) => (le ? t[o] | (t[o + 1] << 8) : (t[o] << 8) | t[o + 1]);
  const u32 = (o: number) => (le ? (t[o] | (t[o + 1] << 8) | (t[o + 2] << 16)) + t[o + 3] * 0x1000000 : t[o] * 0x1000000 + ((t[o + 1] << 16) | (t[o + 2] << 8) | t[o + 3]));
  const out = new Map<number, [number, number, number]>();
  if (at < 8 || at + 2 > t.length) return out;
  const count = u16(at);
  for (let k = 0; k < Math.min(count, 200); k++) {
    const e = at + 2 + k * 12;
    if (e + 12 > t.length) break;
    out.set(u16(e), [u16(e + 2), u32(e + 4), e + 8]);
  }
  return out;
}

function tiffReader(t: Uint8Array) {
  if (t.length < 8) return null;
  const le = t[0] === 0x49 && t[1] === 0x49;
  if (!le && !(t[0] === 0x4d && t[1] === 0x4d)) return null;
  const u16 = (o: number) => (o + 2 > t.length ? -1 : le ? t[o] | (t[o + 1] << 8) : (t[o] << 8) | t[o + 1]);
  const u32 = (o: number) => (o + 4 > t.length ? -1 : le ? (t[o] | (t[o + 1] << 8) | (t[o + 2] << 16)) + t[o + 3] * 0x1000000 : t[o] * 0x1000000 + ((t[o + 1] << 16) | (t[o + 2] << 8) | t[o + 3]));
  return { le, u16, u32, ifd0: readIfd(t, le, u32(4)) };
}

/** The 32-hex-character ImageUniqueID of a TIFF/EXIF block, if it has one. */
export function exifImageUniqueId(t: Uint8Array): string | null {
  const r = tiffReader(t);
  const ptr = r?.ifd0.get(0x8769);
  if (!r || !ptr) return null;
  const sub = readIfd(t, r.le, r.u32(ptr[2]));
  const id = sub.get(0xa420);
  if (!id || id[0] !== 2 || id[1] < 32) return null;
  const at = r.u32(id[2]);
  const text = ascii(t, at, 32).toLowerCase();
  return /^[0-9a-f]{32}$/.test(text) ? text : null;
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

/** Application segments kept: APP0 (JFIF), APP2 only when it is an ICC profile, APP14 (Adobe color). */
function keepJpegSegment(marker: number, seg: Uint8Array): boolean {
  if (marker === 0xfe) return false; // COM
  if (marker < 0xe0 || marker > 0xef) return true; // tables, frame and scan headers
  if (marker === 0xe0 || marker === 0xee) return true;
  return marker === 0xe2 && ascii(seg, 4, 12) === "ICC_PROFILE\0";
}

function stripJpeg(b: Uint8Array, fingerprint?: string): Uint8Array | null {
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
      return withExif(parts, orientation, fingerprint);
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
    if (keepJpegSegment(marker, seg)) parts.push(seg);
    i += 2 + len;
    if (marker === 0xda) {
      // Start of scan: compressed data runs to the next real marker (0xFF not followed by a
      // stuffed 0x00, a restart marker or fill). Progressive files have more segments and scans
      // after it; anything after the end marker (appended videos, extra pictures) is dropped.
      const start = i;
      while (i + 1 < b.length && !(b[i] === 0xff && b[i + 1] !== 0x00 && b[i + 1] !== 0xff && (b[i + 1] < 0xd0 || b[i + 1] > 0xd7))) i++;
      if (i + 1 >= b.length) return null;
      parts.push(b.subarray(start, i));
    }
  }
  return null;
}

/** Puts a minimal EXIF block (orientation, fingerprint) right after the SOI (and JFIF, if any). */
function withExif(parts: Uint8Array[], orientation: number, fingerprint?: string): Uint8Array {
  const tiff = buildExif(orientation, fingerprint);
  if (!tiff.length) return concat(parts);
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

/** Chunks needed to draw the picture (including color and APNG animation); all else is dropped. */
const KEEP_PNG = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "sBIT", "bKGD", "pHYs", "cICP", "mDCV", "cLLI", "acTL", "fcTL", "fdAT"]);

function stripPng(b: Uint8Array, fingerprint?: string): Uint8Array | null {
  const parts: Uint8Array[] = [b.subarray(0, 8)];
  let first = true;
  let i = 8;
  while (i + 12 <= b.length) {
    const len = ((b[i] << 24) >>> 0) + ((b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]);
    const type = ascii(b, i + 4, 4);
    const end = i + 12 + len;
    if (end > b.length) return null;
    if (KEEP_PNG.has(type)) parts.push(b.subarray(i, end));
    // The fingerprint goes in an eXIf chunk right after IHDR (it must come before the image data).
    if (first && fingerprint) parts.push(pngChunk("eXIf", buildExif(0, fingerprint)));
    first = false;
    i = end;
    if (type === "IEND") return concat(parts);
  }
  return null;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (const x of b) c = CRC_TABLE[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const typed = concat([new Uint8Array([...type].map((c) => c.charCodeAt(0))), data]);
  const crc = crc32(typed);
  const n = data.length;
  return concat([new Uint8Array([(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]), typed, new Uint8Array([crc >>> 24, (crc >> 16) & 0xff, (crc >> 8) & 0xff, crc & 0xff])]);
}

/* ---------------------------------------------------------------- WebP */

/** Image, alpha, animation and color chunks; EXIF, XMP, C2PA and anything unknown are dropped. */
const KEEP_WEBP = new Set(["VP8 ", "VP8L", "ALPH", "ANIM", "ANMF", "ICCP"]);

function stripWebp(b: Uint8Array, fingerprint?: string): Uint8Array | null {
  const parts: Uint8Array[] = [];
  let vp8x: Uint8Array | null = null;
  let image: { type: string; data: Uint8Array } | null = null;
  let i = 12;
  while (i + 8 <= b.length) {
    const type = ascii(b, i, 4);
    const len = b[i + 4] | (b[i + 5] << 8) | (b[i + 6] << 16) | (b[i + 7] * 0x1000000);
    const end = i + 8 + len + (len & 1);
    if (i + 8 + len > b.length) return null;
    if (type === "VP8X") {
      const chunk = b.slice(i, Math.min(end, b.length));
      chunk[8] &= ~(0x08 | 0x04); // clear the EXIF and XMP flags
      vp8x = chunk;
      parts.push(chunk);
    } else if (KEEP_WEBP.has(type)) {
      if (!image && (type === "VP8 " || type === "VP8L")) image = { type, data: b.subarray(i + 8, i + 8 + len) };
      parts.push(b.subarray(i, Math.min(end, b.length)));
    }
    i = end;
  }
  if (fingerprint) {
    // EXIF needs the extended format: a VP8X header with the EXIF flag, and the chunk after the image.
    if (!vp8x) {
      const size = image && webpSize(image.type, image.data);
      if (size) {
        vp8x = new Uint8Array(18);
        vp8x.set([0x56, 0x50, 0x38, 0x58, 10, 0, 0, 0]);
        vp8x[8] = size.alpha ? 0x10 : 0;
        const w = size.width - 1;
        const h = size.height - 1;
        vp8x.set([w & 0xff, (w >> 8) & 0xff, (w >> 16) & 0xff, h & 0xff, (h >> 8) & 0xff, (h >> 16) & 0xff], 12);
        parts.unshift(vp8x);
      }
    }
    if (vp8x) {
      vp8x[8] |= 0x08;
      const tiff = buildExif(0, fingerprint);
      const n = tiff.length;
      parts.push(concat([new Uint8Array([0x45, 0x58, 0x49, 0x46, n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, n >>> 24]), tiff, new Uint8Array(n & 1)]));
    }
  }
  const body = concat(parts);
  const size = body.length + 4;
  const header = new Uint8Array([0x52, 0x49, 0x46, 0x46, size & 0xff, (size >> 8) & 0xff, (size >> 16) & 0xff, (size >>> 24) & 0xff, 0x57, 0x45, 0x42, 0x50]);
  return concat([header, body]);
}

/** Canvas size from a simple WebP's VP8 (lossy) or VP8L (lossless) data. */
function webpSize(type: string, d: Uint8Array): { width: number; height: number; alpha: boolean } | null {
  if (type === "VP8L" && d.length >= 5 && d[0] === 0x2f) {
    const bits = d[1] | (d[2] << 8) | (d[3] << 16) | (d[4] * 0x1000000);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1, alpha: ((bits >>> 28) & 1) === 1 };
  }
  if (type === "VP8 " && d.length >= 10 && d[3] === 0x9d && d[4] === 0x01 && d[5] === 0x2a) {
    return { width: (d[6] | (d[7] << 8)) & 0x3fff, height: (d[8] | (d[9] << 8)) & 0x3fff, alpha: false };
  }
  return null;
}

/* ---------------------------------------------------------------- GIF */

/**
 * GIF has no EXIF, but it can carry comments, XMP and other application blocks. They are dropped; a fingerprint goes in a
 * new comment right after the header. Returns null for a file that doesn't parse as a GIF.
 */
function stripGif(b: Uint8Array, fingerprint?: string): Uint8Array | null {
  if (b.length < 13) return null;
  const gct = b[10] & 0x80 ? 3 * (1 << ((b[10] & 7) + 1)) : 0;
  let i = 13 + gct;
  if (i > b.length) return null;
  const parts: Uint8Array[] = [b.subarray(0, i)];
  if (fingerprint) {
    const text = [...`OurSpace fingerprint ${fingerprint}`].map((c) => c.charCodeAt(0));
    parts.push(new Uint8Array([0x21, 0xfe, text.length, ...text, 0]));
  }
  const subBlocks = (at: number): number => {
    while (at < b.length && b[at] !== 0) at += b[at] + 1;
    return at < b.length ? at + 1 : -1;
  };
  while (i < b.length) {
    const start = i;
    if (b[i] === 0x3b) {
      parts.push(b.subarray(i, i + 1));
      return concat(parts);
    }
    if (b[i] === 0x21) {
      const label = b[i + 1];
      const end = subBlocks(i + 2);
      if (end < 0) return null;
      // Keep frame timing (0xF9), plain text (0x01) and the loop setting; drop comments, XMP and
      // every other application block.
      const app = label === 0xff ? ascii(b, i + 3, 11) : "";
      if (label === 0xf9 || label === 0x01 || app === "NETSCAPE2.0" || app === "ANIMEXTS1.0") parts.push(b.subarray(start, end));
      i = end;
    } else if (b[i] === 0x2c) {
      if (i + 10 > b.length) return null;
      const lct = b[i + 9] & 0x80 ? 3 * (1 << ((b[i + 9] & 7) + 1)) : 0;
      const end = subBlocks(i + 10 + lct + 1);
      if (end < 0) return null;
      parts.push(b.subarray(start, end));
      i = end;
    } else {
      return null;
    }
  }
  return null;
}
