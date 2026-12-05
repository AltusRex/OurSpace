import { describe, expect, it } from "vitest";
import { compileLayout } from "../src/compile.js";
import { renderProfileDocument } from "../src/render.js";
import type { ProfileData } from "../src/model.js";
import { fakeHooks, MEDIA } from "./helpers.js";

const render = async (props: Record<string, unknown>, data: Omit<ProfileData, "user">) => {
  const c = await compileLayout({ version: 1, containers: [{ id: "f", type: "top8", props }] }, { hooks: fakeHooks, mediaOrigin: MEDIA });
  return renderProfileDocument(c, { user: { name: "x" }, ...data }, { mediaOrigin: MEDIA });
};
const friend = (name: string, top?: boolean) => ({ name, url: `https://site.test/u/${name}`, top });
const shown = (html: string) => [...html.matchAll(/class="friend-name">([^<]*)</g)].map((m) => m[1]);

describe("Top friends box", () => {
  it("shows only the picked Top 8 once any are picked (issue 43)", async () => {
    const html = await render({}, { friends: [friend("a", true), friend("b", true), friend("c"), friend("d"), friend("e")], friendCount: 5 });
    expect(shown(html)).toEqual(["a", "b"]);
    expect(html).toContain("has <b>5</b> friends.");
  });

  it("shows the first friends, up to the count, when nobody is picked", async () => {
    const html = await render({ count: 3 }, { friends: ["a", "b", "c", "d"].map((n) => friend(n)) });
    expect(shown(html)).toEqual(["a", "b", "c"]);
    expect(html).toContain("has <b>4</b> friends.");
  });

  it("counts every friend, not just the ones sent to the page", async () => {
    const html = await render({}, { friends: [friend("a")], friendCount: 120 });
    expect(html).toContain("has <b>120</b> friends.");
    // A count smaller than the list (or not a number) falls back to the list's length.
    expect(await render({}, { friends: [friend("a"), friend("b")], friendCount: 1 })).toContain("has <b>2</b> friends.");
  });

  it("escapes friend names and links", async () => {
    const html = await render({}, { friends: [{ name: `<img src=x onerror=alert(1)>`, url: `https://site.test/u/a" onmouseover="x`, top: true }] });
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain('" onmouseover="x"');
  });
});
