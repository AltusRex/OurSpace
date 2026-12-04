import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_BLOCKED_DOMAINS } from "../../server/shared/links.js";
import { hustleCheck } from "../../server/shared/hustle.js";
import { BOOT, call, fetchContent, inviteLink, join, makeEnv, saveLayout, type Env, clearFriendships } from "./harness.js";

let env: Env;
let writer: string;
let pal: string;
let joey: string;
beforeEach(async () => {
  env = makeEnv();
  writer = (await join(env, BOOT, "writer", "correct horse battery", "Writer")).cookie;
  pal = (await join(env, await inviteLink(env, writer, "pal"), "pal", "another good password", "Pal")).cookie;
  joey = (await join(env, await inviteLink(env, writer, "joey"), "joey", "yet another password", "Joey")).cookie;
  clearFriendships(env);
});

const comment = (cookie: string, on: string, body: string) => call(env, "POST", `/u/${on}/comments`, { cookie, form: { body } });
const commentRows = () => env.DB.raw.prepare("SELECT profile_id, author_id, body FROM comments ORDER BY id").all();

describe("anti-hustle filter", () => {
  const blocked = new Set(DEFAULT_BLOCKED_DOMAINS);
  it.each([
    "buy my new zine!!",
    "tip jar is open <3",
    "my cashapp is $me",
    "use code RAWR for 10% off",
    "link in bio",
    "f4f?",
    "check out www.etsy.com/shop/me",
    "https://someone.myshopify.com",
    "dm me for prices",
  ])("stops %s", (text) => {
    expect(hustleCheck(text, blocked)).not.toBeNull();
  });
  it.each([
    "thanks for the add!!",
    "omg ur layout is so cute, did u make it?? pc4pc <3",
    "show friday?? bring the sharpies",
    "my new song is up on bandcamp.com/me, tell me what u think",
    "this is so fucking good",
    "i bought a new guitar lol",
  ])("lets %s through", (text) => {
    expect(hustleCheck(text, blocked)).toBeNull();
  });
});

describe("profile comments", () => {
  it("posts a comment that shows on the comments page and inside the profile's comment box", async () => {
    const res = await comment(pal, "writer", "thanks for the add! <script>alert(1)</script>");
    expect(res.status).toBe(303);
    expect(res.headers.get("Location")).toBe("/u/writer/comments");
    const list = await (await call(env, "GET", "/u/writer/comments", { cookie: writer })).text();
    expect(list).toContain("thanks for the add! &#60;script&#62;");
    expect(list).not.toContain("<script>alert");
    expect(list).toContain('href="/u/writer"');
    // The profile page is just the profile: no second comments pane under it.
    const page = await (await call(env, "GET", "/u/writer", { cookie: writer })).text();
    expect(page).not.toContain("thanks for the add");
    expect(page).toContain('<body class="profile-view">');
    expect(page).toContain('href="/u/writer/comments"');
    await saveLayout(env, writer, { version: 1, containers: [{ id: "wall", type: "comments" }] });
    const src = /<iframe class="profile-frame" src="([^"]+)"/.exec(page)![1].replace(/&#38;/g, "&");
    const doc = await (await fetchContent(env, src)).text();
    expect(doc).toContain("thanks for the add! &lt;script&gt;");
    expect(doc).toContain('href="https://site.test/u/pal" target="_top">Pal');
  });

  it("refuses hustle and keeps the draft so it can be fixed", async () => {
    const res = await comment(pal, "writer", "love it! also buy my stickers");
    expect(res.status).toBe(400);
    const html = await res.text();
    expect(html).toContain("asks people to buy something");
    expect(html).toContain(">love it! also buy my stickers</textarea>");
    expect(commentRows()).toEqual([]);
  });

  it("refuses empty comments and limits how many per hour", async () => {
    expect((await comment(pal, "writer", "   ")).status).toBe(400);
    for (let i = 0; i < 30; i++) await comment(pal, "writer", `hi ${i}`);
    expect((await comment(pal, "writer", "one more")).status).toBe(400);
    expect(commentRows()).toHaveLength(30);
  });

  it("the author and the profile owner can delete a comment; nobody else can", async () => {
    await comment(pal, "writer", "first");
    await comment(pal, "writer", "second");
    const [a, b] = env.DB.raw.prepare("SELECT id FROM comments ORDER BY id").all() as { id: number }[];
    await call(env, "POST", "/u/writer/comments/delete", { cookie: joey, form: { id: String(a.id) } });
    expect(commentRows()).toHaveLength(2);
    await call(env, "POST", "/u/writer/comments/delete", { cookie: pal, form: { id: String(a.id) } });
    await call(env, "POST", "/u/writer/comments/delete", { cookie: writer, form: { id: String(b.id) } });
    expect(commentRows()).toEqual([]);
  });

  it("a comment can't be deleted through another profile's address", async () => {
    await comment(pal, "writer", "hello");
    const { id } = env.DB.raw.prepare("SELECT id FROM comments").get() as { id: number };
    await call(env, "POST", "/u/joey/comments/delete", { cookie: joey, form: { id: String(id) } });
    expect(commentRows()).toHaveLength(1);
  });
});

