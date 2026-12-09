import { describe, expect, it } from "vitest";
import { compileLayout } from "../src/compile.js";
import { renderProfileDocument } from "../src/render.js";
import { PRESETS, templateLayout, withName } from "../playground/presets.js";
import { fakeHooks, MEDIA } from "./helpers.js";

// The sample song file the editor blanks out ("Song file isn't set yet") is the only message a
// template may produce. Everything else means a template ships broken CSS or HTML.
const ALLOWED = /Song file isn't set yet/;

describe("templates", () => {
  for (const [key, preset] of Object.entries(PRESETS)) {
    if (key === "attack") continue;
    it(`"${preset.label}" compiles cleanly and fills in the display name`, async () => {
      const layout = withName(structuredClone(preset.layout), "Writer");
      const compiled = await compileLayout(layout, { hooks: fakeHooks, mediaOrigin: MEDIA });
      const problems = compiled.diagnostics.filter((d) => !ALLOWED.test(d.message));
      expect(problems).toEqual([]);
      const html = renderProfileDocument(compiled, { user: { name: "Writer" } }, { mediaOrigin: MEDIA });
      expect(html).not.toContain("{name}");
      expect(html).not.toContain("xXEmoKidXx");
    });
  }

  it("no template puts glitter behind the music player any more", () => {
    for (const { layout } of Object.values(PRESETS)) {
      const song = layout.containers.find((c) => c.type === "music-player");
      expect(JSON.stringify(song?.style ?? {})).not.toMatch(/glitter/);
      expect(layout.css ?? "").not.toMatch(/#song\s*\{[^}]*glitter:/);
    }
  });

  it("the attack template still trips the checks", async () => {
    const compiled = await compileLayout(PRESETS.attack.layout, { hooks: fakeHooks, mediaOrigin: MEDIA });
    expect(compiled.diagnostics.length).toBeGreaterThan(5);
  });
});

describe("templateLayout", () => {
  it("marks every box, and the boxes inside it, as coming from a template", () => {
    const out = templateLayout({ version: 1, containers: [{ id: "g", type: "group", children: [{ id: "c", type: "box" }] }] }, "Writer");
    expect(out.containers[0].fromTemplate).toBe(true);
    expect(out.containers[0].children![0].fromTemplate).toBe(true);
  });

  it("gives no steal button to template boxes, but one to a box the member adds", async () => {
    const layout = templateLayout(structuredClone(PRESETS.classic.layout), "Writer");
    layout.containers.push({ id: "mine", type: "top8", title: "My friends" });
    const compiled = await compileLayout(layout, { hooks: fakeHooks, mediaOrigin: MEDIA });
    const html = renderProfileDocument(compiled, { user: { name: "Writer" } }, { mediaOrigin: MEDIA, viewer: { stealBase: "https://ourspace.example/u/writer/steal/" } });
    const links = [...html.matchAll(/<a class="sc-steal[^"]*" href="([^"]+)"/g)].map((m) => m[1]);
    expect(links).toEqual(["https://ourspace.example/u/writer/steal/mine"]);
  });
});

describe("withName", () => {
  it("escapes the name inside HTML boxes but not in plain text, and leaves titles to the renderer", () => {
    const out = withName(
      {
        version: 1,
        containers: [
          { id: "a", type: "blurbs", title: "{name}'s Blurbs", props: { aboutMe: "<p>hi {name}</p>" } },
          { id: "b", type: "marquee", props: { text: "welcome to {name}'s page" } },
          { id: "g", type: "group", children: [{ id: "c", type: "box", props: { html: "<b>{name}</b>" } }] },
        ],
      },
      `<img src=x onerror="alert(1)"> & co`,
    );
    expect(out.containers[0].props!.aboutMe).toBe("<p>hi &lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; co</p>");
    expect(out.containers[0].title).toBe("{name}'s Blurbs");
    expect(out.containers[1].props!.text).toBe(`welcome to <img src=x onerror="alert(1)"> & co's page`);
    expect(out.containers[2].children![0].props!.html).toBe("<b>&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; co</b>");
  });
});
