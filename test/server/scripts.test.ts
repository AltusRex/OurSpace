import { beforeEach, describe, expect, it } from "vitest";
import site from "../../server/site/index.js";
import type { Layout } from "../../src/model.js";
import { BOOT, designAll, call, CONTENT, fetchContent, inviteLink, join, makeEnv, saveLayout, SITE, type Env } from "./harness.js";

let env: Env;
let admin: string;
let pal: string;
beforeEach(async () => {
  env = makeEnv();
  admin = (await join(env, BOOT, "writer", "correct horse battery", "Writer Person")).cookie;
  pal = (await join(env, await inviteLink(env, admin, "pal"), "pal", "another good password", "Pal Friend")).cookie;
});

const game: Layout = {
  version: 1,
  containers: [
    { id: "star", type: "box", props: { html: "<p>*</p>" } },
    { id: "scores", type: "high-scores", props: { count: 5 } },
  ],
  script: '--@interactable\nbox("star"):on("click", function() scores.submit(1) end)\nprint("</div><script>alert(1)</script>")\n',
};

const q = (sql: string, ...args: (string | number)[]) => env.DB.raw.prepare(sql).all(...args);
const setting = (key: string, value: string) => env.DB.raw.prepare("INSERT OR REPLACE INTO site_settings (key, value, updated_at) VALUES (?, ?, 0)").run(key, value);

async function frameSrc(name = "writer", as = admin): Promise<{ html: string; src: string }> {
  const html = await (await call(env, "GET", `/u/${name}`, { cookie: as })).text();
  return { html, src: /<iframe class="profile-frame" src="([^"]+)"/.exec(html)![1].replace(/&#38;/g, "&") };
}

function postScore(cookie: string | undefined, name: string, body: string, type = "application/json", origin: string | null = SITE) {
  const headers = new Headers({ "Content-Type": type });
  if (cookie) headers.set("Cookie", cookie);
  if (origin) headers.set("Origin", origin);
  return site.fetch(new Request(`${SITE}/u/${name}/scores`, { method: "POST", headers, body }), env.siteEnv);
}

describe("profile scripts", () => {
  it("saves a script and serves it with the runtime, escaped, under a locked-down CSP", async () => {
    const { status, body } = await saveLayout(env, admin, game);
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    const { html, src } = await frameSrc();
    // The profile frame gets scripts, but never the same-origin flag without an embed.
    expect(html).toMatch(/sandbox="[^"]*allow-scripts/);
    expect(html).not.toContain("allow-same-origin");
    const res = await fetchContent(env, src);
    const doc = await res.text();
    const csp = res.headers.get("Content-Security-Policy")!;
    expect(csp).toContain(`script-src ${CONTENT}/rt/lua-runtime.js`);
    expect(csp).toContain("worker-src blob:");
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toMatch(/sandbox [^;]*allow-scripts/);
    expect(csp).not.toContain("allow-same-origin");
    expect(doc).toContain(`<script src="${CONTENT}/rt/lua-runtime.js" defer></script>`);
    expect(doc).toContain('data-interactable="1"');
    // The script is text in an attribute: it can't close the tag or open a <script>.
    expect(doc.match(/<script/g)).toHaveLength(1);
    expect(doc).not.toContain("<script>alert");
    expect(doc).toContain('class="high-scores"');
  });

  it("serves a profile without its script when scripting is switched off", async () => {
    await saveLayout(env, admin, game);
    setting("scripting_enabled", "0");
    const { html, src } = await frameSrc();
    expect(html).not.toContain("allow-scripts");
    const res = await fetchContent(env, src);
    expect(res.headers.get("Content-Security-Policy")).toContain("script-src 'none'");
    expect(await res.text()).not.toContain("<script");
    expect((await postScore(pal, "writer", '{"score":5}')).status).toBe(403);
  });

  it("refuses scripts over the size limit", async () => {
    setting("script_max_kb", "1");
    const { body } = await saveLayout(env, admin, { ...game, script: `-- ${"x".repeat(2000)}` });
    expect(body.diagnostics!.map((d) => d.message).join("\n")).toMatch(/script/i);
    const row = env.DB.raw.prepare("SELECT compiled_json FROM profiles WHERE user_id = 1").get() as { compiled_json: string };
    expect(JSON.parse(row.compiled_json).script).toBeFalsy();
  });

  it("unlocks scripting after enough friends for members, and always for admins and inviters", async () => {
    setting("script_unlock_friends", "2");
    const denied = await saveLayout(env, pal, game);
    expect(denied.status).toBe(403);
    expect(denied.body.error).toMatch(/2 friends/);
    // Without a script, the layout still saves.
    expect((await saveLayout(env, pal, { ...game, script: "" })).status).toBe(200);
    expect((await saveLayout(env, admin, game)).status).toBe(200);

    const palId = (env.DB.raw.prepare("SELECT id FROM users WHERE username = 'pal'").get() as { id: number }).id;
    const add = env.DB.raw.prepare("INSERT INTO friends (user_id, friend_id, status, created_at) VALUES (?, ?, 'accepted', 0)");
    // Pal's inviter (the admin) is already a friend: one of the two needed.
    expect((await saveLayout(env, pal, game)).status).toBe(403);
    const joey = (await join(env, await inviteLink(env, admin, "joey"), "joey", "yet another password")).cookie;
    add.run(palId, 3);
    expect((await saveLayout(env, pal, game)).status).toBe(200);

    expect((await saveLayout(env, joey, game)).status).toBe(403);
    await call(env, "POST", "/admin/inviter", { cookie: admin, form: { username: "joey", on: "1" } });
    expect((await saveLayout(env, joey, game)).status).toBe(200);
  });
});

