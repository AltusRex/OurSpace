import { describe, expect, it } from "vitest";
import { compileLayout } from "../src/compile.js";
import { renderProfileDocument } from "../src/render.js";
import { fakeHooks, MEDIA } from "./helpers.js";

const render = async (props: Record<string, unknown>, blog: { title: string; url: string; date: string; mood?: string }[], blogUrl?: string) => {
  const c = await compileLayout({ version: 1, containers: [{ id: "b", type: "blog", props }] }, { hooks: fakeHooks, mediaOrigin: MEDIA });
  return renderProfileDocument(c, { user: { name: "x" }, blog, blogUrl }, { mediaOrigin: MEDIA });
};

describe("Latest blog entries box", () => {
  it("escapes titles, moods and links from the platform data", async () => {
    const html = await render({}, [{ title: `"><img src=x onerror=alert(1)>`, url: `https://site.test/blog/1" onmouseover="x`, date: "Dec 4, 2026", mood: "<b>hyper</b>" }], "https://site.test/u/x/blog");
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain('" onmouseover="x"');
    expect(html).toContain("&lt;b&gt;hyper&lt;/b&gt;");
    expect(html).toContain('href="https://site.test/u/x/blog" target="_top">View all blog entries');
  });

  it("shows the chosen number of entries, can hide moods, and says when there are none", async () => {
    const rows = Array.from({ length: 8 }, (_, i) => ({ title: `post ${i}`, url: `https://site.test/blog/${i}`, date: "Dec 1, 2026", mood: "sleepy" }));
    const html = await render({ count: 3, showMood: false }, rows);
    expect(html.match(/class="entry"/g)).toHaveLength(3);
    expect(html).not.toContain("sleepy");
    expect(await render({}, [])).toContain("No blog entries yet.");
  });

  it("clamps the count to the box's limits", async () => {
    const c = await compileLayout({ version: 1, containers: [{ id: "b", type: "blog", props: { count: 999 } }] }, { hooks: fakeHooks, mediaOrigin: MEDIA });
    expect(c.containers[0].props.count).toBeLessThanOrEqual(10);
  });
});
