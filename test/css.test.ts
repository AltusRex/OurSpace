import { describe, expect, it } from "vitest";
import { css, externalUrls, MEDIA } from "./helpers.js";
import { CSS_ATTACKS as ATTACKS } from "./fixtures/css-attacks.js";

describe("scoping and aliases", () => {
  it("maps body/html/:root/profile to the profile root", () => {
    const { css: out } = css("body{color:red} html{color:blue} :root{--x:1} profile{margin:0}");
    expect(out).toBe(".sc-root{color:red}.sc-root{color:blue}.sc-root{--x:1}.sc-root{margin:0}");
  });
  it("copies only scrollbar-width and scrollbar-color from the profile root onto the document", () => {
    expect(css("body{color:red;scrollbar-width:thin;scrollbar-color:#C99A2E transparent}").css).toBe(
      ".sc-root{color:red;scrollbar-width:thin;scrollbar-color:#C99A2E transparent}html{scrollbar-width:thin;scrollbar-color:#C99A2E transparent}",
    );
    expect(css("@media (prefers-color-scheme:light){:root{scrollbar-color:#8A6414 transparent}}").css).toBe(
      "@media (prefers-color-scheme:light){.sc-root{scrollbar-color:#8A6414 transparent}html{scrollbar-color:#8A6414 transparent}}",
    );
  });
  it("never lets anything else reach the document root", () => {
    // Only a rule for the profile root alone is copied, and only its scrollbar declarations.
    expect(css("body p, html{scrollbar-width:none}").css).toBe(".sc-root p,.sc-root{scrollbar-width:none}");
    expect(css("body{background:url(https://x.test/a.png);position:fixed;scrollbar-width:none}").css).toMatch(/html\{scrollbar-width:none\}$/);
    expect(css("body{color:red}").css).not.toContain("html");
    expect(css("@keyframes k{from{scrollbar-color:red blue}}").css).not.toContain("html");
  });
  it("prefixes every other selector with .sc-root", () => {
    expect(css("a:hover, div > p, *{color:red}").css).toBe(".sc-root a:hover,.sc-root div>p,.sc-root *{color:red}");
  });
  it("turns container type names into hooks and #ids into box ids", () => {
    expect(css("top8 .friend-name, #my-song{color:red}").css).toBe(".sc-root .sc-t-top8 .friend-name,.sc-root #u-my-song{color:red}");
  });
  it("scopes inside @media, @supports and @container", () => {
    expect(css("@media (max-width:600px){p{color:red}}").css).toBe("@media (max-width:600px){.sc-root p{color:red}}");
    expect(css("@supports (display:grid){p{display:grid}}").css).toContain(".sc-root p");
  });
  it("expands friendly aliases into real CSS", () => {
    const out = css("p{glitter:url(https://x.test/stars.gif); rounded:8px; text-glow:hotpink; blink:on}").css;
    expect(out).toContain(`background-image:url(${MEDIA}/image/`);
    expect(out).toContain("background-repeat:repeat");
    expect(out).toContain("border-radius:8px");
    expect(out).toContain("text-shadow:0 0 4px hotpink,0 0 10px hotpink");
    expect(out).toContain("animation:sc-blink 1s step-end infinite");
  });
  it("keeps !important through aliases", () => {
    expect(css("p{rounded:4px !important}").css).toBe(".sc-root p{border-radius:4px!important}");
  });
  it("allows keyframes, font-face and custom properties", () => {
    const out = css(
      "@keyframes spin{to{transform:rotate(360deg)}} @font-face{font-family:Fancy;src:url(https://f.test/a.woff2) format('woff2')} .x{--glow:0 0 4px red;text-shadow:var(--glow)}",
    ).css;
    expect(out).toContain("@keyframes spin{to{transform:rotate(360deg)}}");
    expect(out).toContain(`src:url(${MEDIA}/font/`);
    expect(out).toContain("text-shadow:var(--glow)");
  });
});

describe("validation", () => {
  it("drops unknown properties and invalid values with a friendly warning", () => {
    const r = css("p{colr:red;color:blorp;width:10px}");
    expect(r.css).toBe(".sc-root p{width:10px}");
    expect(r.diagnostics.map((d) => d.message).join("\n")).toMatch(/colr.*recognize[\s\S]*blorp/);
  });
  it("rejects oversized input", () => {
    const r = css("p{color:red}".repeat(20000));
    expect(r.css).toBe("");
    expect(r.diagnostics[0].level).toBe("error");
  });
  it("caps selector length", () => {
    expect(css("a " + "b ".repeat(30) + "{color:red}").css).toBe("");
  });
});


describe("attack corpus", () => {
  for (const [name, source] of ATTACKS) {
    it(`neutralizes: ${name}`, () => {
      const { css: out } = css(source);
      expect(externalUrls(out)).toEqual([]);
      expect(out).not.toMatch(/<\/?(style|script)/i);
      expect(out).not.toMatch(/@import|@namespace|@page|@layer|expression|behavior|binding|javascript:/i);
      expect(out).not.toContain("evil.test/");
    });
  }
  it("re-hosts rather than drops ordinary remote images", () => {
    const { css: out } = css("p{background:url(https://x.test/bg.gif)}");
    expect(out).toBe(`.sc-root p{background:url(${MEDIA}/image/https%3A%2F%2Fx.test%2Fbg.gif)}`);
  });
  it("keeps same-document fragment references", () => {
    expect(css("p{filter:url(#glow)}").css).toBe(".sc-root p{filter:url(#glow)}");
  });
  it("allows attr() in content", () => {
    expect(css("p::after{content:attr(title)}").css).toBe(".sc-root p::after{content:attr(title)}");
  });
});
