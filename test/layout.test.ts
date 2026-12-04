import { describe, expect, it } from "vitest";
import { compileLayout } from "../src/compile.js";
import { renderProfileDocument, contentSecurityPolicy } from "../src/render.js";
import { classicLayout, sampleData } from "./fixtures/classic-layout.js";
import { externalUrls, fakeHooks, MEDIA } from "./helpers.js";

const opts = { hooks: fakeHooks, mediaOrigin: MEDIA, outbound: (u: string) => `https://ourspace.test/out?u=${encodeURIComponent(u)}` };

describe("compileLayout + render: classic raw-CSS profile", async () => {
  const compiled = await compileLayout(classicLayout, opts);
  const html = renderProfileDocument(compiled, sampleData, { mediaOrigin: MEDIA, viewer: { allowAutoplay: false } });

  it("produces no external URLs in CSS", () => {
    expect(externalUrls(compiled.css)).toEqual([]);
    expect(compiled.css).toContain(".sc-root .sc-t-top8 .friend-name{color:lime}");
    expect(compiled.css).toContain(".sc-root #u-song{background-image:url(https://media.test/");
  });
  it("strips scripts, handlers, raw iframes and javascript: links from user HTML", () => {
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/onerror|javascript:/i);
    expect(html).not.toContain("evil.test");
    expect(html).toContain('<span class="sc-blink">rawr</span>');
    expect(html).toContain("<marquee>anyone who likes glitter</marquee>");
  });
  it("re-hosts every image and media file", () => {
    const srcs = [...html.matchAll(/\ssrc="([^"]+)"/g)].map((m) => m[1]);
    const thirdParty = srcs.filter((s) => !s.startsWith(MEDIA + "/") && !s.startsWith("https://www.youtube-nocookie.com/"));
    expect(thirdParty).toEqual([]);
    expect(html).toContain('style="color:hotpink;background:url(https://media.test/image/');
  });
  it("follows redirects and removes store and donation links", () => {
    expect(html).toContain("https://ourspace.test/out?u=https%3A%2F%2Fexample.test%2Fart");
    expect(html).not.toContain("ko-fi");
    expect(html).not.toContain("cash.app");
    expect(html).toContain('class="sc-blocked-link"');
    const msgs = compiled.diagnostics.map((d) => d.message).join("\n");
    expect(msgs).toMatch(/link removed \(goes to a payment or store page\)/);
  });
  it("loads embeds only on click, from an allowlisted origin", () => {
    expect(html).toContain('<details class="embed-gate">');
    expect(html).toContain('src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1"');
    expect(compiled.frameOrigins).toEqual(["https://www.youtube-nocookie.com"]);
    expect(contentSecurityPolicy(compiled, MEDIA)).toContain("frame-src https://www.youtube-nocookie.com");
    expect(contentSecurityPolicy(compiled, MEDIA)).toContain("script-src 'none'");
  });
  it("never autoplays for a visitor who muted profiles", () => {
    expect(html).toMatch(/<audio controls preload="none" loop src=/);
    const loud = renderProfileDocument(compiled, sampleData, { mediaOrigin: MEDIA, viewer: { allowAutoplay: true } });
    expect(loud).toContain("autoplay");
  });
  it("escapes profile data", () => {
    expect(html).toContain("Friend &lt;0&gt;");
    expect(html).toContain("thanks for the add! &lt;script&gt;");
  });
  it("tells the author what was removed, in plain words", () => {
    const msgs = compiled.diagnostics.map((d) => d.message);
    expect(msgs).toContain("@import isn't allowed and was removed.");
  });
});

describe("drag-and-drop and raw CSS share one model", () => {
  it("compiles visual-editor styles through the same checks", async () => {
    const compiled = await compileLayout(
      {
        version: 1,
        canvas: { mode: "grid", columns: 12 },
        containers: [
          { id: "pic", type: "image", props: { src: "https://pics.test/a.png" }, placement: { col: 1, row: 1, colSpan: 4, rowSpan: 3 }, style: { "border-radius": "12px", background: "url(https://pics.test/b.png)" } },
          { id: "note", type: "box", props: { html: "<b>hi</b>" }, placement: { col: 99, row: 1, colSpan: 99, rowSpan: 1 }, style: { color: "red; } body { background: url(https://evil.test/x)" } },
        ],
      },
      opts,
    );
    expect(compiled.css).toContain(".sc-root #u-pic{border-radius:12px;background:url(https://media.test/");
    expect(compiled.css).toContain(".sc-root #u-pic{grid-column:1/span 4;grid-row:1/span 3;z-index:0}");
    expect(compiled.css).toContain(".sc-root #u-note{grid-column:12/span 1");
    expect(compiled.css).not.toContain("evil.test");
    expect(externalUrls(compiled.css)).toEqual([]);
  });
  it("supports nested groups as custom containers", async () => {
    const compiled = await compileLayout(
      { version: 1, containers: [{ id: "row", type: "group", props: { direction: "row", gap: 12 }, children: [
        { id: "a", type: "box", title: "Left", props: { html: "A" } },
        { id: "b", type: "box", title: "Right", props: { html: "B" } },
      ] }] },
      opts,
    );
    expect(compiled.containers[0].children.map((c) => c.id)).toEqual(["a", "b"]);
    expect(compiled.css).toContain("#u-row>.content>.group-inner{display:flex;flex-direction:row;gap:12px}");
  });
  it("rejects bad ids, unknown types and duplicate ids", async () => {
    const compiled = await compileLayout(
      { version: 1, containers: [
        { id: "Bad Id", type: "box" }, { id: "x", type: "nope" }, { id: "dup", type: "box" }, { id: "dup", type: "box" },
      ] },
      opts,
    );
    expect(compiled.containers.map((c) => c.id)).toEqual(["dup"]);
    expect(compiled.diagnostics).toHaveLength(3);
  });
  it("rejects embed ids that don't match the provider", async () => {
    const compiled = await compileLayout(
      { version: 1, containers: [{ id: "v", type: "embed", props: { provider: "youtube", id: "x\" onload=\"alert(1)" } }] },
      opts,
    );
    expect(compiled.frameOrigins).toEqual([]);
    expect(compiled.containers[0].props.src).toBeUndefined();
  });
  it("fails closed when the re-host hook returns a foreign URL", async () => {
    const sneaky = { ...fakeHooks, async rehostAsset() { return "https://evil.test/x.png"; } };
    const compiled = await compileLayout({ version: 1, containers: [], css: "p{background:url(https://x.test/a.png)}" }, { ...opts, hooks: sneaky });
    expect(compiled.css).toBe(".sc-root p{}");
    expect(compiled.diagnostics[0].message).toMatch(/couldn't be copied to our media server/);
  });
  it("resolves each URL only once", async () => {
    fakeHooks.assetCalls.length = 0;
    await compileLayout({ version: 1, containers: [], css: "a{background:url(https://x.test/a.png)} b{background:url(https://x.test/a.png)}" }, opts);
    expect(fakeHooks.assetCalls).toEqual(["https://x.test/a.png"]);
  });
});
