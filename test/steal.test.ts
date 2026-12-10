/** "Steal this!" and "Join this!": the copy a visitor gets (src/steal.ts) and the links in the profile (src/render.ts). */
import { describe, expect, it } from "vitest";
import { compileLayout, renderProfileDocument } from "../src/index.js";
import type { ContainerInstance, Layout, ProfileData } from "../src/model.js";
import { SCRIPT_STARTERS } from "../src/script/starters.js";
import { parseSpaceTags } from "../src/script/spaces.js";
import { fakeHooks, MEDIA } from "./helpers.js";
import { copyHostsNothing, isCustomBox, MIN_TAG_WIDTH, taglessBox, memberScript, stealableBoxes, stealCopy, stockHtml } from "../src/steal.js";
import { STOCK_HTML } from "../playground/stock.js";
import { PRESETS } from "../playground/presets.js";

const data: ProfileData = { user: { name: "Writer", username: "writer" } } as ProfileData;
const BASE = "https://ourspace.example/u/writer/steal/";

describe("stealCopy", () => {
  const box: ContainerInstance = {
    id: "fancy",
    type: "group",
    title: "Fancy",
    style: { color: "gold" },
    placement: { x: 300, y: 900, w: 320, h: 200, z: 4 } as any,
    noSteal: false,
    script: 'self:spin(360, 1)',
    children: [
      { id: "pic", type: "box", props: { html: '<p><img src="media:photo-12" alt="me"><img src="media:stars" alt="stars"></p>' } },
      { id: "secret", type: "box", hidden: true, props: { html: "<p>my draft diary</p>" } },
      { id: "song", type: "audio", props: { src: "media:audio-3" } } as ContainerInstance,
    ],
  };

  it("keeps the look, children and script, and leaves hidden boxes, uploads and the position behind", () => {
    const { box: copy, mode, droppedUploads } = stealCopy(box, "writer");
    expect(mode).toBe("steal");
    expect(droppedUploads).toBe(2);
    expect(copy.placement).toEqual({ x: 0, y: 0, w: 320, h: 200 });
    expect(copy.style).toEqual({ color: "gold" });
    expect(copy.script).toBe("self:spin(360, 1)");
    expect(copy.children!.map((c) => c.id)).toEqual(["pic", "song"]);
    expect(JSON.stringify(copy)).not.toMatch(/media:(photo|audio)-|draft diary|noSteal|hidden/);
    expect(JSON.stringify(copy)).toContain("media:stars");
    // The owner's box is untouched.
    expect(box.children!.length).toBe(3);
  });

  it("refuses anything that isn't a username, so nothing can be written into a script", () => {
    for (const bad of ["Writer", "x\n--@space evil board", "a/b", "../x", "", "toolongusername_abcdefghij"]) expect(() => stealCopy(box, bad)).toThrow();
  });

  it("only offers top-level boxes the owner shows and hasn't kept back", () => {
    const layout = { containers: [{ id: "a", type: "box", props: { html: "<p>mine</p>" } }, { id: "b", type: "box", hidden: true, props: { html: "<p>x</p>" } }, { id: "c", type: "box", noSteal: true, props: { html: "<p>y</p>" } }, null] } as unknown as Layout;
    expect(stealableBoxes(layout, STOCK_HTML).map((b) => b.id)).toEqual(["a"]);
    expect(stealableBoxes(null, STOCK_HTML)).toEqual([]);
  });

  it("blanks About me words inside a stolen group", () => {
    const { box: copy } = stealCopy({ id: "g", type: "group", children: [{ id: "ab", type: "blurbs", props: { aboutMe: "<p>me</p>", meet: "<p>you</p>" } }] }, "writer");
    expect(copy.children![0].props).toEqual({ aboutMe: "", meet: "" });
  });
});

