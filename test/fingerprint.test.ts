import { describe, expect, it } from "vitest";
import { deriveKeys } from "../server/shared/crypto.js";
import { makeFingerprint, readFingerprint } from "../server/shared/fingerprint.js";

const keys = () => deriveKeys("test-secret-".padEnd(48, "x"));

describe("photo fingerprints", () => {
  it("are the same for every upload by one account and different between accounts", async () => {
    const { fingerprint } = await keys();
    const a1 = await makeFingerprint(fingerprint, 7);
    expect(a1).toMatch(/^[0-9a-f]{32}$/);
    expect(await makeFingerprint(fingerprint, 7)).toBe(a1);
    expect(await makeFingerprint(fingerprint, 8)).not.toBe(a1);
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