describe("high scores", () => {
  it("keeps each visitor's best score, with their full display name", async () => {
    await saveLayout(env, admin, game);
    let res = await postScore(pal, "writer", '{"score":12}');
    expect(res.status).toBe(200);
    expect(((await res.json()) as { top: unknown[] }).top).toEqual([{ name: "Pal Friend", score: 12 }]);
    await postScore(pal, "writer", '{"score":3}');
    res = await postScore(admin, "writer", '{"score":40}');
    expect(((await res.json()) as { top: unknown[] }).top).toEqual([
      { name: "Writer Person", score: 40 },
      { name: "Pal Friend", score: 12 },
    ]);
    const doc = await (await fetchContent(env, (await frameSrc()).src)).text();
    expect(doc).toMatch(/Writer Person[\s\S]*40[\s\S]*Pal Friend[\s\S]*12/);
  });

  it("rejects bad scores, strangers, forms and other sites", async () => {
    expect((await postScore(undefined, "writer", '{"score":1}')).status).toBe(401);
    expect((await postScore(pal, "nobody", '{"score":1}')).status).toBe(404);
    expect((await postScore(pal, "writer", "score=1", "application/x-www-form-urlencoded")).status).toBe(415);
    expect((await postScore(pal, "writer", "{nope")).status).toBe(400);
    for (const s of ['"1"', "1.5", "1e12", "null", '"Infinity"']) expect((await postScore(pal, "writer", `{"score":${s}}`)).status, s).toBe(400);
    expect((await postScore(pal, "writer", '{"score":1}', "application/json", "https://evil.test")).status).toBe(403);
    expect(q("SELECT * FROM scores")).toHaveLength(0);
  });

  it("limits how often one visitor can submit, and lets the owner clear the board", async () => {
    setting("score_submits_per_hour", "3");
    for (let i = 1; i <= 3; i++) expect((await postScore(pal, "writer", `{"score":${i}}`)).status).toBe(200);
    expect((await postScore(pal, "writer", '{"score":99}')).status).toBe(429);
    expect(q("SELECT score FROM scores")).toEqual([{ score: 3 }]);
    // Clearing is the owner's own board only.
    await call(env, "POST", "/scores/clear", { cookie: pal });
    expect(q("SELECT score FROM scores")).toHaveLength(1);
    await call(env, "POST", "/scores/clear", { cookie: admin });
    expect(q("SELECT score FROM scores")).toHaveLength(0);
  });
});

describe("admin settings", () => {
  it("only admins can change them, and values are clamped", async () => {
    expect((await call(env, "POST", "/admin/settings", { cookie: pal, form: { script_max_kb: "999" } })).status).toBe(404);
    const res = await call(env, "POST", "/admin/settings", {
      cookie: admin,
      form: { scripting_enabled: "1", script_max_kb: "999", script_flashes: "50", script_strikes: "-4", script_unlock_friends: "abc" },
    });
    expect(res.status).toBe(303);
    const saved = Object.fromEntries((q("SELECT key, value FROM site_settings") as { key: string; value: string }[]).map((r) => [r.key, r.value]));
    expect(saved.script_max_kb).toBe("256");
    expect(saved.script_flashes).toBe("10");
    expect(saved.script_strikes).toBe("1");
    expect(saved.script_unlock_friends).toBe("0");
    const page = await (await call(env, "GET", "/admin", { cookie: admin })).text();
    expect(page).toContain('id="settings"');
  });
});