describe("stock boxes and the owner's own work", () => {
  const custom = (b: ContainerInstance) => isCustomBox(b, STOCK_HTML);

  it("offers boxes with a script or HTML the owner wrote, anywhere inside", () => {
    expect(custom({ id: "a", type: "box", props: { html: "<p>my own words</p>" } })).toBe(true);
    expect(custom({ id: "b", type: "top8", script: "self:spin(360, 1)" })).toBe(true);
    expect(custom({ id: "c", type: "top8", props: { extraHtml: "<marquee>hi</marquee>" } })).toBe(true);
    expect(custom({ id: "g", type: "group", children: [{ id: "t", type: "top8" }, { id: "x", type: "box", script: "self:spin(1,1)" }] })).toBe(true);
  });

  it("doesn't offer stock boxes, untouched template boxes or the Custom box starter, whatever the name or style", () => {
    expect(custom({ id: "t", type: "top8", title: "My friends", style: { color: "red" }, effects: { idle: "spin" } as any })).toBe(false);
    expect(custom({ id: "v", type: "embed", props: { provider: "youtube", id: "dQw4w9WgXcQ" } })).toBe(false);
    expect(custom({ id: "box-12", type: "box", props: { html: "<p>Write anything here. <b>HTML</b> works.</p>" } })).toBe(false);
    expect(custom({ id: "renamed", type: "box", props: { html: '<p class="network">Ms. (Weird) $Name* is in your extended network</p>' } })).toBe(false);
    expect(custom({ id: "about", type: "blurbs", props: { aboutMe: "<p>my words</p>" } })).toBe(false);
    expect(custom({ id: "g", type: "group", children: [{ id: "t", type: "top8" }, { id: "s", type: "box", hidden: true, script: "x()" }] })).toBe(false);
    // Every box of every template, with any name filled in, counts as stock.
    for (const [key, p] of Object.entries(PRESETS)) {
      const named = JSON.parse(JSON.stringify(p.layout).replace(/\{name\}/g, "Zoë &amp; Co")) as Layout;
      for (const b of named.containers) if (!b.script && !JSON.stringify(b).includes('"script"')) expect(custom(b), `${key} #${b.id}`).toBe(false);
    }
  });

  it("matches a template's name slot as any plain name, never as tags", () => {
    const stock = stockHtml([{ containers: [{ id: "n", type: "box", props: { html: "<p>{name} rocks</p>" } }] }]);
    expect(isCustomBox({ id: "x", type: "box", props: { html: "<p>Writer   rocks</p>\n" } }, stock)).toBe(false);
    expect(isCustomBox({ id: "x", type: "box", props: { html: "<p><b>Writer</b> rocks</p>" } }, stock)).toBe(true);
    expect(isCustomBox({ id: "x", type: "box", props: { html: "<p>Writer rocks</p><p>and more</p>" } }, stock)).toBe(true);
  });
});

describe("boxes too small for the tag", () => {
  it("only counts narrow free-placement boxes", () => {
    const snow: ContainerInstance = { id: "snow", type: "box", script: "x()", placement: { x: 0, y: 0, w: 24, h: 24 } as any };
    expect(taglessBox({ canvas: { mode: "free" } as any }, snow)).toBe(true);
    expect(taglessBox({ canvas: { mode: "free" } as any }, { ...snow, placement: { x: 0, y: 0, w: MIN_TAG_WIDTH, h: 24 } as any })).toBe(false);
    expect(taglessBox({ canvas: { mode: "classic" } as any }, snow)).toBe(false);
    expect(taglessBox({}, snow)).toBe(false);
  });
});

