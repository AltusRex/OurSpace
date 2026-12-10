/** "Steal this!" and "Join this!" on profiles (server/site/steal.ts). */
import { beforeEach, describe, expect, it } from "vitest";
import type { Layout } from "../../src/model.js";
import { SCRIPT_STARTERS } from "../../src/script/starters.js";
import { BOOT, call, fetchContent, inviteLink, join, makeEnv, saveLayout, SITE, type Env } from "./harness.js";

let env: Env;
let writer: string; // the owner (and the admin)
let pal: string; // writer's friend
let stranger: string; // invited by writer, then unfriended: not writer's friend
beforeEach(async () => {
  env = makeEnv();
  writer = (await join(env, BOOT, "writer", "correct horse battery", "Writer")).cookie;
  pal = (await join(env, await inviteLink(env, writer, "pal"), "pal", "another good password", "Pal")).cookie;
  stranger = (await join(env, await inviteLink(env, writer, "stranger"), "stranger", "a third good password", "Stranger")).cookie;
  await call(env, "POST", "/friends/remove", { cookie: writer, form: { name: "stranger" } });
});

const host = SCRIPT_STARTERS["star-board-host"];
const layout: Layout = {
  version: 1,
  css: "#fancy { color: hotpink; }",
  script: "-- the whole page\nevery(1, function() end)\n",
  theme: { accent: "#ff00aa" },
  containers: [
    { id: "me", type: "header" },
    { id: "about", type: "blurbs", props: { aboutMe: "<p>my private-ish words</p>", meet: "<p>you</p>" }, script: "self:spin(10, 1)" },
    { id: "pals", type: "top8", title: "My friends" },
    { id: "network", type: "box", props: { html: '<p class="network">Writer is in your extended network</p>' } },
    { id: "starter", type: "box", title: "My box", props: { html: "<p>Write anything here. <b>HTML</b> works.</p>" } },
    { id: "fancy", type: "box", title: "Fancy", props: { html: '<p>sparkle <img src="media:stars" alt="stars"></p>' }, script: "self:spin(360, 1)" },
    { id: "kept", type: "box", title: "Kept", noSteal: true, props: { html: "<p>mine only</p>" } },
    { id: "shop", type: "box", title: "Shop", props: { html: "<p>tip jar: venmo me</p>" } },
    { id: "draft", type: "box", title: "Draft", hidden: true, props: { html: "<p>secret draft</p>" } },
    { id: "star-zone", type: "group", title: "Star zone", children: host.boxes.map((b) => (b.id === host.scriptBox ? { ...b, script: host.script } : b)) as any },
  ],
};

const text = async (cookie: string, path: string) => (await call(env, "GET", path, { cookie })).text();
const post = (cookie: string, path: string, form: Record<string, string> = {}) => call(env, "POST", path, { cookie, form });
const saved = (user: string) =>
  (env.DB.raw.prepare("SELECT s.name, s.box_json FROM saved_boxes s JOIN users u ON u.id = s.user_id WHERE u.username = ? ORDER BY s.id").all(user) as { name: string; box_json: string }[]).map((r) => ({
    name: r.name,
    box: JSON.parse(r.box_json),
  }));
async function frameSrc(name: string, as: string): Promise<string> {
  const html = await text(as, `/u/${name}`);
  return /<iframe class="profile-frame" src="([^"]+)"/.exec(html)![1].replace(/&#38;/g, "&");
}

