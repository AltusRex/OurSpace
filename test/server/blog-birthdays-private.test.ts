/** Batch 3 of the MySpace-era features: blogs with mood, birthdays and private profiles. */
import { beforeEach, describe, expect, it } from "vitest";
import { daysUntil, parseBirthday } from "../../server/site/birthdays.js";
import { BOOT, call, clearFriendships, fetchContent, inviteLink, join, makeEnv, saveLayout, type Env } from "./harness.js";

let env: Env;
let writer: string;
let pal: string;
let joey: string;
beforeEach(async () => {
  env = makeEnv();
  writer = (await join(env, BOOT, "writer", "correct horse battery", "Writer")).cookie;
  pal = (await join(env, await inviteLink(env, writer, "pal"), "pal", "another good password", "Pal")).cookie;
  joey = (await join(env, await inviteLink(env, writer, "joey"), "joey", "yet another password", "Joey")).cookie;
  // Start with nobody friends; tests add the friendships they need.
  clearFriendships(env);
});

const db = () => env.DB.raw;
const get = (cookie: string, path: string) => call(env, "GET", path, { cookie });
const text = async (cookie: string, path: string) => (await get(cookie, path)).text();
const post = (cookie: string, path: string, form: Record<string, string> = {}) => call(env, "POST", path, { cookie, form });
const befriend = async (a: string, b: string, bName: string, aName: string) => {
  await post(a, `/friends/add/${bName}`);
  await post(b, `/friends/add/${aName}`);
};
const write = (cookie: string, form: Partial<Record<"title" | "body" | "mood" | "visibility", string>>) =>
  post(cookie, "/blog", { title: "untitled", body: "words", mood: "", visibility: "members", ...form });
const lastPost = () => (db().prepare("SELECT id FROM blog_posts ORDER BY id DESC LIMIT 1").get() as { id: number }).id;

