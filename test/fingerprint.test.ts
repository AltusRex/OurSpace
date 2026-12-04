import { describe, expect, it } from "vitest";
import { deriveKeys } from "../server/shared/crypto.js";
import { makeFingerprint, readFingerprint } from "../server/shared/fingerprint.js";

const keys = () => deriveKeys("test-secret-".padEnd(48, "x"));

describe("photo fingerprints", () => {
  it("are different for every photo, yet all name the same account", async () => {
    const { fingerprint } = await keys();
    const tags = await Promise.all(Array.from({ length: 20 }, () => makeFingerprint(fingerprint, 7)));
    for (const t of tags) expect(t).toMatch(/^[0-9a-f]{32}$/);
    expect(new Set(tags).size).toBe(20);
    for (const t of tags) expect(await readFingerprint(fingerprint, t)).toBe(7);
    expect(await readFingerprint(fingerprint, await makeFingerprint(fingerprint, 8))).toBe(8);
  });

  it("carry account ids up to 48 bits", async () => {
    const { fingerprint } = await keys();
    const big = 2 ** 48 - 1;
    expect(await readFingerprint(fingerprint, await makeFingerprint(fingerprint, big))).toBe(big);
    expect(await readFingerprint(fingerprint, await makeFingerprint(fingerprint, 2 ** 32 + 5))).toBe(2 ** 32 + 5);
    await expect(makeFingerprint(fingerprint, 0)).rejects.toThrow();
    await expect(makeFingerprint(fingerprint, 2 ** 48)).rejects.toThrow();
  });

  it("only the server can read them back", async () => {
    const { fingerprint } = await keys();
    const fp = await makeFingerprint(fingerprint, 123456);
    expect(await readFingerprint(fingerprint, fp)).toBe(123456);
    expect(await readFingerprint(fingerprint, fp.toUpperCase())).toBe(123456);
    const other = await deriveKeys("another-secret-".padEnd(48, "y"));
    expect(await readFingerprint(other.fingerprint, fp)).toBeNull();
  });

  it("refuse made-up or edited fingerprints", async () => {
    const { fingerprint } = await keys();
    const fp = await makeFingerprint(fingerprint, 42);
    const edited = (fp[0] === "0" ? "1" : "0") + fp.slice(1);
    expect(await readFingerprint(fingerprint, edited)).toBeNull();
    expect(await readFingerprint(fingerprint, "0".repeat(32))).toBeNull();
    expect(await readFingerprint(fingerprint, "not hex at all, not hex at all!!")).toBeNull();
    expect(await readFingerprint(fingerprint, fp.slice(2))).toBeNull();
  });
});
