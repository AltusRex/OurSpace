import { describe, expect, it } from "vitest";
import { exifOrientation, sniffImage, stripMetadata } from "../server/shared/images.js";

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