describe("blog", () => {
  it("posts an entry with a mood, and members read it with line breaks kept and no HTML", async () => {
    const res = await write(writer, { title: "best show <i>ever</i>", body: "line one\nline two <script>alert(1)</script>", mood: "ecstatic" });
    expect(res.status).toBe(303);
    const id = lastPost();
    expect(res.headers.get("Location")).toBe(`/blog/${id}`);
    const page = await text(joey, `/blog/${id}`);
    expect(page).toContain("best show &#60;i&#62;ever");
    expect(page).toContain("Current mood: <b>ecstatic</b>");
    expect(page).toContain("line one\nline two &#60;script&#62;");
    expect(page).not.toContain("<script>alert");
    expect(await text(joey, "/u/writer/blog")).toContain(`/blog/${id}`);
  });

  it("offers my profile mood as the starting mood, and the blog is linked from the nav and profile", async () => {
    await post(writer, "/settings/profile", { display_name: "Writer", headline: "", mood: "nostalgic" });
    const mine = await text(writer, "/u/writer/blog");
    expect(mine).toContain('name="mood" maxlength="60" value="nostalgic"');
    expect(mine).toContain('<datalist id="blog-moods">');
    expect(await text(writer, "/")).toContain('href="/u/writer/blog">Blog</a>');
    expect(await text(joey, "/u/writer")).toContain('href="/u/writer/blog">Blog</a>');
    expect((await get(writer, "/blog")).headers.get("Location")).toBe("/u/writer/blog");
  });

  it("keeps friends-only entries from people who aren't friends", async () => {
    await befriend(writer, pal, "pal", "writer");
    await write(writer, { title: "for my people", visibility: "friends" });
    const id = lastPost();
    expect((await get(pal, `/blog/${id}`)).status).toBe(200);
    expect(await text(pal, "/u/writer/blog")).toContain("for my people");
    const res = await get(joey, `/blog/${id}`);
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain("words");
    expect(await text(joey, "/u/writer/blog")).not.toContain("for my people");
    expect((await post(joey, `/blog/${id}/comments`, { body: "sneaky" })).status).toBe(403);
    expect(db().prepare("SELECT COUNT(*) AS n FROM blog_comments").get()).toEqual({ n: 0 });
  });

  it("runs entries and moods through the anti-hustle filter and keeps the draft", async () => {
    const res = await write(writer, { title: "zine day", body: "go buy my zine at the shop" });
    expect(res.status).toBe(400);
    const page = await res.text();
    expect(page).toContain("asks people to buy something");
    expect(page).toContain(">go buy my zine at the shop</textarea>");
    expect((await write(writer, { mood: "buy my zine" })).status).toBe(400);
    expect(db().prepare("SELECT COUNT(*) AS n FROM blog_posts").get()).toEqual({ n: 0 });
  });

  it("needs a title and a body, and caps entries per day", async () => {
    expect((await write(writer, { title: " " })).status).toBe(400);
    expect((await write(writer, { body: " " })).status).toBe(400);
    for (let i = 0; i < 10; i++) await write(writer, { title: `t${i}` });
    expect((await write(writer, { title: "eleven" })).status).toBe(429);
  });

  it("only the author can edit or delete an entry, and deleting removes its comments", async () => {
    await write(writer, { title: "draft one" });
    const id = lastPost();
    expect((await get(pal, `/blog/${id}/edit`)).status).toBe(404);
    await post(pal, `/blog/${id}/edit`, { title: "hacked", body: "x", visibility: "members" });
    await post(pal, `/blog/${id}/delete`);
    expect(db().prepare("SELECT title FROM blog_posts").all()).toEqual([{ title: "draft one" }]);
    expect((await post(writer, `/blog/${id}/edit`, { title: "final one", body: "better words", mood: "accomplished", visibility: "friends" })).status).toBe(303);
    expect(db().prepare("SELECT title, body, mood, visibility FROM blog_posts").get()).toEqual({ title: "final one", body: "better words", mood: "accomplished", visibility: "friends" });
    await befriend(writer, pal, "pal", "writer");
    await post(pal, `/blog/${id}/comments`, { body: "nice" });
    await post(writer, `/blog/${id}/delete`);
    expect(db().prepare("SELECT (SELECT COUNT(*) FROM blog_posts) AS p, (SELECT COUNT(*) FROM blog_comments) AS c").get()).toEqual({ p: 0, c: 0 });
  });

  it("comments: filtered, deletable by their writer or the entry's author, and stopped by blocks", async () => {
    await write(writer, { title: "talk to me" });
    const id = lastPost();
    expect((await post(pal, `/blog/${id}/comments`, { body: "first!!" })).status).toBe(303);
    expect((await post(joey, `/blog/${id}/comments`, { body: "donate to my tip jar" })).status).toBe(400);
    expect(await text(joey, `/blog/${id}`)).toContain("first!!");
    const cid = String((db().prepare("SELECT id FROM blog_comments").get() as { id: number }).id);
    await post(joey, `/blog/${id}/comments/delete`, { id: cid });
    expect(db().prepare("SELECT COUNT(*) AS n FROM blog_comments").get()).toEqual({ n: 1 });
    await post(writer, `/blog/${id}/comments/delete`, { id: cid });
    expect(db().prepare("SELECT COUNT(*) AS n FROM blog_comments").get()).toEqual({ n: 0 });

    await post(writer, "/u/joey/block");
    expect((await get(joey, `/blog/${id}`)).status).toBe(404);
    expect((await get(joey, "/u/writer/blog")).status).toBe(404);
    expect((await post(joey, `/blog/${id}/comments`, { body: "hey" })).status).toBe(404);
  });

  it("the Latest blog entries box lists public entries on the profile", async () => {
    await saveLayout(env, writer, { version: 1, containers: [{ id: "b", type: "blog", props: { count: 5 } }] });
    await write(writer, { title: "public <b>post</b>", mood: "giddy" });
    await write(writer, { title: "secret post", visibility: "friends" });
    const html = await text(joey, "/u/writer");
    const src = /<iframe class="profile-frame" src="([^"]+)"/.exec(html)![1].replace(/&#38;/g, "&");
    const doc = await (await fetchContent(env, src)).text();
    expect(doc).toContain("public &lt;b&gt;post&lt;/b&gt;");
    expect(doc).toContain("(giddy)");
    expect(doc).not.toContain("secret post");
    expect(doc).toContain("https://site.test/u/writer/blog");
  });

  it("deleting the account deletes the blog and comments written elsewhere", async () => {
    await write(pal, { title: "pal's" });
    const palPost = lastPost();
    await write(writer, { title: "writer's" });
    await post(pal, `/blog/${lastPost()}/comments`, { body: "from pal" });
    await post(writer, `/blog/${palPost}/comments`, { body: "from writer" });
    db().prepare("DELETE FROM users WHERE username = 'pal'").run();
    expect(db().prepare("SELECT title FROM blog_posts").all()).toEqual([{ title: "writer's" }]);
    expect(db().prepare("SELECT COUNT(*) AS n FROM blog_comments").get()).toEqual({ n: 0 });
  });
});

