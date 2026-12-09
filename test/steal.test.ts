/** "Steal this!" and "Join this!": the copy a visitor gets (src/steal.ts) and the links in the profile (src/render.ts). */
import { describe, expect, it } from "vitest";
import { compileLayout, renderProfileDocument } from "../src/index.js";
import type { ContainerInstance, Layout, ProfileData } from "../src/model.js";
import { SCRIPT_STARTERS } from "../src/script/starters.js";
import { parseSpaceTags } from "../src/script/spaces.js";
import { fakeHooks, MEDIA } from "./helpers.js";
import { adoptLegacyLayout, copyHostsNothing, memberScript, stealableBoxes, stealCopy } from "../src/steal.js";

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
    fromTemplate: true,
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
    // The copy is the visitor's own box, not a template box.
    expect(copy.fromTemplate).toBeUndefined();
    expect(copy.children!.map((c) => c.id)).toEqual(["pic", "song"]);
    expect(JSON.stringify(copy)).not.toMatch(/media:(photo|audio)-|draft diary|noSteal|hidden/);
    expect(JSON.stringify(copy)).toContain("media:stars");
    // The owner's box is untouched.
    expect(box.children!.length).toBe(3);
  });

  it("refuses anything that isn't a username, so nothing can be written into a script", () => {
    for (const bad of ["Writer", "x\n--@space evil board", "a/b", "../x", "", "toolongusername_abcdefghij"]) expect(() => stealCopy(box, bad)).toThrow();
  });

  it("only offers top-level boxes that aren't default types, hidden, or kept back", () => {
    const layout = {
      stealMarks: true,
      containers: [
        { id: "a", type: "box" },
        { id: "b", type: "box", hidden: true },
        { id: "c", type: "box", noSteal: true },
        { id: "me", type: "header" },
        { id: "about", type: "blurbs" },
        { id: "song", type: "music-player" },
        { id: "tpl", type: "top8", fromTemplate: true },
        null,
      ],
    } as unknown as Layout;
    expect(stealableBoxes(layout).map((b) => b.id)).toEqual(["a"]);
    expect(stealableBoxes(null)).toEqual([]);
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
    stealMarks: true,
    containers: [
      { id: "about", type: "box", title: 'About "{name}" <b>', props: { html: "<p>hi</p>" }, children: [] },
      { id: "kept", type: "box", noSteal: true, props: { html: "<p>mine</p>" } },
      { id: "me", type: "header" },
      { id: "about-me", type: "blurbs" },
      { id: "song", type: "music-player" },
      { id: "tpl", type: "top8", fromTemplate: true },
      { id: "grp", type: "group", children: [{ id: "inner", type: "box", props: { html: "<p>in</p>" } }, { id: "game", type: "box", script: "--@space starboard board\nspace():submit(1)" }] },
    ],
  };
  const render = async (stealBase?: string) => {
    const compiled = await compileLayout(layout, { hooks: fakeHooks, mediaOrigin: MEDIA });
    return renderProfileDocument(compiled, data, { mediaOrigin: MEDIA, viewer: { stealBase }, script: null });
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
    // Default boxes (header, About me, music player) get no button, even when the owner styled them.
    for (const id of ["me", "about-me", "song"]) expect(doc).not.toContain(`steal/${id}`);
    // A box that came with a template gets no button either.
    expect(doc).not.toContain("steal/tpl");
    // The title is escaped like everything else.
    expect(doc).toContain("title=\"Steal this! Copy “About &quot;Writer&quot; &lt;b&gt;” to your editor\"");
    expect(doc).toContain(".sc-root .sc-box>.sc-steal{");
  });

  it("shows no links to the owner, in the editor, or for an address that isn't a steal page", async () => {
    for (const base of [undefined, "javascript:alert(1)//u/writer/steal/", 'https://evil.example/u/writer/steal/"><script>', "https://ourspace.example/u/writer/steal", "https://ourspace.example/u/Writer/steal/", "//ourspace.example/u/writer/steal/"]) {
      const doc = await render(base);
      expect(doc, String(base)).not.toContain("sc-steal");
    }
  });
});

describe("older saved layouts", () => {
  it("counts every box as a template box once, except a Custom box the member added", () => {
    const layout: Layout = {
      version: 1,
      containers: [
        { id: "me", type: "header" },
        { id: "likes", type: "top8" },
        { id: "box", type: "box", props: { html: "<p>mine</p>" } },
        { id: "box-2", type: "box", props: { html: "<p>also mine</p>" } },
        { id: "network", type: "box", props: { html: "<p>from the template</p>" } },
        { id: "grp", type: "group", children: [{ id: "inner", type: "box" }] },
      ],
    };
    const out = adoptLegacyLayout(layout);
    expect(out.stealMarks).toBe(true);
    expect(out.containers.map((c) => [c.id, c.fromTemplate === true])).toEqual([
      ["me", true],
      ["likes", true],
      ["box", false],
      ["box-2", false],
      ["network", true],
      ["grp", true],
    ]);
    expect(out.containers[5].children![0].fromTemplate).toBe(true);
    // The layout it was given is untouched, and adopting it again changes nothing.
    expect(layout.containers[0].fromTemplate).toBeUndefined();
    expect(adoptLegacyLayout(out)).toBe(out);
  });

  it("gives an added Custom box a button on an older layout, and nothing else", async () => {
    const layout: Layout = {
      version: 1,
      containers: [
        { id: "likes", type: "top8" },
        { id: "box", type: "box", props: { html: "<p>mine</p>" } },
      ],
    };
    const compiled = await compileLayout(layout, { hooks: fakeHooks, mediaOrigin: MEDIA });
    const doc = renderProfileDocument(compiled, data, { mediaOrigin: MEDIA, viewer: { stealBase: BASE } });
    expect(compiled.stealMarks).toBe(true);
    expect(doc).toContain(`href="${BASE}box"`);
    expect(doc).not.toContain(`href="${BASE}likes"`);
    expect(stealableBoxes(layout).map((b) => b.id)).toEqual(["box"]);
  });
});