describe("Steal this!", () => {
  beforeEach(async () => {
    expect((await saveLayout(env, writer, layout)).status).toBe(200);
  });

  it("shows the buttons to visitors, never to the owner, and they open the main site", async () => {
    const src = await frameSrc("writer", pal);
    expect(src).toContain("&t=1");
    expect(await text(pal, "/u/writer")).toContain('href="/u/writer/source"');
    const doc = await (await fetchContent(env, src)).text();
    expect(doc).toContain(`<a class="sc-steal" href="${SITE}/u/writer/steal/fancy" target="_top"`);
    expect(doc).toContain(`<a class="sc-steal join" href="${SITE}/u/writer/steal/star-zone" target="_top"`);
    // Only the owner's own work: stock boxes, untouched template boxes and personal boxes get none.
    expect([...doc.matchAll(/class="sc-steal[^"]*" href="[^"]+\/steal\/([a-z0-9-]+)"/g)].map((m) => m[1])).toEqual(["fancy", "shop", "star-zone"]);

    const own = await frameSrc("writer", writer);
    expect(own).not.toContain("t=1");
    expect(await text(writer, "/u/writer")).toContain('href="/u/writer/source"'); // owners can see their own View source
    expect(await (await fetchContent(env, own)).text()).not.toContain("sc-steal");
  });

  it("View source shows the profile-wide script and CSS and the owner's own boxes, with their buttons", async () => {
    const list = await text(pal, "/u/writer/source");
    expect(await text(pal, "/u/writer/steal")).toBe(list);
    expect(list).toContain("<pre class=\"steal-script\">-- the whole page\nevery(1, function() end)</pre>");
    expect(list).toContain("<pre class=\"steal-script\">#fancy { color: hotpink; }</pre>");
    expect(list).toContain("<th>accent</th><td><code>#ff00aa</code></td>");
    expect([...list.matchAll(/href="\/u\/writer\/steal\/([a-z0-9-]+)">(Steal|Join) this!/g)].map((m) => `${m[1]} ${m[2]}`)).toEqual(["fancy Steal", "shop Steal", "star-zone Join"]);
    expect(list).toContain("a stock box everyone has in the editor");
    expect(list).toContain("Writer keeps this one to themselves.");
    // Kept, hidden and personal content stays out.
    for (const secret of ["mine only", "secret draft", "Draft", "my private-ish words"]) expect(list).not.toContain(secret);
    const page = await text(pal, "/u/writer/steal/fancy");
    expect(page).toContain('<pre class="steal-script">self:spin(360, 1)</pre>');
    expect(page).toContain('action="/u/writer/steal/fancy"');
    // A GET changes nothing.
    expect(saved("pal")).toEqual([]);
  });

  it("copies the box, with the owner's CSS for it, into the visitor's My boxes only", async () => {
    const res = await post(pal, "/u/writer/steal/fancy");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("is in <b>My boxes</b>");
    const [got] = saved("pal");
    expect(got.name).toBe("Fancy (from Writer)");
    expect(got.box).toMatchObject({ id: "fancy", type: "box", title: "Fancy", script: "self:spin(360, 1)", style: { color: "hotpink" } });
    // The visitor's profile is untouched until they place it and save.
    expect((env.DB.raw.prepare("SELECT layout_json FROM profiles p JOIN users u ON u.id = p.user_id WHERE u.username = 'pal'").get() as any)?.layout_json ?? null).toBeNull();
    // And the editor gets it from My boxes.
    const api = (await (await call(env, "GET", "/api/boxes", { cookie: pal })).json()) as any;
    expect(api.boxes.map((b: any) => b.name)).toEqual(["Fancy (from Writer)"]);
  });

  it("Join this! copies the member version, which joins the owner's space", async () => {
    expect((await post(pal, "/u/writer/steal/star-zone")).status).toBe(200);
    const [got] = saved("pal");
    const json = JSON.stringify(got.box);
    expect(json).toContain("--@join writer/starboard");
    expect(json).not.toContain("--@space starboard");
    expect(json).toContain('"space":"writer/starboard"');
    // Placing it on pal's profile pairs it with writer's board.
    const res = await saveLayout(env, pal, { version: 1, containers: [got.box] });
    expect(res.body.ok).toBe(true);
    expect(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM space_members").get()).toEqual({ n: 1 });
  });

  it("hidden and kept boxes, and boxes that don't exist, can't be taken", async () => {
    for (const id of ["kept", "draft", "nope"]) {
      expect((await call(env, "GET", `/u/writer/steal/${id}`, { cookie: pal })).status, id).toBe(404);
      expect((await post(pal, `/u/writer/steal/${id}`)).status, id).toBe(404);
    }
    expect(saved("pal")).toEqual([]);
  });

  it("follows private profiles and blocks, and refuses posts from other sites", async () => {
    await post(writer, "/settings/privacy", { private: "on" });
    expect((await post(stranger, "/u/writer/steal/fancy")).status).toBe(403);
    expect(await text(stranger, "/u/writer/steal")).toContain("This profile is set to private.");
    expect((await post(pal, "/u/writer/steal/fancy")).status).toBe(200); // friends still can
    await post(writer, "/settings/privacy", {});
    await post(writer, "/u/stranger/block");
    expect((await call(env, "GET", "/u/writer/steal/fancy", { cookie: stranger })).status).toBe(404);
    expect((await post(stranger, "/u/writer/steal/fancy")).status).toBe(404);
    expect((await call(env, "POST", "/u/writer/steal/fancy", { cookie: pal, origin: "https://evil.example", form: {} })).status).toBe(403);
    expect(saved("stranger")).toEqual([]);
    expect(saved("pal").length).toBe(1);
  });

  it("the owner can switch stealing off for the whole profile", async () => {
    expect(await text(writer, "/settings")).toMatch(/name="allow_steal" checked/);
    await post(writer, "/settings/steal", {});
    expect(await text(writer, "/settings")).not.toMatch(/name="allow_steal" checked/);
    expect(await frameSrc("writer", pal)).not.toContain("t=1");
    expect(await text(pal, "/u/writer")).not.toContain("Steal a box");
    expect((await post(pal, "/u/writer/steal/fancy")).status).toBe(403);
    // A hand-made t=1 only shows links that lead to the same refusal.
    expect(saved("pal")).toEqual([]);
    await post(writer, "/settings/steal", { allow_steal: "on" });
    expect((await post(pal, "/u/writer/steal/fancy")).status).toBe(200);
  });

  it("leaves the owner's uploads behind and keeps the hustle filter and script lock", async () => {
    await saveLayout(env, writer, {
      version: 1,
      containers: [
        { id: "pic", type: "box", title: "Pic", props: { html: '<p>me <img src="media:photo-4" alt="me"></p>' } },
        { id: "shop", type: "box", title: "Shop", script: 'self:set_text("tip jar: venmo me")' },
        { id: "spin", type: "box", title: "Spin", script: "self:spin(360, 1)" },
      ],
    });
    const page = await text(pal, "/u/writer/steal/pic");
    expect(page).toContain("Photos or songs Writer uploaded stay with them");
    expect((await post(pal, "/u/writer/steal/pic")).status).toBe(200);
    expect(JSON.stringify(saved("pal")[0].box)).not.toContain("media:photo");

    const shop = await post(pal, "/u/writer/steal/shop");
    expect(shop.status).toBe(400);
    expect(await shop.text()).toContain("hustle-free");

    env.DB.raw.prepare("INSERT INTO site_settings (key, value, updated_at) VALUES ('script_unlock_friends', '5', 0)").run();
    expect((await post(stranger, "/u/writer/steal/spin")).status).toBe(403);
    expect(saved("stranger")).toEqual([]);
  });

  it("View source hides any part the hustle filter would block, and follows the owner's switch", async () => {
    const list = await text(pal, "/u/writer/source");
    expect(list).not.toContain("venmo");
    expect(list).toMatch(/Hidden: this part [^<]+\./);
    expect(await text(writer, "/u/writer/source")).toContain("mine only"); // the owner sees their own
    await post(writer, "/settings/steal", {});
    const off = await call(env, "GET", "/u/writer/source", { cookie: pal });
    expect(off.status).toBe(403);
    expect(await off.text()).not.toContain("hotpink");
    expect(await text(pal, "/u/writer")).not.toContain("View source");
    await post(writer, "/settings/privacy", { private: "on" });
    expect(await text(stranger, "/u/writer/source")).toContain("This profile is set to private.");
  });

  it("small things like snowflakes get no tag on the page, and are stolen from Page extras", async () => {
    await saveLayout(env, writer, {
      version: 1,
      canvas: { mode: "free" },
      containers: [
        { id: "snow", type: "box", props: { html: "<p>❄</p>" }, script: "self:spin(360, 1)", placement: { x: 10, y: 10, w: 24, h: 24 } as any },
        { id: "card", type: "box", title: "Card", props: { html: "<p>my card</p>" }, placement: { x: 100, y: 10, w: 300, h: 200 } as any },
      ],
    });
    const doc = await (await fetchContent(env, await frameSrc("writer", pal))).text();
    expect([...doc.matchAll(/class="sc-steal[^"]*" href="[^"]+\/steal\/([a-z0-9-]+)"/g)].map((m) => m[1])).toEqual(["card"]);
    const page = await text(pal, "/u/writer/source");
    const extras = page.slice(page.indexOf("<h2>Page extras</h2>"), page.indexOf("<h2>Boxes</h2>"));
    expect(extras).toContain('href="/u/writer/steal/snow">Steal this!');
    expect(extras).not.toContain("/steal/card");
    expect((await post(pal, "/u/writer/steal/snow")).status).toBe(200);
  });

  it("your own profile just points you at your editor", async () => {
    expect(await text(writer, "/u/writer/steal/fancy")).toContain("yours already");
    expect((await post(writer, "/u/writer/steal/fancy")).status).toBe(200);
    expect(saved("writer")).toEqual([]);
  });
});
