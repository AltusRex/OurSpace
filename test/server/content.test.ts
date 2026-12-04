import { beforeEach, describe, expect, it } from "vitest";
import { compileLayout } from "../../src/compile.js";
import { classicLayout } from "../fixtures/classic-layout.js";
import { fakeHooks } from "../helpers.js";
import { BOOT, call, CONTENT, fetchContent, join, makeEnv, type Env } from "./harness.js";

let env: Env;
let cookie: string;
beforeEach(async () => {
  env = makeEnv();
  ({ cookie } = await join(env, BOOT, "writer", "correct horse battery", "Writer <3"));
});

async function frameSrc(name = "writer"): Promise<string> {
  const html = await (await call(env, "GET", `/u/${name}`, { cookie })).text();
  const m = /<iframe class="profile-frame" src="([^"]+)"/.exec(html);
  if (!m) throw new Error("no frame");
  return m[1].replace(/&#38;/g, "&");
}

describe("profile pages", () => {
  it("frame the profile from the content origin in a script-free sandbox", async () => {
    const html = await (await call(env, "GET", "/u/writer", { cookie })).text();
    expect(html).toContain(`sandbox="allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation"`);
    expect(html).not.toMatch(/sandbox="[^"]*allow-scripts/);
    expect(html).not.toMatch(/sandbox="[^"]*allow-same-origin/);
    expect(await frameSrc()).toMatch(new RegExp(`^${CONTENT}/writer\\?e=\\d+&s=[A-Za-z0-9_-]{43}(&a=1)?$`));
  });

  it("redirects mixed-case names and 404s unknown ones", async () => {
    expect((await call(env, "GET", "/u/Writer", { cookie })).headers.get("Location")).toBe("/u/writer");
    expect((await call(env, "GET", "/u/nobody", { cookie })).status).toBe(404);
  });
});

describe("content Worker", () => {
  it("serves a placeholder with a locked-down CSP until a layout is saved", async () => {
    const res = await fetchContent(env, await frameSrc());
    expect(res.status).toBe(200);
    const csp = res.headers.get("Content-Security-Policy")!;
    expect(csp).toContain("frame-ancestors https://site.test");
    expect(csp).toMatch(/sandbox$/);
    expect(csp).not.toContain("script-src");
    const html = await res.text();
    expect(html).toContain("Writer &#60;3");
  });

  it("renders the stored compiled layout with the profile headers", async () => {
    const compiled = await compileLayout(classicLayout, { hooks: fakeHooks, mediaOrigin: CONTENT });
    env.DB.raw.prepare("UPDATE profiles SET compiled_json = ? WHERE user_id = 1").run(JSON.stringify(compiled));
    const res = await fetchContent(env, await frameSrc());
    expect(res.status).toBe(200);
    const csp = res.headers.get("Content-Security-Policy")!;
    expect(csp).toContain("script-src 'none'");
    expect(csp).toContain("frame-ancestors https://site.test");
    const html = await res.text();
    expect(html).toContain("sc-root");
    expect(html).not.toContain("<script");
  });

  it("refuses unsigned, tampered, expired and borrowed URLs", async () => {
    const good = new URL(await frameSrc());
    const e = good.searchParams.get("e")!;
    const s = good.searchParams.get("s")!;
    expect((await fetchContent(env, `${CONTENT}/writer`)).status).toBe(403);
    expect((await fetchContent(env, `${CONTENT}/writer?e=${e}&s=${s.slice(0, -2)}AA`)).status).toBe(403);
    expect((await fetchContent(env, `${CONTENT}/writer?e=${Number(e) + 3600}&s=${s}`)).status).toBe(403);
    expect((await fetchContent(env, `${CONTENT}/writer?e=1000&s=${s}`)).status).toBe(403);
    // A signature for one profile doesn't open another.
    env.DB.raw.prepare("INSERT INTO users (username, display_name, pw_scheme, pw_salt, pw_hash, created_at) VALUES ('other', 'O', 1, '', '', 0)").run();
    expect((await fetchContent(env, `${CONTENT}/other?e=${e}&s=${s}`)).status).toBe(403);
  });

  it("only serves GET and HEAD", async () => {
    const res = await (await import("../../server/content/index.js")).default.fetch(new Request(await frameSrc(), { method: "POST" }), env.contentEnv);
    expect(res.status).toBe(405);
  });
});
