/** Batch 1 of the MySpace-era features: first friends, bulletins, "new for you", blocking, comment approval and delete-everything. */
import { beforeEach, describe, expect, it } from "vitest";
import { BULLETIN_TTL } from "../../server/site/bulletins.js";
import { BOOT, call, clearFriendships, fetchContent, follow, inviteLink, join, key, makeEnv, saveLayout, type Env } from "./harness.js";

let env: Env;
let writer: string;
let pal: string;
let joey: string;
beforeEach(async () => {
  env = makeEnv();
  writer = (await join(env, BOOT, "writer", "correct horse battery", "Writer")).cookie;
  pal = (await join(env, await inviteLink(env, writer, "pal"), "pal", "another good password", "Pal")).cookie;
  joey = (await join(env, await inviteLink(env, writer, "joey"), "joey", "yet another password", "Joey")).cookie;
});

const db = () => env.DB.raw;
const get = async (cookie: string, path: string) => (await call(env, "GET", path, { cookie })).text();
const post = (cookie: string, path: string, form: Record<string, string> = {}) => call(env, "POST", path, { cookie, form });
const befriend = async (a: string, b: string, bName: string, aName: string) => {
  await post(a, `/friends/add/${bName}`);
  await post(b, `/friends/add/${aName}`);
};

describe("your inviter is your first friend", () => {
  it("joining makes you and your inviter friends, with them at #1 in your Top 8", () => {
    const rows = db().prepare("SELECT a.username AS a, b.username AS b, f.status, f.top_rank FROM friends f JOIN users a ON a.id = f.user_id JOIN users b ON b.id = f.friend_id ORDER BY a.username, b.username").all();
    expect(rows).toEqual([
      { a: "joey", b: "writer", status: "accepted", top_rank: 1 },
      { a: "pal", b: "writer", status: "accepted", top_rank: 1 },
      { a: "writer", b: "joey", status: "accepted", top_rank: null },
      { a: "writer", b: "pal", status: "accepted", top_rank: null },
    ]);
  });

  it("an inviter (not only an admin) becomes the first friend too", async () => {
    await post(writer, "/admin/inviter", { username: "pal", on: "1" });
    const html = await (await follow(env, await post(pal, "/invites", { note: "mo", days: "7" }), pal)).text();
    const token = /\/join\/([A-Za-z0-9_-]+)<\/code>/.exec(html)![1];
    await join(env, token, "momo", "momo's long password", "Momo");
    const friendsOfMo = db().prepare("SELECT b.username FROM friends f JOIN users a ON a.id = f.user_id JOIN users b ON b.id = f.friend_id WHERE a.username = 'momo'").all();
    expect(friendsOfMo).toEqual([{ username: "pal" }]);
  });
});