describe("Join this! (host boxes)", () => {
  const host = SCRIPT_STARTERS["star-board-host"];
  const hostGroup = (): ContainerInstance => ({
    id: "star-zone",
    type: "group",
    title: "Star zone",
    children: host.boxes.map((b) => (b.id === host.scriptBox ? { ...b, script: host.script } : b)) as ContainerInstance[],
  });

  it("turns the host starter into the member version that joins the owner's board", () => {
    const { box, mode, joins } = stealCopy(hostGroup(), "writer");
    expect(mode).toBe("join");
    expect(joins).toEqual(["writer/starboard"]);
    expect(copyHostsNothing(box)).toBe(true);
    const game = box.children!.find((c) => c.id === host.scriptBox)!;
    expect(parseSpaceTags(game.script!)).toEqual({ hosts: [], joins: [{ host: "writer", name: "starboard" }] });
    expect(game.script).toMatch(/^--@join writer\/starboard\n-- Joined from writer's profile/m);
    // The High scores box shows the owner's board.
    expect(box.children!.find((c) => c.id === "star-board")!.props!.space).toBe("writer/starboard");
  });

  it("rewrites only the tags and space() names the box hosts", () => {
    const src = `--@interactable game\n--@space hugs counter\n--@space moods store\n-- "--@space" in a comment stays\nlocal h = space("hugs")\nlocal o = space('other')\nlocal m = space( "moods" )\n`;
    const out = memberScript(src, "writer", new Set(["hugs", "moods"]));
    expect(out.split("\n")[0]).toBe("--@interactable game");
    expect(out).toContain("--@join writer/hugs\n-- Joined from");
    expect(out).toContain("--@join writer/moods\n");
    expect(out).not.toMatch(/^--@space/m);
    expect(out).toContain(`-- "--@space" in a comment stays`);
    expect(out).toContain(`space("writer/hugs")`);
    expect(out).toContain(`space('other')`);
    expect(out).toContain(`space("writer/moods")`);
    expect(parseSpaceTags(out).hosts).toEqual([]);
  });
});

describe("Steal this! links in the profile", () => {
  const layout: Layout = {
    version: 1,
    containers: [
      { id: "about", type: "box", title: 'About "{name}" <b>', props: { html: "<p>hi</p>" }, children: [] },
      { id: "kept", type: "box", noSteal: true, props: { html: "<p>mine</p>" } },
      { id: "grp", type: "group", children: [{ id: "inner", type: "box", props: { html: "<p>in</p>" } }, { id: "game", type: "box", script: "--@space starboard board\nspace():submit(1)" }] },
    ],
  };
  const render = async (stealBase?: string) => {
    const compiled = await compileLayout(layout, { hooks: fakeHooks, mediaOrigin: MEDIA });
    return renderProfileDocument(compiled, data, { mediaOrigin: MEDIA, viewer: { stealBase, stealIds: stealableBoxes(layout, STOCK_HTML).map((b) => b.id) }, script: null });
  };

  it("puts one link on each top-level box, to the main site's confirm page, in the top window", async () => {
    const doc = await render(BASE);
    const links = [...doc.matchAll(/<a class="sc-steal( join)?" href="([^"]+)" target="_top" title="[^"]*">([^<]+)<\/a>/g)].map((m) => [m[2], m[3]]);
    expect(links).toEqual([
      [`${BASE}about`, "Steal this!"],
      [`${BASE}grp`, "Join this!"],
    ]);
    expect(doc).not.toContain("steal/inner");
    expect(doc).not.toContain("steal/kept");
    // The title is escaped like everything else.
    expect(doc).toContain("title=\"Steal this! Copy “About &quot;Writer&quot; &lt;b&gt;” to your editor\"");
    expect(doc).toContain(".sc-root .sc-box>.sc-steal{");
    // A backstop for free boxes that render too narrow for the tag.
    expect(doc).toContain("@container (max-width:119px){.sc-root .sc-box>.sc-steal{display:none!important}}");
  });

  it("shows no links to the owner, in the editor, or for an address that isn't a steal page", async () => {
    for (const base of [undefined, "javascript:alert(1)//u/writer/steal/", 'https://evil.example/u/writer/steal/"><script>', "https://ourspace.example/u/writer/steal", "https://ourspace.example/u/Writer/steal/", "//ourspace.example/u/writer/steal/"]) {
      const doc = await render(base);
      expect(doc, String(base)).not.toContain("sc-steal");
    }
  });
});
