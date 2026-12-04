import { describe, expect, it } from "vitest";
import { sanitizeUserHtml } from "../src/html.js";
import { DEFAULT_LIMITS } from "../src/css.js";
import { CONTAINER_TYPE_NAMES } from "../src/containers.js";
import { Diagnostics } from "../src/diagnostics.js";
import { MEDIA, rehost } from "./helpers.js";
import { parseDocument } from "htmlparser2";

/** Every element and attribute in the output, as a browser-like parser sees it. */
function elements(html: string): { name: string; attribs: Record<string, string> }[] {
  const out: { name: string; attribs: Record<string, string> }[] = [];
  const walk = (n: any) => {
    if (n.type === "tag" || n.type === "script" || n.type === "style") out.push({ name: n.name, attribs: n.attribs });
    (n.children ?? []).forEach(walk);
  };
  walk(parseDocument(html));
  return out;
}

function clean(html: string) {
  const diagnostics = new Diagnostics();
  const out = sanitizeUserHtml(
    html,
    {
      css: { asset: (u, k) => rehost(u, k), mediaOrigin: MEDIA, containerTypes: CONTAINER_TYPE_NAMES, limits: DEFAULT_LIMITS, diagnostics, source: "t" },
      link: (u) => (/shop/.test(u) ? { ok: false, reason: "store" } : { ok: true, finalUrl: u }),
      outbound: (u) => `/out?u=${encodeURIComponent(u)}`,
      onPending: () => {},
    },
    "t",
  );
  return out;
}

const ATTACKS = [
  `<script>alert(1)</script>`,
  `<img src=x onerror=alert(1)>`,
  `<svg><script>alert(1)</script></svg>`,
  `<svg onload=alert(1)>`,
  `<a href=" javascript:alert(1)">x</a>`,
  `<a href="JaVaScRiPt:alert(1)">x</a>`,
  `<a href="data:text/html,<script>alert(1)</script>">x</a>`,
  `<iframe src="https://evil.test"></iframe>`,
  `<object data="https://evil.test/x.swf"></object>`,
  `<embed src="https://evil.test/x.swf">`,
  `<form action="https://evil.test"><input name=p></form>`,
  `<style>@import url(https://evil.test/x.css)</style>`,
  `<link rel=stylesheet href="https://evil.test/x.css">`,
  `<meta http-equiv="refresh" content="0;url=https://evil.test">`,
  `<base href="https://evil.test/">`,
  `<div style="background:url(https://evil.test/blocked.png)">x</div>`,
  `<div style="x:1}body{background:url(https://evil.test/x)">x</div>`,
  `<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>`,
  `<noscript><p title="</noscript><img src=x onerror=alert(1)>">`,
  `<img src="https://evil.test/blocked.gif">`,
  `<font face="x;}body{background:url(https://evil.test)">x</font>`,
  `<td bgcolor="red;background:url(https://evil.test)">x</td>`,
];

describe("HTML sanitizer attack corpus", () => {
  for (const a of ATTACKS) {
    it(`neutralizes ${a.slice(0, 60)}`, () => {
      const out = clean(a);
      for (const el of elements(out)) {
        expect(["script", "iframe", "object", "embed", "form", "input", "style", "link", "meta", "base", "svg", "math"]).not.toContain(el.name);
        for (const [k, v] of Object.entries(el.attribs)) {
          expect(k).not.toMatch(/^on/i);
          if (k === "href" || k === "src") expect(v).toMatch(/^(\/out\?u=|https:\/\/media\.test\/|mailto:)/);
          expect(v).not.toContain("evil.test");
        }
      }
    });
  }
});

describe("HTML sanitizer keeps the fun", () => {
  it("keeps classic tags", () => {
    expect(clean(`<center><font color="red" face="Comic Sans MS">hi</font></center><marquee scrollamount="3">x</marquee>`)).toBe(
      `<center><font color="red" face="Comic Sans MS">hi</font></center><marquee scrollamount="3">x</marquee>`,
    );
  });
  it("turns <blink> into a CSS blink", () => {
    expect(clean(`<blink>!!</blink>`)).toBe(`<span class="sc-blink">!!</span>`);
  });
  it("prefixes ids and drops forged platform classes", () => {
    expect(clean(`<div id="me" class="cool sc-box sc-extra-html">x</div>`)).toBe(`<div id="u-me" class="cool">x</div>`);
  });
  it("compiles inline styles and re-hosts images", () => {
    expect(clean(`<p style="color:red;background:url(https://pics.test/a.gif)">x</p>`)).toBe(
      `<p style="color:red;background:url(${MEDIA}/image/https%3A%2F%2Fpics.test%2Fa.gif)">x</p>`,
    );
  });
  it("routes links through the checker and the outbound counter", () => {
    expect(clean(`<a href="https://example.test/">ok</a>`)).toBe(
      `<a href="/out?u=https%3A%2F%2Fexample.test%2F" target="_blank" rel="nofollow noopener noreferrer ugc">ok</a>`,
    );
    expect(clean(`<a href="https://example.test/shop">no</a>`)).toBe(`<a title="Link removed: store" class="sc-blocked-link">no</a>`);
  });
});
