/** UX audit batch 3: the editor's box outline names and the script examples. */
import { describe, expect, it } from "vitest";
import { boxLabel } from "../playground/editor.js";
import { SNIPPETS } from "../playground/script-tab.js";
import { checkSyntax } from "../src/script/engine.js";

describe("box outline names", () => {
  it("uses the title, without {name}", () => {
    expect(boxLabel({ id: "a", type: "box", title: "{name}'s Profile Song" })).toBe("Profile Song");
    expect(boxLabel({ id: "a", type: "box", title: "note to self" })).toBe("note to self");
  });
  it("falls back to the first words of the box's text, tags and entities removed", () => {
    expect(boxLabel({ id: "a", type: "box", props: { html: "<p>buy more <b>sharpies</b>&nbsp;today</p>" } })).toBe("buy more sharpies today");
    expect(boxLabel({ id: "a", type: "box", props: { html: "<p>" + "x".repeat(50) + "</p>" } })).toMatch(/^x{30}…$/);
  });
  it("skips links and media, and gives nothing when there's no text", () => {
    expect(boxLabel({ id: "a", type: "image", props: { src: "media:stars", alt: "" } })).toBe("");
    expect(boxLabel({ id: "a", type: "box", props: { url: "https://example.org" } })).toBe("");
  });
});

describe("script examples", () => {
  it.each(SNIPPETS.map((s) => [s.label, s.code] as const))("%s is valid Lua, in a box script and a profile script", (_label, code) => {
    expect(checkSyntax(code.replace(/\$BOX/g, "self"))).toBeNull();
    expect(checkSyntax(code.replace(/\$BOX/g, 'box("about")'))).toBeNull();
  });
});
