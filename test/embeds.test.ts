import { describe, expect, it } from "vitest";
import { compileLayout } from "../src/compile.js";
import { parseEmbedLink } from "../src/containers.js";
import { renderProfileDocument } from "../src/render.js";
import { fakeHooks, MEDIA } from "./helpers.js";

const embed = async (props: Record<string, unknown>) => {
  const c = await compileLayout({ version: 1, containers: [{ id: "v", type: "embed", props }] }, { hooks: fakeHooks, mediaOrigin: MEDIA });
  return { c, src: c.containers[0]?.props.src as string | undefined, html: renderProfileDocument(c, { user: { name: "x" } }, { mediaOrigin: MEDIA }) };
};

describe("embed links", () => {
  it.each([
    ["https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42", { provider: "youtube", kind: "video", id: "dQw4w9WgXcQ" }],
    ["https://youtu.be/dQw4w9WgXcQ?si=abc", { provider: "youtube", kind: "video", id: "dQw4w9WgXcQ" }],
    ["https://www.youtube.com/shorts/dQw4w9WgXcQ", { provider: "youtube", kind: "video", id: "dQw4w9WgXcQ" }],
    ["https://music.youtube.com/watch?v=dQw4w9WgXcQ", { provider: "youtube", kind: "video", id: "dQw4w9WgXcQ" }],
    ["https://www.youtube.com/playlist?list=PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI", { provider: "youtube", kind: "playlist", id: "PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI" }],
    ["https://vimeo.com/76979871", { provider: "vimeo", kind: "video", id: "76979871" }],
    ["https://open.spotify.com/intl-de/playlist/37i9dQZF1DXcBWIGoYBM5M?si=x", { provider: "spotify", kind: "playlist", id: "37i9dQZF1DXcBWIGoYBM5M" }],
    ["https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC", { provider: "spotify", kind: "track", id: "4uLU6hMCjMI75M1A2tKUQC" }],
    [
      `<iframe width="100%" height="166" src="https://w.soundcloud.com/player/?url=https%3A//api.soundcloud.com/playlists/1234567&color=%23ff5500"></iframe>`,
      { provider: "soundcloud", kind: "playlist", id: "1234567" },
    ],
    [`<iframe src="https://bandcamp.com/EmbeddedPlayer/album=3463798201/size=large/bgcol=ffffff/" seamless></iframe>`, { provider: "bandcamp", kind: "album", id: "3463798201" }],
  ])("reads %s", (link, ref) => {
    expect(parseEmbedLink(link)).toEqual(ref);
  });

  it.each([
    "https://evil.test/watch?v=dQw4w9WgXcQ",
    "https://youtube.com.evil.test/watch?v=dQw4w9WgXcQ",
    "javascript:alert(1)//youtube.com/watch?v=dQw4w9WgXcQ",
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ%22onload=alert(1)",
    "https://www.youtube.com/playlist?list=PL%22%3E%3Cscript%3E",
    "https://soundcloud.com/artist/track-name",
    "https://open.spotify.com/artist/0OdUWJ0sBjDrqHygGUXeCF",
  ])("refuses %s", (link) => {
    expect(parseEmbedLink(link)).toBeNull();
  });

  it("a pasted link picks the site and type, and the player address is rebuilt from scratch", async () => {
    const { src, c, html } = await embed({ provider: "vimeo", kind: "video", id: "https://www.youtube.com/playlist?list=PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI&evil=1" });
    expect(src).toBe("https://www.youtube-nocookie.com/embed/videoseries?list=PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI");
    expect(c.frameOrigins).toEqual(["https://www.youtube-nocookie.com"]);
    expect(html).not.toContain("evil");
    expect(c.diagnostics).toEqual([]);
  });

  it("YouTube frames send only the origin as referrer (else Error 153); other players send none", async () => {
    const yt = await embed({ provider: "youtube", id: "dQw4w9WgXcQ" });
    expect(yt.html).toMatch(/<iframe[^>]*youtube-nocookie[^>]*referrerpolicy="strict-origin"/);
    expect(yt.html).not.toMatch(/referrerpolicy="(unsafe-url|origin-when-cross-origin|no-referrer-when-downgrade|strict-origin-when-cross-origin)"/);
    const sp = await embed({ provider: "spotify", kind: "track", id: "4uLU6hMCjMI75M1A2tKUQC" });
    expect(sp.html).toMatch(/<iframe[^>]*open\.spotify\.com[^>]*referrerpolicy="no-referrer"/);
  });

  it("one click opens the player and starts it: the gate stays closed, the frame gets the autoplay flag", async () => {
    const yt = await embed({ provider: "youtube", id: "dQw4w9WgXcQ" });
    expect(yt.html).toContain('<details class="embed-gate"><summary');
    expect(yt.html).not.toMatch(/<details[^>]*\sopen/);
    expect(yt.html).toMatch(/<iframe[^>]*src="https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ\?autoplay=1"[^>]*loading="lazy"/);
    expect(yt.html).toMatch(/<iframe[^>]*allow="[^"]*autoplay/);
    const list = await embed({ provider: "youtube", kind: "playlist", id: "PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI" });
    expect(list.html).toContain("videoseries?list=PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI&amp;autoplay=1");
    const sc = await embed({ provider: "soundcloud", kind: "track", id: "1234567" });
    expect(sc.html).toContain("tracks/1234567&amp;auto_play=true");
    // Spotify and Bandcamp have no autoplay flag; their URLs are untouched.
    const sp = await embed({ provider: "spotify", kind: "track", id: "4uLU6hMCjMI75M1A2tKUQC" });
    expect(sp.html).toContain('src="https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC"');
  });

  it("a box set to open shows the player from the start, without the autoplay flag", async () => {
    const yt = await embed({ provider: "youtube", id: "dQw4w9WgXcQ", open: true });
    expect(yt.html).toContain('<details class="embed-gate" open><summary');
    expect(yt.html).toContain('src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"');
    expect(yt.html).not.toContain("autoplay=1");
    // Only a real boolean counts.
    const str = await embed({ provider: "youtube", id: "dQw4w9WgXcQ", open: "true\" onload=\"x" });
    expect(str.html).not.toMatch(/<details[^>]*\sopen/);
    expect(str.html).not.toContain("onload");
  });

  it("play on load needs the owner's box option AND the visitor's Allow autoplay", async () => {
    const props = { provider: "youtube", id: "dQw4w9WgXcQ", autoplay: true };
    const c = await compileLayout({ version: 1, containers: [{ id: "v", type: "embed", props }] }, { hooks: fakeHooks, mediaOrigin: MEDIA });
    const render = (viewer: { allowAutoplay?: boolean }) => renderProfileDocument(c, { user: { name: "x" } }, { mediaOrigin: MEDIA, viewer });
    const allowed = render({ allowAutoplay: true });
    expect(allowed).toContain('<details class="embed-gate" open><summary');
    expect(allowed).toMatch(/<iframe[^>]*src="[^"]*\?autoplay=1"[^>]*loading="eager"[^>]*allow="[^"]*autoplay/);
    // Visitor didn't opt in (or no viewer at all): the usual closed, click-to-load gate.
    for (const html of [render({}), render({ allowAutoplay: false }), renderProfileDocument(c, { user: { name: "x" } }, { mediaOrigin: MEDIA })]) {
      expect(html).toContain('<details class="embed-gate"><summary');
      expect(html).toMatch(/loading="lazy"/);
    }
    // Owner didn't ask for it: a visitor's setting alone never plays anything.
    const plain = await embed({ provider: "youtube", id: "dQw4w9WgXcQ" });
    const c2 = plain.c;
    expect(renderProfileDocument(c2, { user: { name: "x" } }, { mediaOrigin: MEDIA, viewer: { allowAutoplay: true } })).toContain('<details class="embed-gate"><summary');
    // Spotify has no autoplay flag, so it doesn't open or preload on its own either.
    const sp = await compileLayout(
      { version: 1, containers: [{ id: "v", type: "embed", props: { provider: "spotify", kind: "track", id: "4uLU6hMCjMI75M1A2tKUQC", autoplay: true } }] },
      { hooks: fakeHooks, mediaOrigin: MEDIA },
    );
    expect(renderProfileDocument(sp, { user: { name: "x" } }, { mediaOrigin: MEDIA, viewer: { allowAutoplay: true } })).toContain('<details class="embed-gate"><summary');
  });

  it("bare ids still work, per kind", async () => {
    expect((await embed({ provider: "youtube", kind: "playlist", id: "PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI" })).src).toContain("videoseries?list=PL");
    expect((await embed({ provider: "soundcloud", kind: "playlist", id: "1234567" })).src).toContain("api.soundcloud.com/playlists/1234567");
    expect((await embed({ provider: "youtube", kind: "video", id: " dQw4w9WgXcQ " })).src).toBe("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
  });

  it("an id from the wrong kind or an unknown link is refused with a message", async () => {
    const wrong = await embed({ provider: "youtube", kind: "video", id: "PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI" });
    expect(wrong.src).toBeUndefined();
    expect(wrong.c.frameOrigins).toEqual([]);
    expect(wrong.c.diagnostics[0].message).toContain("isn't a valid YouTube video id");
    const unknown = await embed({ provider: "youtube", id: "https://evil.test/player" });
    expect(unknown.src).toBeUndefined();
    expect(unknown.c.diagnostics[0].message).toContain("isn't a");
  });

  it("an unknown kind falls back to the provider's first kind", async () => {
    expect((await embed({ provider: "vimeo", kind: "playlist", id: "76979871" })).src).toBe("https://player.vimeo.com/video/76979871?dnt=1");
  });
});