describe("site assets after a deploy", () => {
  it("tags the site script with its content, so a new deploy is never served from an old cache", async () => {
    const { ASSET_VERSION } = await import("../../server/site/views.js");
    expect(ASSET_VERSION).not.toBe("1");
    designAll(env);
    const page = await (await call(env, "GET", "/edit", { cookie: admin })).text();
    expect(page).toContain(`/static/editor.js?v=${ASSET_VERSION}`);
  });

  it("makes browsers check for a new editor bundle every time", async () => {
    let seen: Headers | undefined;
    env.siteEnv.ASSETS = {
      fetch: async (r: Request) => {
        seen = r.headers;
        return new Response("x", { headers: { ETag: '"abc"', "Content-Type": "text/javascript" } });
      },
    };
    const res = await site.fetch(new Request(`${SITE}/static/editor.js?v=1`, { headers: { "If-None-Match": '"abc"' } }), env.siteEnv);
    expect(res.headers.get("Cache-Control")).toBe("no-cache");
    expect(seen?.get("If-None-Match")).toBe('"abc"');
  });
});

describe("scripts on boxes and My boxes", () => {
  const boxScripted: Layout = { version: 1, containers: [{ id: "spin", type: "box", props: { html: "<p>hi</p>" }, script: 'self:on("click", function() self:spin(360, 1) end)' }] };
  const api = (cookie: string | undefined, path: string, body?: unknown, origin: string | null = SITE) => {
    const headers = new Headers({ "Content-Type": "application/json" });
    if (cookie) headers.set("Cookie", cookie);
    if (origin && body !== undefined) headers.set("Origin", origin);
    return site.fetch(new Request(SITE + path, body === undefined ? { headers } : { method: "POST", headers, body: JSON.stringify(body) }), env.siteEnv);
  };

  it("serves a profile whose only script is on a box", async () => {
    expect((await saveLayout(env, admin, boxScripted)).status).toBe(200);
    const { html, src } = await frameSrc();
    expect(html).toMatch(/sandbox="[^"]*allow-scripts/);
    const doc = await (await fetchContent(env, src)).text();
    expect(doc).toContain("data-boxes=");
    expect(doc).toContain(`<script src="${CONTENT}/rt/lua-runtime.js" defer></script>`);
  });

  it("counts box scripts toward the scripting unlock", async () => {
    setting("script_unlock_friends", "2");
    expect((await saveLayout(env, pal, boxScripted)).status).toBe(403);
    expect((await api(pal, "/api/boxes", { name: "spinner", box: boxScripted.containers[0] })).status).toBe(403);
  });

  it("saves, lists and deletes a member's own boxes", async () => {
    const res = await api(pal, "/api/boxes", { name: "  My spinner\u0007 ", box: boxScripted.containers[0] });
    expect(res.status).toBe(200);
    const { box } = (await res.json()) as { box: { id: string; name: string } };
    expect(box.name).toBe("My spinner");
    const mine = (await (await api(pal, "/api/boxes")).json()) as { boxes: { id: string; box: { script: string } }[] };
    expect(mine.boxes).toHaveLength(1);
    expect(mine.boxes[0].box.script).toContain("self:spin");
    // Nobody else sees them or can delete them.
    expect(((await (await api(admin, "/api/boxes")).json()) as { boxes: unknown[] }).boxes).toEqual([]);
    await api(admin, `/api/boxes/${box.id}/delete`, {});
    expect(q("SELECT id FROM saved_boxes")).toHaveLength(1);
    await api(pal, `/api/boxes/${box.id}/delete`, {});
    expect(q("SELECT id FROM saved_boxes")).toHaveLength(0);
  });

  it("refuses junk, strangers, other sites and too many boxes", async () => {
    const good = { id: "a", type: "box" };
    expect((await api(undefined, "/api/boxes", { name: "x", box: good })).status).toBe(401);
    expect((await api(pal, "/api/boxes", { name: "x", box: good }, "https://evil.test")).status).toBe(403);
    for (const bad of [
      { name: "", box: good },
      { name: "x", box: { id: "Bad Id", type: "box" } },
      { name: "x", box: { id: "a", type: "nope" } },
      { name: "x", box: { id: "a", type: "box", script: 5 } },
      { name: "x", box: [good] },
      { name: "x", box: { ...good, children: [{ id: "b", type: "box", children: [{ id: "c", type: "box", children: [{ id: "d", type: "box", children: [{ id: "e", type: "box" }] }] }] }] } },
    ])
      expect((await api(pal, "/api/boxes", bad)).status, JSON.stringify(bad)).toBe(400);
    expect((await api(pal, "/api/boxes", { name: "x", box: { ...good, props: { html: "x".repeat(70 * 1024) } } })).status).toBe(413);
    for (let i = 0; i < 50; i++) await api(pal, "/api/boxes", { name: `b${i}`, box: good });
    expect((await api(pal, "/api/boxes", { name: "one more", box: good })).status).toBe(409);
  });
});
