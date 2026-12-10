import { beforeEach, describe, expect, it } from "vitest";
import type { Layout } from "../../src/model.js";
import { BOOT, designAll, call, CONTENT, cookieFrom, fetchContent, inviteLink, join, makeEnv, saveLayout, SITE, type Env, clearFriendships } from "./harness.js";
import { fakeFetch, PNG } from "./net.js";

let env: Env;
let cookie: string;
beforeEach(async () => {
  env = makeEnv();
  env.siteEnv.FETCH = fakeFetch;
  ({ cookie } = await join(env, BOOT, "writer", "correct horse battery", "Writer"));
});

const layout: Layout = {
  version: 1,
  containers: [
    { id: "me", type: "header", placement: { column: "full" } },
    { id: "pic", type: "image", props: { src: "https://pics.test/me.png", alt: "me" } },
    { id: "art", type: "image", props: { src: "media:stars", alt: "stars" } },
    { id: "song", type: "music-player", props: { track: "https://music.test/song.mp3", song: "Helena", artist: "MCR" } },
    { id: "bad", type: "image", props: { src: "https://pics.test/page.html", alt: "not a picture" } },
    { id: "links", type: "links", props: { items: [{ label: "shop", url: "https://bit.ly/shop" }, { label: "zine", url: "https://example.test/zine" }, { label: "art", url: "https://bit.ly/art" }] } },
    { id: "friends", type: "top8" },
  ],
  css: "body { background: url(https://pics.test/me.png); }",
};
const withEmbed: Layout = { version: 1, containers: [{ id: "v", type: "embed", props: { provider: "youtube", id: "dQw4w9WgXcQ" } }] };

async function frameSrc(name = "writer", as = cookie): Promise<string> {
  const html = await (await call(env, "GET", `/u/${name}`, { cookie: as })).text();
  return /<iframe class="profile-frame" src="([^"]+)"/.exec(html)![1].replace(/&#38;/g, "&");
}

