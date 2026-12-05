import { beforeEach, describe, expect, it } from "vitest";
import { allowedFrameOrigins, EMBED_SETTINGS, loadSettings } from "../../server/shared/settings.js";
import { EMBED_PROVIDERS } from "../../src/containers.js";
import { BOOT, call, fetchContent, inviteLink, join, makeEnv, saveLayout, type Env } from "./harness.js";

let env: Env, cookie: string;
beforeEach(async () => {
  env = makeEnv();
  ({ cookie } = await join(env, BOOT, "owner", "password for testing", "Owner"));
});

const layout = {
  version: 1,
  containers: [
    { id: "yt", type: "embed", props: { provider: "youtube", id: "dQw4w9WgXcQ" } },
    { id: "tt", type: "embed", props: { provider: "tiktok", id: "6718335390845095173" } },
  ],
};
const allOn = () => Object.fromEntries(EMBED_SETTINGS.map((s) => [s.key, "1"]));
const switchEmbeds = (form: Record<string, string>, session = cookie, origin?: string) => call(env, "POST", "/admin/embed-settings", { cookie: session, origin, form });

async function view() {
  const html = await (await call(env, "GET", "/u/owner", { cookie })).text();
  const m = /<iframe class="profile-frame" src="([^"]+)"/.exec(html);
  if (!m) throw new Error("no frame");
  const res = await fetchContent(env, m[1].replace(/&#38;/g, "&"));
  return { page: html, csp: res.headers.get("Content-Security-Policy") ?? "", doc: await res.text() };
}

describe("embed site switches", () => {
  it("every site has a switch, on by default", async () => {
    expect(EMBED_SETTINGS.map((s) => s.key).sort()).toEqual(Object.keys(EMBED_PROVIDERS).map((n) => `embed_${n}`).sort());
    expect((await loadSettings(env.DB)).embedsOff).toEqual([]);
  });

  it("only admins can switch, from the site's own origin", async () => {
    const other = await join(env, await inviteLink(env, cookie), "other", "password for testing");
    expect((await switchEmbeds({ ...allOn(), embed_tiktok: "0" }, other.cookie)).status).toBe(404);
    expect((await switchEmbeds({ ...allOn(), embed_tiktok: "0" }, cookie, "https://evil.test")).status).toBe(403);
    expect((await loadSettings(env.DB)).embedsOff).toEqual([]);
    const admin = await (await call(env, "GET", "/admin", { cookie })).text();
    expect(admin).toContain("Embed sites");
    expect(admin).toContain('name="embed_tiktok" value="1" checked');
  });

  it("switching a site off hides its players and drops it from the CSP; switching back restores them", async () => {
    expect((await saveLayout(env, cookie, layout)).status).toBe(200);
    let v = await view();
    expect(v.csp).toContain("https://www.tiktok.com");
    expect(v.doc).toContain("tiktok.com/player/v1/");

    const { embed_tiktok: _, ...rest } = allOn();
    expect((await switchEmbeds(rest)).status).toBe(303);
    expect((await loadSettings(env.DB)).embedsOff).toEqual(["tiktok"]);
    v = await view();
    expect(v.csp).not.toContain("tiktok.com");
    expect(v.csp).toContain("https://www.youtube-nocookie.com");
    expect(v.doc).not.toContain("tiktok.com/player");
    expect(v.doc).toContain("TikTok players are switched off");
    expect(v.doc).toContain("youtube-nocookie.com/embed/dQw4w9WgXcQ");

    // Saving while it's off keeps the embed and warns.
    const saved = await saveLayout(env, cookie, layout);
    expect(saved.status).toBe(200);
    expect(JSON.stringify(saved.body)).toContain("switched off");

    await switchEmbeds(allOn());
    v = await view();
    expect(v.csp).toContain("https://www.tiktok.com");
    expect(v.doc).toContain("tiktok.com/player/v1/6718335390845095173");
  });

  it("with every framed site off, the profile page drops the frame permissions from its sandbox", async () => {
    expect((await saveLayout(env, cookie, { version: 1, containers: [layout.containers[0]] })).status).toBe(200);
    expect((await view()).page).toMatch(/sandbox="[^"]*allow-same-origin/);
    await switchEmbeds({ ...allOn(), embed_youtube: "0" });
    const v = await view();
    expect(v.page).not.toMatch(/sandbox="[^"]*allow-same-origin/);
    expect(v.csp).not.toContain("youtube");
  });

  it("allowedFrameOrigins keeps unrelated origins", () => {
    expect(allowedFrameOrigins(["https://open.spotify.com", "https://www.tiktok.com"], ["tiktok"])).toEqual(["https://open.spotify.com"]);
    expect(allowedFrameOrigins(["https://open.spotify.com"], [])).toEqual(["https://open.spotify.com"]);
  });
});