describe("bulletins", () => {
  const bulletin = (cookie: string, body: string, subject = "") => post(cookie, "/bulletins", { subject, body });

  it("go to friends only, newest first, and the board ends", async () => {
    clearFriendships(env);
    await befriend(writer, pal, "pal", "writer");
    expect((await bulletin(writer, "show friday?? bring <b>sharpies</b>", "SHOW")).status).toBe(303);
    expect((await bulletin(writer, "second one")).status).toBe(303);
    const palBoard = await get(pal, "/bulletins");
    expect(palBoard).toContain("show friday?? bring &#60;b&#62;sharpies");
    expect(palBoard).toContain("SHOW");
    expect(palBoard.indexOf("second one")).toBeLessThan(palBoard.indexOf("show friday"));
    expect(palBoard).toContain("You're all caught up.");
    expect(palBoard).toContain("gone in 10 days");
    const joeyBoard = await get(joey, "/bulletins");
    expect(joeyBoard).not.toContain("second one");
  });

  it("disappear after 10 days, and old rows are cleared when someone posts", async () => {
    const now = Math.floor(Date.now() / 1000);
    db().prepare("INSERT INTO bulletins (author_id, body, created_at) VALUES (1, 'ancient news', ?)").run(now - BULLETIN_TTL - 60);
    expect(await get(pal, "/bulletins")).not.toContain("ancient news");
    await bulletin(writer, "fresh news");
    expect(db().prepare("SELECT body FROM bulletins").all()).toEqual([{ body: "fresh news" }]);
  });

  it("go through the anti-hustle filter and keep the draft", async () => {
    const res = await bulletin(writer, "new zine out, buy my zine", "merch");
    expect(res.status).toBe(400);
    const html = await res.text();
    expect(html).toContain("asks people to buy something");
    expect(html).toContain(">new zine out, buy my zine</textarea>");
    expect(db().prepare("SELECT COUNT(*) AS n FROM bulletins").get()).toEqual({ n: 0 });
  });

  it("refuse empty posts and more than 10 a day", async () => {
    expect((await bulletin(writer, "  ")).status).toBe(400);
    for (let i = 0; i < 10; i++) await bulletin(writer, `b${i}`);
    expect((await bulletin(writer, "eleven")).status).toBe(429);
  });

  it("only the author can delete one", async () => {
    await bulletin(writer, "mine");
    const id = (db().prepare("SELECT id FROM bulletins").get() as { id: number }).id;
    await post(pal, "/bulletins/delete", { id: String(id) });
    expect(db().prepare("SELECT COUNT(*) AS n FROM bulletins").get()).toEqual({ n: 1 });
    await post(writer, "/bulletins/delete", { id: String(id) });
    expect(db().prepare("SELECT COUNT(*) AS n FROM bulletins").get()).toEqual({ n: 0 });
  });
});

describe("new for you", () => {
  it("says nothing is new on a quiet day", async () => {
    expect(await get(writer, "/")).toContain("Nothing new. You're all caught up.");
  });

  it("counts new comments until the owner opens their comments page", async () => {
    await post(pal, "/u/writer/comments", { body: "thanks for the add!" });
    await post(joey, "/u/writer/comments", { body: "hi!!" });
    await post(writer, "/u/writer/comments", { body: "my own note" });
    expect(await get(writer, "/")).toContain("2 new comments!");
    await get(writer, "/u/writer/comments");
    expect(await get(writer, "/")).not.toContain("new comment");
  });

  it("lists messages, friend requests and friends' bulletins, which clear when seen", async () => {
    clearFriendships(env);
    await post(pal, "/messages/writer", { body: "yo" });
    await post(joey, "/friends/add/writer");
    let home = await get(writer, "/");
    expect(home).toContain("1 new message!");
    expect(home).toContain("1 new friend request!");
    await befriend(writer, pal, "pal", "writer");
    await post(pal, "/bulletins", { body: "new layout, come look" });
    home = await get(writer, "/");
    expect(home).toContain("1 new bulletin!");
    expect(home).toContain("new layout, come look");
    await get(writer, "/bulletins");
    expect(await get(writer, "/")).not.toContain("new bulletin");
  });
});