describe("saving a profile", () => {
  it("compiles on the server, proxies files, and removes store links found behind redirects", async () => {
    const { status, body } = await saveLayout(env, cookie, layout);
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    const messages = body.diagnostics!.map((d) => d.message).join("\n");
    expect(messages).toMatch(/etsy\.com/);
    expect(messages).toMatch(/couldn't be copied/);
    const row = env.DB.raw.prepare("SELECT layout_json, compiled_json FROM profiles WHERE user_id = 1").get() as { layout_json: string; compiled_json: string };
    expect(JSON.parse(row.layout_json).containers).toHaveLength(7);
    const compiled = row.compiled_json;
    expect(compiled).toContain(`${CONTENT}/m/image/`);
    expect(compiled).toContain(`${CONTENT}/m/audio/`);
    expect(compiled).toContain(`${CONTENT}/s/stars.svg`);
    expect(compiled).not.toContain("pics.test");
    expect(compiled).not.toContain("etsy");
    expect(compiled).toContain("https://bit.ly/real");
    const stats = env.DB.raw.prepare("SELECT domain, action FROM link_stats ORDER BY domain").all();
    expect(stats).toContainEqual({ domain: "etsy.com", action: "blocked" });
    expect(stats).toContainEqual({ domain: "example.test", action: "posted" });
  });

  it("serves the saved profile with real friends, and the proxied files", async () => {
    await saveLayout(env, cookie, layout);
    const res = await fetchContent(env, await frameSrc());
    expect(res.status).toBe(200);
    const doc = await res.text();
    expect(doc).toContain("Writer");
    expect(doc).toContain("Writer has <b>0</b> friends");
    const img = /src="(https:\/\/content\.test\/m\/image\/[^"]+)"/.exec(doc)![1];
    const media = await fetchContent(env, img, undefined, { fetch: (r) => fakeFetch(r) });
    expect(media.status).toBe(200);
    expect(media.headers.get("Content-Type")).toBe("image/png");
    expect(media.headers.get("Content-Security-Policy")).toContain("sandbox");
    expect(new Uint8Array(await media.arrayBuffer())).toEqual(PNG);
    const sticker = await fetchContent(env, `${CONTENT}/s/stars.svg`);
    expect(sticker.headers.get("Content-Type")).toBe("image/svg+xml");
    expect(await sticker.text()).toContain("<svg");
  });

  it("the media proxy only serves addresses that went through a save, as the right kind of file", async () => {
    await saveLayout(env, cookie, layout);
    const compiled = (env.DB.raw.prepare("SELECT compiled_json FROM profiles").get() as { compiled_json: string }).compiled_json;
    const img = /https:\/\/content\.test\/m\/image\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+/.exec(compiled)![0];
    const net = { fetch: (r: Request) => fakeFetch(r) };
    const [, , , , sig, enc] = img.split("/");
    expect((await fetchContent(env, img.replace(`/${sig}/`, `/${sig.slice(0, -2)}AA/`), undefined, net)).status).toBe(404);
    expect((await fetchContent(env, img.replace("/m/image/", "/m/audio/"), undefined, net)).status).toBe(404);
    const other = Buffer.from("https://pics.test/page.html").toString("base64url");
    expect((await fetchContent(env, img.replace(enc, other), undefined, net)).status).toBe(404);
  });

  it("refuses wrong file types and oversized files at view time too", async () => {
    const { signMediaUrl } = await import("../../server/shared/media.js");
    const { deriveKeys } = await import("../../server/shared/crypto.js");
    const keys = await deriveKeys(env.siteEnv.AUTH_SECRET);
    const net = { fetch: (r: Request) => fakeFetch(r) };
    const html = await signMediaUrl(keys.media, CONTENT, "image", "https://pics.test/page.html");
    expect((await fetchContent(env, html, undefined, net)).status).toBe(415);
    const huge = await signMediaUrl(keys.media, CONTENT, "image", "https://pics.test/huge.png");
    expect((await fetchContent(env, huge, undefined, net)).status).toBe(415);
  });

  it("passes audio range requests through for seeking", async () => {
    const { signMediaUrl } = await import("../../server/shared/media.js");
    const { deriveKeys } = await import("../../server/shared/crypto.js");
    const keys = await deriveKeys(env.siteEnv.AUTH_SECRET);
    let sentRange: string | null = null;
    const net = {
      fetch: async (r: Request) => {
        sentRange = r.headers.get("Range");
        return new Response("D3", { status: 206, headers: { "Content-Type": "audio/mpeg", "Content-Range": "bytes 1-2/3", "Accept-Ranges": "bytes" } });
      },
    };
    const url = await signMediaUrl(keys.media, CONTENT, "audio", "https://music.test/song.mp3");
    const res = await fetchContent(env, url, { headers: { Range: "bytes=1-" } }, net);
    expect(sentRange).toBe("bytes=1-");
    expect(res.status).toBe(206);
    expect(res.headers.get("Content-Range")).toBe("bytes 1-2/3");
  });

  it("gives embeds a frame they can play in, and keeps plain profiles script-free", async () => {
    await saveLayout(env, cookie, layout);
    let html = await (await call(env, "GET", "/u/writer", { cookie })).text();
    expect(html).not.toMatch(/sandbox="[^"]*allow-scripts/);
    await saveLayout(env, cookie, withEmbed);
    html = await (await call(env, "GET", "/u/writer", { cookie })).text();
    expect(html).toMatch(/sandbox="[^"]*allow-scripts/);
    const res = await fetchContent(env, await frameSrc());
    const csp = res.headers.get("Content-Security-Policy")!;
    expect(csp).toContain("script-src 'none'");
    expect(csp).toContain("frame-src https://www.youtube-nocookie.com");
    expect(csp).toMatch(/sandbox [^;]*allow-scripts/);
  });

  it("Allow autoplay is on by default, can be turned off in Settings, and reaches the profile frame", async () => {
    const autoLayout: Layout = { version: 1, containers: [{ id: "v", type: "embed", props: { provider: "youtube", id: "dQw4w9WgXcQ", autoplay: true } }] };
    await saveLayout(env, cookie, autoLayout);
    expect(await frameSrc()).toContain("&a=1");
    let doc = await (await fetchContent(env, await frameSrc())).text();
    expect(doc).toContain('<details class="embed-gate" open><summary');
    expect(doc).toContain("autoplay=1");
    let settings = await (await call(env, "GET", "/settings", { cookie })).text();
    expect(settings).toMatch(/name="allow_autoplay" checked>/);

    // An unchecked box isn't sent at all, so an empty form turns it off.
    expect((await call(env, "POST", "/settings/autoplay", { cookie, form: {} })).status).toBe(200);
    settings = await (await call(env, "GET", "/settings", { cookie })).text();
    expect(settings).toMatch(/name="allow_autoplay">/);
    expect(await frameSrc()).not.toContain("&a=1");
    doc = await (await fetchContent(env, await frameSrc())).text();
    expect(doc).toContain('<details class="embed-gate"><summary');
    expect(doc).toMatch(/loading="lazy"/);

    await call(env, "POST", "/settings/autoplay", { cookie, form: { allow_autoplay: "on" } });
    expect(await frameSrc()).toContain("&a=1");
  });

  it("Straighten tilted boxes is off by default, can be turned on in Settings, and reaches the profile frame", async () => {
    const tilted: Layout = { version: 1, containers: [{ id: "note", type: "box", rotate: -6, props: { html: "<p>hi</p>" } }] };
    await saveLayout(env, cookie, tilted);
    expect(await frameSrc()).not.toContain("&r=0");
    let doc = await (await fetchContent(env, await frameSrc())).text();
    expect(doc).toContain("#u-note{rotate:-6deg}");
    expect(doc).not.toContain(".sc-box{rotate:none!important}</style>");
    let settings = await (await call(env, "GET", "/settings", { cookie })).text();
    expect(settings).toMatch(/name="straighten_boxes">/);

    expect((await call(env, "POST", "/settings/accessibility", { cookie, form: { straighten_boxes: "on" } })).status).toBe(200);
    settings = await (await call(env, "GET", "/settings", { cookie })).text();
    expect(settings).toMatch(/name="straighten_boxes" checked>/);
    expect(await frameSrc()).toContain("&r=0");
    doc = await (await fetchContent(env, await frameSrc())).text();
    expect(doc).toContain("<style>.sc-root .sc-box{rotate:none!important}</style>");

    // An unchecked box isn't sent at all, so an empty form turns it off again.
    await call(env, "POST", "/settings/accessibility", { cookie, form: {} });
    expect(await frameSrc()).not.toContain("&r=0");
  });

  it("loads the saved layout back for the editor", async () => {
    let res = await call(env, "GET", "/api/profile", { cookie });
    expect(((await res.json()) as { layout: unknown }).layout).toBeNull();
    await saveLayout(env, cookie, layout);
    res = await call(env, "GET", "/api/profile", { cookie });
    const body = (await res.json()) as { username: string; layout: Layout; data: { user: { name: string } } };
    expect(body.username).toBe("writer");
    expect(body.layout.containers[1].props).toEqual({ src: "https://pics.test/me.png", alt: "me" });
    expect(body.data.user.name).toBe("Writer");
  });

  it("refuses bad saves", async () => {
    expect((await saveLayout(env, "", layout)).status).toBe(401);
    expect((await saveLayout(env, cookie, { nope: true })).status).toBe(400);
    expect((await saveLayout(env, cookie, { ...layout, css: "x".repeat(300 * 1024) })).status).toBe(413);
    const cross = await call(env, "POST", "/api/profile", { cookie, origin: "https://evil.test" });
    expect(cross.status).toBe(403);
    const form = await call(env, "POST", "/api/profile", { cookie, form: { layout: "{}" } });
    expect(form.status).toBe(415);
  });

  it("serves the editor page with its own CSP", async () => {
    designAll(env);
    const res = await call(env, "GET", "/edit", { cookie });
    const csp = res.headers.get("Content-Security-Policy")!;
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toMatch(/script-src[^;]*unsafe/);
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    const html = await res.text();
    expect(html).toContain(`<script src="/static/editor.js`);
    expect(html).not.toMatch(/<script>|<script(?![^>]*\ssrc=)/);
  });
});

