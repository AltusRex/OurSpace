import { describe, expect, it } from "vitest";
import { crc32, exifOrientation, findFingerprints, sniffImage, stripMetadata } from "../server/shared/images.js";

const bytes = (...parts: (number[] | string | Uint8Array)[]) =>
  new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : [...p])));
const has = (hay: Uint8Array, needle: string) => Buffer.from(hay).includes(Buffer.from(needle, "latin1"));

/** A JPEG-shaped file: SOI, JFIF, an EXIF block with an orientation and GPS tag, a comment, a scan, EOI. */
function jpegWithExif(orientation: number, littleEndian = true): Uint8Array {
  const u16 = (n: number) => (littleEndian ? [n & 0xff, n >> 8] : [n >> 8, n & 0xff]);
  const u32 = (n: number) => (littleEndian ? [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, n >>> 24] : [n >>> 24, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]);
  const tiff = [
    ...(littleEndian ? [0x49, 0x49] : [0x4d, 0x4d]),
    ...u16(42),
    ...u32(8),
    ...u16(2),
    ...u16(0x0112), ...u16(3), ...u32(1), ...u16(orientation), 0, 0,
    ...u16(0x8825), ...u16(4), ...u32(1), ...u32(38),
    ...u32(0),
    ...bytes("GPS 37.7749 N 122.4194 W"),
  ];
  const exif = [...bytes("Exif\0\0"), ...tiff];
  const app1 = [0xff, 0xe1, (exif.length + 2) >> 8, (exif.length + 2) & 0xff, ...exif];
  const jfif = [0xff, 0xe0, 0, 16, ...bytes("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0];
  const com = [0xff, 0xfe, 0, 10, ...bytes("my house")];
  const xmp = [0xff, 0xe1, 0, 21, ...bytes("http://ns.adobe/xmp")];
  const dqt = [0xff, 0xdb, 0, 4, 0, 1];
  const sos = [0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0];
  return bytes([0xff, 0xd8], jfif, app1, xmp, com, dqt, sos, [0x12, 0x34, 0xff, 0x00, 0x56], [0xff, 0xd9]);
}

describe("sniffing picture types", () => {
  it("reads the type from the bytes", () => {
    expect(sniffImage(jpegWithExif(1))).toBe("image/jpeg");
    expect(sniffImage(bytes([0x89], "PNG\r\n\x1a\n"))).toBe("image/png");
    expect(sniffImage(bytes("GIF89a......"))).toBe("image/gif");
    expect(sniffImage(bytes("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
  });
  it.each([
    ["SVG", '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
    ["HTML", "<!doctype html><script>alert(1)</script>"],
    ["a PDF", "%PDF-1.7"],
    ["empty", ""],
  ])("refuses %s", (_name, text) => {
    expect(sniffImage(bytes(text))).toBeNull();
  });
});

describe("stripping JPEG metadata", () => {
  it("removes EXIF (with GPS), XMP and comments but keeps the picture data", () => {
    const out = stripMetadata(jpegWithExif(1), "image/jpeg")!;
    expect(has(out, "GPS")).toBe(false);
    expect(has(out, "xmp")).toBe(false);
    expect(has(out, "my house")).toBe(false);
    expect(has(out, "Exif")).toBe(false);
    expect(has(out, "JFIF")).toBe(true);
    expect([...out.slice(-7)]).toEqual([0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd9]);
  });

  it.each([true, false])("keeps a rotated photo's orientation (little-endian %s) in a minimal EXIF block", (le) => {
    const src = jpegWithExif(6, le);
    const out = stripMetadata(src, "image/jpeg")!;
    expect(has(out, "GPS")).toBe(false);
    expect(has(out, "Exif")).toBe(true);
    // The new block sits right after JFIF and says orientation 6, and nothing else.
    const at = Buffer.from(out).indexOf(Buffer.from("Exif\0\0", "latin1"));
    expect(exifOrientation(out.subarray(at, at + 32))).toBe(6);
    expect(out.length).toBeLessThan(src.length);
  });

  it("refuses broken files", () => {
    const src = jpegWithExif(1);
    expect(stripMetadata(src.subarray(0, 30), "image/jpeg")).toBeNull();
    const bad = src.slice();
    bad[2] = 0x00; // not a marker where one must be
    expect(stripMetadata(bad, "image/jpeg")).toBeNull();
  });
});

describe("stripping PNG and WebP metadata", () => {
  const chunk = (type: string, data: number[] | string) => {
    const d = typeof data === "string" ? [...bytes(data)] : data;
    return [(d.length >>> 24) & 0xff, (d.length >> 16) & 0xff, (d.length >> 8) & 0xff, d.length & 0xff, ...bytes(type), ...d, 0, 0, 0, 0];
  };
  it("drops PNG text, time and eXIf chunks", () => {
    const png = bytes([0x89], "PNG\r\n\x1a\n", chunk("IHDR", new Array(13).fill(0)), chunk("tEXt", "Location\0home"), chunk("eXIf", "GPS"), chunk("IDAT", [1, 2, 3]), chunk("IEND", []));
    const out = stripMetadata(png, "image/png")!;
    expect(has(out, "Location")).toBe(false);
    expect(has(out, "GPS")).toBe(false);
    expect(has(out, "IHDR") && has(out, "IDAT") && has(out, "IEND")).toBe(true);
    expect(stripMetadata(png.subarray(0, png.length - 12), "image/png")).toBeNull(); // no IEND
  });

  it("drops WebP EXIF and XMP chunks, clears their flags and fixes the size", () => {
    const wchunk = (type: string, d: number[]) => [...bytes(type), d.length & 0xff, (d.length >> 8) & 0xff, 0, 0, ...d, ...(d.length & 1 ? [0] : [])];
    const body = [...wchunk("VP8X", [0x0c, 0, 0, 0, 0, 0, 0, 0, 0, 0]), ...wchunk("EXIF", [...bytes("GPS here")]), ...wchunk("XMP ", [...bytes("xmp!!")]), ...wchunk("VP8L", [1, 2, 3, 4])];
    const size = body.length + 4;
    const webp = bytes("RIFF", [size & 0xff, size >> 8, 0, 0], "WEBP", body);
    const out = stripMetadata(webp, "image/webp")!;
    expect(has(out, "GPS")).toBe(false);
    expect(has(out, "xmp!!")).toBe(false);
    expect(out[20] & 0x0c).toBe(0);
    expect(out[4] | (out[5] << 8)).toBe(out.length - 8);
  });
});

describe("fingerprints in files", () => {
  const FP = "0123456789abcdef0123456789abcdef";
  const OTHER = "fedcba9876543210fedcba9876543210";

  it("JPEG: carries the fingerprint and keeps the orientation, with the old EXIF gone", () => {
    const out = stripMetadata(jpegWithExif(6), "image/jpeg", FP)!;
    expect(has(out, "GPS")).toBe(false);
    expect(has(out, "OurSpace fingerprint")).toBe(true);
    expect(findFingerprints(out, "image/jpeg")).toEqual([FP]);
    const at = Buffer.from(out).indexOf(Buffer.from("Exif\0\0", "latin1"));
    expect(exifOrientation(out.subarray(at, at + 200))).toBe(6);
    // Cleaning it again with another fingerprint replaces, never stacks.
    expect(findFingerprints(stripMetadata(out, "image/jpeg", OTHER)!, "image/jpeg")).toEqual([OTHER]);
  });

  it("PNG: an eXIf chunk with a valid CRC, right after IHDR", () => {
    const chunk = (type: string, d: number[]) => [(d.length >>> 24) & 0xff, (d.length >> 16) & 0xff, (d.length >> 8) & 0xff, d.length & 0xff, ...bytes(type), ...d, 0, 0, 0, 0];
    const png = bytes([0x89], "PNG\r\n\x1a\n", chunk("IHDR", new Array(13).fill(0)), chunk("IDAT", [1, 2, 3]), chunk("IEND", []));
    const out = stripMetadata(png, "image/png", FP)!;
    expect(findFingerprints(out, "image/png")).toEqual([FP]);
    const at = 8 + 12 + 13; // after the signature and IHDR
    expect(String.fromCharCode(...out.subarray(at + 4, at + 8))).toBe("eXIf");
    const len = (out[at] << 24) | (out[at + 1] << 16) | (out[at + 2] << 8) | out[at + 3];
    const crc = Buffer.from(out.subarray(at + 8 + len, at + 12 + len)).readUInt32BE(0);
    expect(crc).toBe(crc32(out.subarray(at + 4, at + 8 + len)));
  });

  it("WebP: turns a simple lossless file into the extended format with an EXIF chunk", () => {
    // VP8L header: signature 0x2f, then 14-bit width-1 (99), 14-bit height-1 (49), alpha bit set.
    const bits = 99 | (49 << 14) | (1 << 28);
    const vp8l = [0x2f, bits & 0xff, (bits >> 8) & 0xff, (bits >> 16) & 0xff, bits >>> 24, 0, 0, 0];
    const body = [...bytes("VP8L"), vp8l.length, 0, 0, 0, ...vp8l];
    const webp = bytes("RIFF", [body.length + 4, 0, 0, 0], "WEBP", body);
    const out = stripMetadata(webp, "image/webp", FP)!;
    expect(String.fromCharCode(...out.subarray(12, 16))).toBe("VP8X");
    expect(out[20] & 0x08).toBe(0x08); // EXIF flag
    expect(out[20] & 0x10).toBe(0x10); // alpha flag carried over
    expect(out[24] | (out[25] << 8)).toBe(99);
    expect(out[27] | (out[28] << 8)).toBe(49);
    expect(out[4] | (out[5] << 8)).toBe(out.length - 8);
    expect(findFingerprints(out, "image/webp")).toEqual([FP]);
  });

  it("GIF: drops comments and XMP, and adds the fingerprint as a comment", () => {
    const gif = bytes(
      "GIF89a",
      [1, 0, 1, 0, 0x80, 0, 0], // 1x1, global color table of 2 colors
      [0, 0, 0, 255, 255, 255],
      [0x21, 0xfe, 8], "home: 42", [0],
      [0x21, 0xff, 11], "XMP DataXMP", [4], "gps!", [0],
      [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x4c, 0x01, 0],
      [0x3b],
    );
    const out = stripMetadata(gif, "image/gif", FP)!;
    expect(has(out, "home: 42")).toBe(false);
    expect(has(out, "gps!")).toBe(false);
    expect(findFingerprints(out, "image/gif")).toEqual([FP]);
    expect(out[out.length - 1]).toBe(0x3b);
    expect(stripMetadata(gif.subarray(0, gif.length - 6), "image/gif")).toBeNull();
  });
});

/** Metadata the original denylist let through: kept here so new kinds are caught too. */
describe("metadata attack corpus (allowlist stripping)", () => {
  const chunk = (type: string, data: number[] | string) => {
    const d = typeof data === "string" ? [...bytes(data)] : data;
    return [(d.length >>> 24) & 0xff, (d.length >> 16) & 0xff, (d.length >> 8) & 0xff, d.length & 0xff, ...bytes(type), ...d, 0, 0, 0, 0];
  };
  const seg = (marker: number, payload: number[] | string) => {
    const d = typeof payload === "string" ? [...bytes(payload)] : payload;
    return [0xff, marker, (d.length + 2) >> 8, (d.length + 2) & 0xff, ...d];
  };
  const sos = [0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0];

  it("JPEG: drops C2PA (APP11), MPF, maker APP segments and anything after the end marker", () => {
    const icc = seg(0xe2, "ICC_PROFILE\0\x01\x01colorprofile");
    const jpeg = bytes(
      [0xff, 0xd8],
      seg(0xe0, "JFIF\0\x01\x01\0\0\x01\0\x01\0\0"),
      seg(0xeb, "JP\0\0jumbc2pa author=Jane Doe"),
      seg(0xe2, "MPF\0 secret thumbnail"),
      icc,
      seg(0xe3, "Kodak meta serial 1234"),
      seg(0xec, "Ducky camera owner"),
      seg(0xee, "Adobe\0\x64\0\0\0\0\x01"),
      [0xff, 0xdb, 0, 4, 0, 1],
      sos, [0x12, 0xff, 0x00, 0xff, 0xd0, 0x34], [0xff, 0xd9],
      "MotionPhoto_Data ftypmp42 GPS 37.77N video bytes",
    );
    const out = stripMetadata(jpeg, "image/jpeg")!;
    for (const leak of ["c2pa", "Jane", "MPF", "Kodak", "Ducky", "MotionPhoto", "GPS"]) expect(has(out, leak)).toBe(false);
    expect(has(out, "ICC_PROFILE") && has(out, "Adobe") && has(out, "JFIF")).toBe(true);
    expect([...out.slice(-8)]).toEqual([0x12, 0xff, 0x00, 0xff, 0xd0, 0x34, 0xff, 0xd9]);
  });

  it("JPEG: keeps every scan of a progressive picture", () => {
    const dht = [0xff, 0xc4, 0, 4, 0, 0];
    const jpeg = bytes([0xff, 0xd8], [0xff, 0xdb, 0, 4, 0, 1], sos, [1, 2, 3], dht, sos, [4, 5, 6], [0xff, 0xd9], "trailer");
    const out = stripMetadata(jpeg, "image/jpeg")!;
    expect([...out]).toEqual([...jpeg.subarray(0, jpeg.length - "trailer".length)]);
  });

  it("JPEG: a scan with no end marker is refused", () => {
    expect(stripMetadata(bytes([0xff, 0xd8], sos, [1, 2, 3]), "image/jpeg")).toBeNull();
  });

  it("PNG: drops C2PA (caBX), private and unknown chunks and keeps color and animation chunks", () => {
    const png = bytes(
      [0x89], "PNG\r\n\x1a\n",
      chunk("IHDR", new Array(13).fill(0)),
      chunk("caBX", "jumbc2pa author=Jane Doe"),
      chunk("iCCP", "profile\0\0zz"),
      chunk("prVt", "private owner data"),
      chunk("vpAg", "virtual page"),
      chunk("iDOT", "apple"),
      chunk("acTL", [0, 0, 0, 1, 0, 0, 0, 0]),
      chunk("IDAT", [1, 2, 3]),
      chunk("IEND", []),
      "after IEND: GPS",
    );
    const out = stripMetadata(png, "image/png")!;
    for (const leak of ["c2pa", "Jane", "private", "virtual", "apple", "after IEND"]) expect(has(out, leak)).toBe(false);
    expect(has(out, "iCCP") && has(out, "acTL") && has(out, "IDAT")).toBe(true);
  });

  it("WebP: drops C2PA and unknown chunks", () => {
    const wchunk = (type: string, d: number[]) => [...bytes(type), d.length & 0xff, (d.length >> 8) & 0xff, 0, 0, ...d, ...(d.length & 1 ? [0] : [])];
    const body = [...wchunk("VP8X", [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), ...wchunk("C2PA", [...bytes("author=Jane")]), ...wchunk("ICCP", [1, 2]), ...wchunk("ownr", [...bytes("owner data")]), ...wchunk("VP8L", [1, 2, 3, 4])];
    const size = body.length + 4;
    const out = stripMetadata(bytes("RIFF", [size & 0xff, size >> 8, 0, 0], "WEBP", body), "image/webp")!;
    expect(has(out, "Jane")).toBe(false);
    expect(has(out, "owner")).toBe(false);
    expect(has(out, "ICCP") && has(out, "VP8L")).toBe(true);
  });

  it("GIF: keeps frame timing and the loop setting, drops other application blocks", () => {
    const app = (id: string, data: string) => [0x21, 0xff, 11, ...bytes(id), data.length, ...bytes(data), 0];
    const gif = bytes("GIF89a", [1, 0, 1, 0, 0, 0, 0], app("NETSCAPE2.0", "\x01\0\0"), app("ICCRGBG1012", "icc"), app("MGKIPTC0000", "owner Jane"), [0x21, 0xf9, 4, 0, 10, 0, 0, 0], [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 0x01, 0], [0x3b]);
    const out = stripMetadata(gif, "image/gif")!;
    expect(has(out, "Jane")).toBe(false);
    expect(has(out, "NETSCAPE2.0")).toBe(true);
    expect(Buffer.from(out).includes(Buffer.from([0x21, 0xf9]))).toBe(true);
  });
});
