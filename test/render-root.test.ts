import { describe, expect, it } from "vitest";
import { BASE_CSS } from "../src/render.js";

describe("profile root", () => {
  it("clips vertical spill so the page ends with the profile's own background", () => {
    const root = /\.sc-root\{[^}]*\}/.exec(BASE_CSS)![0];
    expect(root).toContain("overflow-y:clip");
    // Only the vertical axis: wide content keeps its sideways scroll.
    expect(root).not.toMatch(/overflow(-x)?:(hidden|clip)/);
  });
});
