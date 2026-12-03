import { describe, expect, it } from "vitest";
import { compileLayout } from "../src/compile.js";
import { profileHeaders, profileSandbox, renderProfileDocument } from "../src/render.js";
import type { Layout } from "../src/model.js";
import { fakeHooks, MEDIA } from "./helpers.js";

const withEmbed: Layout = { version: 1, containers: [{ id: "v", type: "embed", props: { provider: "youtube", id: "dQw4w9WgXcQ" } }] };
const plain: Layout = { version: 1, containers: [{ id: "b", type: "blurbs", props: { aboutMe: "<p>hi</p>" } }] };

describe("profile frame sandbox", () => {
  it("keeps the script-free sandbox when there are no embeds", async () => {
    const c = await compileLayout(plain, { hooks: fakeHooks, mediaOrigin: MEDIA });
    expect(profileSandbox(c)).not.toContain("allow-scripts");
    expect(profileSandbox(c)).not.toContain("allow-same-origin");
    expect(profileHeaders(c, MEDIA, "https://site.test")["Content-Security-Policy"]).toMatch(/sandbox allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation$/);
  });

  it("lets embedded players run in their own frames, while the profile document stays script-free", async () => {
    const c = await compileLayout(withEmbed, { hooks: fakeHooks, mediaOrigin: MEDIA });
    expect(profileSandbox(c)).toContain("allow-scripts");
    const csp = profileHeaders(c, MEDIA, "https://site.test")["Content-Security-Policy"];
    expect(csp).toContain("script-src 'none'");
    expect(csp).toContain("frame-src https://www.youtube-nocookie.com");
    expect(csp).toContain("sandbox allow-popups");
    const doc = renderProfileDocument(c, { user: { name: "x" } }, { mediaOrigin: MEDIA });
    expect(doc).toMatch(/<meta http-equiv="Content-Security-Policy" content="[^"]*script-src [^"]*none/);
    expect(doc).not.toMatch(/<script/i);
  });

  it("a hand-written iframe never counts as an embed", async () => {
    const c = await compileLayout(
      { version: 1, containers: [{ id: "b", type: "blurbs", props: { aboutMe: `<iframe src="https://evil.test"></iframe>` } }] },
      { hooks: fakeHooks, mediaOrigin: MEDIA },
    );
    expect(c.frameOrigins).toEqual([]);
    expect(profileSandbox(c)).not.toContain("allow-scripts");
  });
});