describe("birthdays", () => {
  it("parses month and day, allows Feb 29, and treats both blank as none", () => {
    expect(parseBirthday("2", "29")).toEqual({ month: 2, day: 29 });
    expect(parseBirthday("", "")).toBeNull();
    for (const [m, d] of [["2", "30"], ["13", "1"], ["4", "31"], ["1", ""], ["x", "1"], ["0", "5"]]) expect(parseBirthday(m, d)).toBe("invalid");
  });

  it("counts days to the next birthday in UTC, wrapping the year", () => {
    const t = (iso: string) => Date.parse(iso) / 1000;
    expect(daysUntil({ month: 12, day: 4 }, t("2026-12-04T23:59:00Z"))).toBe(0);
    expect(daysUntil({ month: 12, day: 5 }, t("2026-12-04T10:00:00Z"))).toBe(1);
    expect(daysUntil({ month: 1, day: 2 }, t("2026-12-30T10:00:00Z"))).toBe(3);
    expect(daysUntil({ month: 2, day: 29 }, t("2027-02-27T10:00:00Z"))).toBe(1);
  });

  it("saves from profile details, and only friends see it coming up", async () => {
    const soon = new Date(Date.now() + 2 * 86400_000);
    const res = await post(pal, "/settings/profile", { display_name: "Pal", headline: "", mood: "", birth_month: String(soon.getUTCMonth() + 1), birth_day: String(soon.getUTCDate()) });
    expect(res.status).toBe(303);
    expect(await text(pal, "/settings/profile")).toMatch(new RegExp(`value="${soon.getUTCDate()}" selected`));
    expect(await text(writer, "/")).not.toContain("Birthdays");
    await befriend(writer, pal, "pal", "writer");
    const home = await text(writer, "/");
    expect(home).toContain("Birthdays");
    expect(home).toMatch(/<b>Pal<\/b><\/a>'s birthday is on /);
    expect(await text(joey, "/")).not.toContain("Birthdays");
  });

  it("says today on the home page and the profile bar, to friends only", async () => {
    const now = new Date();
    await post(pal, "/settings/profile", { display_name: "Pal", headline: "", mood: "", birth_month: String(now.getUTCMonth() + 1), birth_day: String(now.getUTCDate()) });
    await befriend(writer, pal, "pal", "writer");
    expect(await text(writer, "/")).toContain("birthday is today!");
    expect(await text(writer, "/u/pal")).toContain("Birthday today!");
    expect(await text(joey, "/u/pal")).not.toContain("Birthday today!");
  });

  it("rejects half a birthday and clears it when both are blank", async () => {
    expect((await post(pal, "/settings/profile", { display_name: "Pal", headline: "", mood: "", birth_month: "3", birth_day: "" })).status).toBe(400);
    await post(pal, "/settings/profile", { display_name: "Pal", headline: "", mood: "", birth_month: "3", birth_day: "9" });
    expect(db().prepare("SELECT birth_month, birth_day FROM users WHERE username = 'pal'").get()).toEqual({ birth_month: 3, birth_day: 9 });
    await post(pal, "/settings/profile", { display_name: "Pal", headline: "", mood: "" });
    expect(db().prepare("SELECT birth_month, birth_day FROM users WHERE username = 'pal'").get()).toEqual({ birth_month: null, birth_day: null });
  });
});

describe("private profiles", () => {
  const goPrivate = (cookie: string, on = true) => post(cookie, "/settings/privacy", on ? { private: "on" } : {});

  it("a non-friend sees only the name, picture and Add to Friends", async () => {
    expect((await goPrivate(writer)).status).toBe(303);
    expect(await text(writer, "/settings")).toMatch(/name="private" checked/);
    const res = await get(joey, "/u/writer");
    expect(res.status).toBe(403);
    const page = await res.text();
    expect(page).toContain("This profile is set to private.");
    expect(page).toContain('action="/friends/add/writer"');
    expect(page).not.toContain("profile-frame");
  });

  it("covers the comments, photos, friends list, blog and scores too", async () => {
    await write(writer, { title: "hidden entry" });
    const id = lastPost();
    await goPrivate(writer);
    for (const path of ["/u/writer/comments", "/u/writer/photos", "/friends/of/writer", "/u/writer/blog", `/blog/${id}`]) {
      const res = await get(joey, path);
      expect(res.status, path).toBe(403);
      expect(await res.text(), path).toContain("This profile is set to private.");
    }
    expect((await post(joey, "/u/writer/comments", { body: "let me in" })).status).toBe(403);
    expect((await post(joey, `/blog/${id}/comments`, { body: "let me in" })).status).toBe(403);
    expect(db().prepare("SELECT (SELECT COUNT(*) FROM comments) + (SELECT COUNT(*) FROM blog_comments) AS n").get()).toEqual({ n: 0 });
  });

  it("covers a single photo page and its comments", async () => {
    await goPrivate(writer);
    db().prepare("INSERT INTO photos (user_id, object_key, content_type, caption, fingerprint, bytes, created_at) VALUES (1, 'photos/1.jpg', 'image/jpeg', 'secret cat', 'fp', 10, 1)").run();
    const id = (db().prepare("SELECT id FROM photos").get() as { id: number }).id;
    const res = await get(joey, `/photos/${id}`);
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain("secret cat");
    await post(joey, `/photos/${id}/comments`, { body: "hi" });
    expect(db().prepare("SELECT COUNT(*) AS n FROM photo_comments").get()).toEqual({ n: 0 });
  });

  it("friends and the owner still see everything, and messages and friend requests still work", async () => {
    await befriend(writer, pal, "pal", "writer");
    await goPrivate(writer);
    expect((await get(pal, "/u/writer")).status).toBe(200);
    expect((await get(pal, "/u/writer/comments")).status).toBe(200);
    expect((await get(writer, "/u/writer")).status).toBe(200);
    expect((await post(joey, "/messages/writer", { body: "can i add u" })).status).toBe(303);
    await post(joey, "/friends/add/writer");
    expect(await text(joey, "/u/writer")).toContain("Writer has your friend request.");
    await post(writer, "/friends/add/joey");
    expect((await get(joey, "/u/writer")).status).toBe(200);
  });

  it("a block still reads as nobody here, and turning private off opens it again", async () => {
    await goPrivate(writer);
    await post(writer, "/u/joey/block");
    expect((await get(joey, "/u/writer")).status).toBe(404);
    await goPrivate(writer, false);
    expect((await get(pal, "/u/writer")).status).toBe(200);
  });

  it("the blog box on a private profile lists friends-only entries, since only friends get there", async () => {
    await befriend(writer, pal, "pal", "writer");
    await saveLayout(env, writer, { version: 1, containers: [{ id: "b", type: "blog", props: {} }] });
    await write(writer, { title: "friends thing", visibility: "friends" });
    await goPrivate(writer);
    const html = await text(pal, "/u/writer");
    const src = /<iframe class="profile-frame" src="([^"]+)"/.exec(html)![1].replace(/&#38;/g, "&");
    expect(await (await fetchContent(env, src)).text()).toContain("friends thing");
  });
});