describe("private messages", () => {
  const send = (cookie: string, to: string, body: string) => call(env, "POST", `/messages/${to}`, { cookie, form: { body } });

  it("sends, counts unread in the nav, and marks read when opened", async () => {
    expect((await send(pal, "writer", "hey! <b>hi</b>")).status).toBe(303);
    let home = await (await call(env, "GET", "/", { cookie: writer })).text();
    expect(home).toMatch(/Messages <span class="count">1<\/span>/);
    const inbox = await (await call(env, "GET", "/messages", { cookie: writer })).text();
    expect(inbox).toContain("(1 new)");
    const convo = await (await call(env, "GET", "/messages/pal", { cookie: writer })).text();
    expect(convo).toContain("hey! &#60;b&#62;hi&#60;/b&#62;");
    home = await (await call(env, "GET", "/", { cookie: writer })).text();
    expect(home).not.toMatch(/Messages <span class="count">/);
  });

  it("only the two people in a conversation see it", async () => {
    await send(pal, "writer", "secret plans");
    const joeysView = await (await call(env, "GET", "/messages/pal", { cookie: joey })).text();
    expect(joeysView).not.toContain("secret plans");
    const joeysInbox = await (await call(env, "GET", "/messages", { cookie: joey })).text();
    expect(joeysInbox).not.toContain("secret plans");
  });

  it("refuses empty messages, messages to yourself, and too many per hour", async () => {
    expect((await send(pal, "writer", "")).status).toBe(400);
    expect((await send(pal, "pal", "me me me")).headers.get("Location")).toBe("/messages");
    for (let i = 0; i < 60; i++) await send(pal, "writer", `m${i}`);
    expect((await send(pal, "writer", "too many")).status).toBe(429);
  });

  it("deleting an account removes its messages", async () => {
    await send(pal, "writer", "hi");
    await send(writer, "pal", "hey");
    env.DB.raw.prepare("DELETE FROM users WHERE username = 'pal'").run();
    expect(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM messages").get()).toEqual({ n: 0 });
  });
});

describe("new on OurSpace", () => {
  it("shows the newest members after sign-in, with an add button", async () => {
    const home = await (await call(env, "GET", "/", { cookie: writer })).text();
    expect(home).toContain("New on OurSpace");
    expect(home.indexOf(">Joey<")).toBeLessThan(home.indexOf(">Pal<"));
    expect(home).toContain(`action="/friends/add/joey"`);
    expect(home).not.toContain(">Writer</b>");
    await call(env, "POST", "/friends/add/joey", { cookie: writer });
    const after = await (await call(env, "GET", "/", { cookie: writer })).text();
    expect(after).toContain("Request sent");
    const joeyHome = await (await call(env, "GET", "/", { cookie: joey })).text();
    expect(joeyHome).toContain("Accept friend request");
    expect(joeyHome).toMatch(/Friends <span class="count">1<\/span>/);
  });
});
