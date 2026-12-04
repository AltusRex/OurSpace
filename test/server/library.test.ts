/** The shared block library. */
import { beforeEach, describe, expect, it } from "vitest";
import site from "../../server/site/index.js";
import { boxText } from "../../server/site/library.js";
import { BOOT, call, inviteLink, join, makeEnv, saveLayout, SITE, type Env } from "./harness.js";

let env: Env;
let writer: string;
let pal: string;
beforeEach(async () => {
  env = makeEnv();
  writer = (await join(env, BOOT, "writer", "correct horse battery", "Writer")).cookie;
  pal = (await join(env, await inviteLink(env, writer, "pal"), "pal", "another good password", "Pal")).cookie;
});

const db = () => env.DB.raw;
const api = async (cookie: string, method: string, path: string, body?: unknown) => {
  const res = await site.fetch(
    new Request(SITE + path, { method, headers: { Cookie: cookie, Origin: SITE, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }),
    env.siteEnv,
  );
  return { status: res.status, body: (await res.json()) as any };
};
const star = { id: "star", type: "box", title: "Star", props: { html: "<p>★ hi</p>" }, style: { color: "gold" }, effects: { idle: "spin" } };
const share = (cookie: string, box: unknown = star, name = "Spinning star", description = "A star that spins") => api(cookie, "POST", "/api/library", { name, description, box });

describe("block library", () => {
  it("shares a box, lists it for everyone, and adds count each person once", async () => {
    const r = await share(writer);
    expect(r.status).toBe(200);
    const id = r.body.id;
    const list = await api(pal, "GET", "/api/library");
    expect(list.body.blocks).toEqual([
      { id, name: "Spinning star", description: "A star that spins", author: "Writer", authorUrl: "/u/writer", script: false, uses: 0, mine: false, box: star },
    ]);
    await api(pal, "POST", `/api/library/${id}/use`, {});
    await api(pal, "POST", `/api/library/${id}/use`, {});
    await api(writer, "POST", `/api/library/${id}/use`, {});
    expect((await api(pal, "GET", `/api/library/${id}`)).body.block.uses).toBe(1);
    const page = await (await call(env, "GET", "/library", { cookie: pal })).text();
    expect(page).toContain("Spinning star");
    expect(page).toContain(`href="/edit?block=${id}"`);
    expect(page).toContain("used by 1 person");
    expect(page).not.toContain("Take down");
  });

  it("searches names, descriptions and authors, with LIKE wildcards taken literally", async () => {
    await share(writer, star, "Spinning star", "twirly");
    await share(pal, { ...star, id: "pal" }, "100% glitter", "sparkly");
    const names = async (q: string) => (await api(pal, "GET", `/api/library?q=${encodeURIComponent(q)}`)).body.blocks.map((b: any) => b.name);
    expect(await names("twirl")).toEqual(["Spinning star"]);
    expect(await names("pal")).toEqual(["100% glitter"]);
    expect(await names("%")).toEqual(["100% glitter"]);
    expect(await names("_")).toEqual([]);
  });

  it("refuses junk, non-boxes, hustle anywhere in the block, and uploads that belong to the author", async () => {
    expect((await share(writer, { id: "x", type: "nope" })).status).toBe(400);
    expect((await share(writer, { id: "Bad Id", type: "box" })).status).toBe(400);
    expect((await share(writer, star, "  ")).status).toBe(400);
    expect((await share(writer, star, "Buy my stickers")).body.error).toContain("asks people to buy something");
    expect((await share(writer, { ...star, props: { html: "<p>tip jar: venmo me</p>" } })).body.error).toMatch(/^Something in the block/);
    expect((await share(writer, { ...star, script: 'self:set_text("donate to my patreon")' })).status).toBe(400);
    expect((await share(writer, { id: "pic", type: "image", props: { src: "media:photo-3" } })).body.error).toContain("photos or songs you uploaded");
    expect(db().prepare("SELECT COUNT(*) AS n FROM shared_blocks").get()).toEqual({ n: 0 });
  });

  it("flags blocks with scripts and needs scripting unlocked to share one", async () => {
    db().prepare("INSERT INTO site_settings (key, value, updated_at) VALUES ('script_unlock_friends', '5', 0)").run();
    const scripted = { ...star, script: 'self:spin(360, 1)' };
    expect((await share(pal, scripted)).status).toBe(403);
    const r = await share(writer, scripted); // admins can always script
    expect(r.status).toBe(200);
    expect((await api(pal, "GET", `/api/library/${r.body.id}`)).body.block.script).toBe(true);
  });

  it("only the author or an admin takes a block down, and it goes with the account", async () => {
    const id = (await share(pal)).body.id;
    expect((await api(writer, "POST", `/api/library/${id}/delete`, {})).status).toBe(200); // writer is the admin
    const id2 = (await share(pal)).body.id;
    expect((await api(pal, "POST", `/api/library/${id2}/delete`, {})).status).toBe(200);
    const id3 = (await share(writer)).body.id;
    expect((await api(pal, "POST", `/api/library/${id3}/delete`, {})).status).toBe(404);
    await share(pal);
    db().prepare("DELETE FROM users WHERE username = 'pal'").run();
    expect(db().prepare("SELECT author_id FROM shared_blocks").all()).toEqual([{ author_id: 1 }]);
  });

  it("caps how many one member shares", async () => {
    for (let i = 0; i < 10; i++) expect((await share(pal, star, `b${i}`)).status).toBe(200);
    expect((await share(pal, star, "eleven")).status).toBe(429);
  });

  it("an added block is compiled again for whoever saves it", async () => {
    const evil = { id: "evil", type: "box", props: { html: '<p onclick="alert(1)">hi</p><script>alert(2)</script>' } };
    const id = (await share(writer, evil, "Evil")).body.id;
    const { block } = (await api(pal, "GET", `/api/library/${id}`)).body;
    const saved = await saveLayout(env, pal, { version: 1, containers: [block.box] });
    expect(saved.status).toBe(200);
    const compiled = (db().prepare("SELECT compiled_json FROM profiles WHERE user_id = 2").get() as { compiled_json: string }).compiled_json;
    expect(compiled).not.toContain("onclick");
    expect(compiled).not.toContain("<script");
  });

  it("collects every bit of text in a block for the hustle check", () => {
    expect(boxText({ id: "a", type: "group", title: "T", props: {}, children: [{ id: "b", type: "links", props: { items: [{ label: "my shop", href: "https://x.test" }] } }, { id: "c", type: "box", props: { html: "<b>bold</b>" }, script: `print("hey")` }] } as any)).toBe(
      "T\nmy shop\nhttps://x.test\n bold \nhey",
    );
  });
});