describe("friends", () => {
  let pal: string;
  let jo: string;
  beforeEach(async () => {
    pal = (await join(env, await inviteLink(env, cookie, "pal"), "pal", "another good password", "Pal")).cookie;
    jo = (await join(env, await inviteLink(env, cookie, "jo"), "joey", "yet another password", "Jo")).cookie;
    clearFriendships(env);
  });
  const rows = () => env.DB.raw.prepare("SELECT user_id, friend_id, status, top_rank FROM friends ORDER BY user_id, friend_id").all();

  it("request, accept, and both sides see each other", async () => {
    expect(await (await call(env, "GET", "/u/pal", { cookie })).text()).toContain("Add to Friends");
    await call(env, "POST", "/friends/add/pal", { cookie, form: { back: "/u/pal" } });
    expect(await (await call(env, "GET", "/u/pal", { cookie })).text()).toContain("Request sent");
    const palPage = await (await call(env, "GET", "/friends", { cookie: pal })).text();
    expect(palPage).toContain("Friend requests (1)");
    await call(env, "POST", "/friends/respond", { cookie: pal, form: { name: "writer", action: "accept" } });
    expect(rows()).toEqual([
      { user_id: 1, friend_id: 2, status: "accepted", top_rank: null },
      { user_id: 2, friend_id: 1, status: "accepted", top_rank: null },
    ]);
    expect(await (await call(env, "GET", "/u/pal", { cookie })).text()).toMatch(/<span class="ok">Friends<\/span>/);
  });

  it("asking someone who already asked you accepts", async () => {
    await call(env, "POST", "/friends/add/pal", { cookie });
    await call(env, "POST", "/friends/add/writer", { cookie: pal });
    expect(rows().every((r) => (r as { status: string }).status === "accepted")).toBe(true);
  });

  it("decline and cancel remove only the request", async () => {
    await call(env, "POST", "/friends/add/pal", { cookie });
    await call(env, "POST", "/friends/respond", { cookie: pal, form: { name: "writer", action: "decline" } });
    expect(rows()).toEqual([]);
    await call(env, "POST", "/friends/add/pal", { cookie });
    await call(env, "POST", "/friends/remove", { cookie, form: { name: "pal" } });
    expect(rows()).toEqual([]);
  });

  it("someone can't accept a request they sent themselves", async () => {
    await call(env, "POST", "/friends/add/pal", { cookie });
    await call(env, "POST", "/friends/respond", { cookie, form: { name: "pal", action: "accept" } });
    expect(rows()).toEqual([{ user_id: 1, friend_id: 2, status: "pending", top_rank: null }]);
  });

  it("removing a friend ends it both ways", async () => {
    await call(env, "POST", "/friends/add/pal", { cookie });
    await call(env, "POST", "/friends/add/writer", { cookie: pal });
    await call(env, "POST", "/friends/remove", { cookie: pal, form: { name: "writer" } });
    expect(rows()).toEqual([]);
  });

  it("the Top 8 order shows on the profile", async () => {
    for (const [name, c] of [["pal", pal], ["joey", jo]] as const) {
      await call(env, "POST", `/friends/add/${name}`, { cookie });
      await call(env, "POST", "/friends/add/writer", { cookie: c });
    }
    await saveLayout(env, cookie, { version: 1, containers: [{ id: "friends", type: "top8" }] });
    let doc = await (await fetchContent(env, await frameSrc())).text();
    expect(doc.indexOf(">Pal<")).toBeLessThan(doc.indexOf(">Jo<"));
    await call(env, "POST", "/friends/top8", { cookie, form: { top1: "joey", top2: "pal", top3: "joey" } });
    doc = await (await fetchContent(env, await frameSrc())).text();
    expect(doc.indexOf(">Jo<")).toBeLessThan(doc.indexOf(">Pal<"));
    expect(doc).toContain(`href="${SITE}/u/joey" target="_top"`);
    // Picking only some friends shows only those (issue 43), while the count stays the full total.
    await call(env, "POST", "/friends/top8", { cookie, form: { top1: "joey" } });
    doc = await (await fetchContent(env, await frameSrc())).text();
    expect(doc).toContain(">Jo<");
    expect(doc).not.toContain(">Pal<");
    expect(doc).toContain("has <b>2</b> friends.");
    // Clearing every pick goes back to showing everyone.
    await call(env, "POST", "/friends/top8", { cookie, form: {} });
    doc = await (await fetchContent(env, await frameSrc())).text();
    expect(doc).toContain(">Pal<");
    expect(doc).toContain(">Jo<");
    // Ranking a non-friend does nothing.
    await call(env, "POST", "/friends/top8", { cookie: pal, form: { top1: "joey" } });
    expect(rows().filter((r) => (r as { user_id: number }).user_id === 2)).toEqual([{ user_id: 2, friend_id: 1, status: "accepted", top_rank: null }]);
  });

  it("friend-of pages, the add confirmation page, and refusing yourself", async () => {
    expect(await (await call(env, "GET", "/friends/add/pal", { cookie })).text()).toContain("Send Pal a friend request?");
    expect(await (await call(env, "GET", "/friends/add/writer", { cookie })).text()).toContain("That's you!");
    await call(env, "POST", "/friends/add/writer", { cookie });
    expect(rows()).toEqual([]);
    expect((await call(env, "GET", "/friends/of/pal", { cookie })).status).toBe(200);
    expect((await call(env, "GET", "/friends/of/nobody", { cookie })).status).toBe(404);
  });

  it("only goes back to same-site pages after a form", async () => {
    const res = await call(env, "POST", "/friends/add/pal", { cookie, form: { back: "//evil.test/x" } });
    expect(res.headers.get("Location")).toBe("/u/pal");
    const res2 = await call(env, "POST", "/friends/add/joey", { cookie, form: { back: "https://evil.test" } });
    expect(res2.headers.get("Location")).toBe("/u/joey");
  });

  it("deleting an account removes its friendships", async () => {
    await call(env, "POST", "/friends/add/pal", { cookie });
    await call(env, "POST", "/friends/add/writer", { cookie: pal });
    env.DB.raw.prepare("DELETE FROM users WHERE username = 'pal'").run();
    expect(rows()).toEqual([]);
    void cookieFrom;
  });
});