describe("blocking", () => {
  it("ends the friendship, removes their comments and stops contact both ways", async () => {
    await post(joey, "/u/writer/comments", { body: "ugh" });
    await post(pal, "/u/writer/comments", { body: "nice" });
    expect((await post(writer, "/u/joey/block")).status).toBe(303);
    expect(db().prepare("SELECT COUNT(*) AS n FROM friends WHERE user_id = 3 OR friend_id = 3").get()).toEqual({ n: 0 });
    expect(db().prepare("SELECT body FROM comments").all()).toEqual([{ body: "nice" }]);

    // The blocked side gets the same "not found" as for a missing profile.
    expect((await post(joey, "/u/writer/comments", { body: "hey" })).status).toBe(404);
    expect((await post(writer, "/u/joey/comments", { body: "hey" })).status).toBe(400);
    expect((await post(joey, "/messages/writer", { body: "hey" })).status).toBe(403);
    expect((await post(writer, "/messages/joey", { body: "hey" })).status).toBe(403);
    expect((await post(joey, "/friends/add/writer")).status).toBe(403);
    expect((await post(writer, "/friends/add/joey")).status).toBe(403);
    expect(db().prepare("SELECT COUNT(*) AS n FROM comments").get()).toEqual({ n: 1 });
    expect(db().prepare("SELECT COUNT(*) AS n FROM messages").get()).toEqual({ n: 0 });
    expect(db().prepare("SELECT COUNT(*) AS n FROM friends WHERE user_id = 3 OR friend_id = 3").get()).toEqual({ n: 0 });
  });

  it("hides the blocker's profile from the blocked person, without saying why", async () => {
    await post(writer, "/u/joey/block");
    const res = await call(env, "GET", "/u/writer", { cookie: joey });
    expect(res.status).toBe(404);
    const html = await res.text();
    expect(html).toContain("Nobody here goes by that name.");
    expect(html).not.toContain("profile-frame");
    expect((await call(env, "GET", "/u/writer/comments", { cookie: joey })).status).toBe(404);
    // The blocker still sees the blocked profile, with an Unblock button and no friend or block controls.
    const mine = await get(writer, "/u/joey");
    expect(mine).toContain("You blocked Joey.");
    expect(mine).toContain('action="/u/joey/unblock"');
    expect(mine).not.toContain('action="/u/joey/block"');
  });

  it("leaves blocked people out of the new-members list and the everyone-else list", async () => {
    await post(writer, "/u/joey/block");
    expect(await get(pal, "/")).toContain("/u/joey");
    expect(await get(writer, "/")).not.toContain('href="/u/joey"');
    expect(await get(joey, "/friends")).not.toContain('href="/u/writer"');
  });

  it("can be undone from the profile or from Settings", async () => {
    await post(writer, "/u/joey/block");
    expect(await get(writer, "/settings")).toMatch(/Blocked people[\s\S]*Joey/);
    await post(writer, "/u/joey/unblock", { back: "/settings" });
    expect(db().prepare("SELECT COUNT(*) AS n FROM blocks").get()).toEqual({ n: 0 });
    expect((await post(joey, "/u/writer/comments", { body: "sorry!" })).status).toBe(303);
    expect((await call(env, "GET", "/u/writer", { cookie: joey })).status).toBe(200);
  });

  it("can't target yourself or someone else's block", async () => {
    await post(writer, "/u/writer/block");
    await post(pal, "/u/joey/block");
    await post(writer, "/u/pal/unblock");
    expect(db().prepare("SELECT blocker_id, blocked_id FROM blocks").all()).toEqual([{ blocker_id: 2, blocked_id: 3 }]);
  });
});

describe("comment approval", () => {
  beforeEach(async () => {
    expect((await post(writer, "/settings/comments", { approve: "on" })).status).toBe(303);
  });

  it("holds other people's comments until the owner approves them", async () => {
    await post(pal, "/u/writer/comments", { body: "waiting comment" });
    await post(writer, "/u/writer/comments", { body: "owner note" });
    expect(db().prepare("SELECT body, pending FROM comments ORDER BY id").all()).toEqual([
      { body: "waiting comment", pending: 1 },
      { body: "owner note", pending: 0 },
    ]);
    // The author and the owner see it waiting; nobody else sees it, and it never reaches the profile frame.
    expect(await get(pal, "/u/writer/comments")).toContain("waiting comment");
    expect(await get(pal, "/u/writer/comments")).toContain("Waiting for approval");
    expect(await get(joey, "/u/writer/comments")).not.toContain("waiting comment");
    const ownerView = await get(writer, "/u/writer/comments");
    expect(ownerView).toContain("1 comment waiting for your approval");
    expect(ownerView).toContain('action="/u/writer/comments/approve"');
    expect(await get(writer, "/")).toContain("1 comment waiting for approval!");

    await saveLayout(env, writer, { version: 1, containers: [{ id: "wall", type: "comments" }] });
    const frameDoc = async () => {
      const page = await get(joey, "/u/writer");
      const src = /<iframe class="profile-frame" src="([^"]+)"/.exec(page)![1].replace(/&#38;/g, "&");
      return (await fetchContent(env, src)).text();
    };
    expect(await frameDoc()).not.toContain("waiting comment");

    const id = (db().prepare("SELECT id FROM comments WHERE pending = 1").get() as { id: number }).id;
    await post(joey, "/u/writer/comments/approve", { id: String(id) });
    await post(pal, "/u/writer/comments/approve", { id: String(id) });
    expect(db().prepare("SELECT pending FROM comments WHERE id = ?").get(id)).toEqual({ pending: 1 });
    await post(writer, "/u/writer/comments/approve", { id: String(id) });
    expect(db().prepare("SELECT pending FROM comments WHERE id = ?").get(id)).toEqual({ pending: 0 });
    expect(await get(joey, "/u/writer/comments")).toContain("waiting comment");
    expect(await frameDoc()).toContain("waiting comment");
  });

  it("the owner can still delete a waiting comment, and turning approval off leaves old ones waiting", async () => {
    await post(pal, "/u/writer/comments", { body: "nope" });
    await post(writer, "/settings/comments", {});
    expect(db().prepare("SELECT pending FROM comments").get()).toEqual({ pending: 1 });
    await post(pal, "/u/writer/comments", { body: "after" });
    expect(db().prepare("SELECT pending FROM comments WHERE body = 'after'").get()).toEqual({ pending: 0 });
    const id = (db().prepare("SELECT id FROM comments WHERE body = 'nope'").get() as { id: number }).id;
    await post(writer, "/u/writer/comments/delete", { id: String(id) });
    expect(db().prepare("SELECT body FROM comments").all()).toEqual([{ body: "after" }]);
  });
});

describe("delete everything", () => {
  const del = async (cookie: string, username: string, password: string, confirm = username) =>
    post(cookie, "/settings/delete", { confirm_username: confirm, current_key: await key(username, password) });

  it("needs the username typed and the right password", async () => {
    expect((await del(pal, "pal", "another good password", "pa")).status).toBe(400);
    expect((await del(pal, "pal", "wrong password here")).status).toBe(400);
    expect(db().prepare("SELECT COUNT(*) AS n FROM users WHERE username = 'pal'").get()).toEqual({ n: 1 });
  });

  it("deletes the account and everything it owns, at once, and signs out", async () => {
    await post(pal, "/u/writer/comments", { body: "from pal" });
    await post(writer, "/u/pal/comments", { body: "to pal" });
    await post(pal, "/messages/writer", { body: "dm" });
    await post(pal, "/bulletins", { body: "pal's bulletin" });
    await post(pal, "/u/joey/block");
    await post(pal, "/feedback", { kind: "idea", body: "more glitter" });
    const res = await del(pal, "pal", "another good password");
    // Redirects, so refreshing the goodbye page can't post the delete form again.
    expect(res.status).toBe(303);
    expect(res.headers.get("Location")).toBe("/goodbye");
    expect(res.headers.get("Set-Cookie")).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/);
    expect(await (await follow(env, res)).text()).toContain("Your account and everything in it are gone.");
    expect(db().prepare("SELECT username FROM users ORDER BY id").all()).toEqual([{ username: "writer" }, { username: "joey" }]);
    for (const table of ["sessions WHERE user_id = 2", "profiles WHERE user_id = 2", "friends WHERE user_id = 2 OR friend_id = 2", "comments", "messages", "bulletins", "blocks", "feedback"]) {
      expect(db().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    }
    // The old cookie no longer signs anyone in.
    expect((await call(env, "GET", "/settings", { cookie: pal })).headers.get("Location")).toMatch(/^\/login/);
  });

  it("won't delete the only admin", async () => {
    const res = await del(writer, "writer", "correct horse battery");
    expect(res.status).toBe(409);
    expect(await res.text()).toContain("only admin");
    expect(db().prepare("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 3 });
  });
});
