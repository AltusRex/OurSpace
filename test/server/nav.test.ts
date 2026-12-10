/** The menu bar overhaul: five everyday links, Create and You menus, the slim profile line. */
import { beforeEach, describe, expect, it } from "vitest";
import { BOOT, designAll, call, clearFriendships, inviteLink, join, makeEnv, type Env } from "./harness.js";

let env: Env;
let admin: string;
let pal: string;
beforeEach(async () => {
  env = makeEnv();
  admin = (await join(env, BOOT, "writer", "correct horse battery", "Writer")).cookie;
  pal = (await join(env, await inviteLink(env, admin, "pal"), "pal", "another good password", "Pal Smith")).cookie;
  clearFriendships(env);
});

const text = async (cookie: string, path: string) => (await call(env, "GET", path, { cookie })).text();
const db = () => env.DB.raw;
const idOf = (u: string) => (db().prepare("SELECT id FROM users WHERE username = ?").get(u) as { id: number }).id;
const nav = (page: string) => page.slice(page.indexOf('<div class="nav-links"'), page.indexOf("</nav>"));

describe("top bar", () => {
  it("keeps five everyday links and puts the rest in Create and You", async () => {
    const bar = nav(await text(pal, "/"));
    const top = bar.slice(0, bar.indexOf("<details"));
    for (const href of ["/people", "/bulletins", "/messages", "/friends"]) expect(top).toContain(`href="${href}"`);
    expect(top).not.toContain('href="/settings"');
    const create = bar.slice(bar.indexOf("<summary class=\"nav\">Create</summary>"), bar.indexOf("nav-you"));
    for (const href of ["/edit", "/settings/profile", "/u/pal/photos", "/audio", "/u/pal/blog", "/library"]) expect(create).toContain(`href="${href}"`);
    const you = bar.slice(bar.indexOf("nav-you"));
    expect(you).toContain("Pal Smith</summary>");
    for (const href of ["/u/pal", "/u/pal/comments", "/settings", "/feedback", "/terms", "/privacy", "/licenses"]) expect(you).toContain(`href="${href}"`);
    expect(you).toContain('action="/logout"');
  });

  it("shows Invite and Admin only to those who have them", async () => {
    const member = nav(await text(pal, "/"));
    expect(member).not.toContain('href="/invites"');
    expect(member).not.toContain('href="/admin"');
    const boss = nav(await text(admin, "/"));
    expect(boss).toContain('href="/invites">Invite friends');
    expect(boss).toContain('href="/admin">Admin');
  });

  it("is the same bar in the editor", async () => {
    designAll(env);
    const page = await text(pal, "/edit");
    expect(page).toContain('<details class="nav-menu"><summary class="nav">Create</summary>');
    expect(page).toContain('<details class="nav-menu nav-you">');
  });

  it("counts comments waiting for approval on You and the phone Menu button", async () => {
    db().prepare("INSERT INTO comments (profile_id, author_id, body, created_at, pending) VALUES (?, ?, 'hi', 1, 1)").run(idOf("writer"), idOf("pal"));
    const page = await text(admin, "/");
    expect(page).toContain('<span class="dot" title="Comments waiting for you"></span>');
    expect(page).toContain('href="/u/writer/comments">Comments <span class="count">1 waiting</span>');
    expect(page).toMatch(/Menu<span class="count">1<\/span>/);
    expect(await text(pal, "/")).not.toContain('class="dot"');
  });

  it("escapes the display name in the You menu", async () => {
    db().prepare("UPDATE users SET display_name = ? WHERE username = 'pal'").run('<b onclick="x">Pal</b>');
    const page = await text(pal, "/");
    expect(page).not.toContain('<b onclick="x">');
    expect(page).toContain("&#60;b onclick=&#34;x&#34;&#62;Pal&#60;/b&#62;</summary>");
  });
});

describe("profile line", () => {
  it("puts the profile into the bar, with its pages in a menu and the main action in view", async () => {
    const theirs = await text(pal, "/u/writer");
    const line = theirs.slice(theirs.indexOf('<div class="bar-profile">'), theirs.indexOf('<div class="nav-links"'));
    expect(line).toContain("<h1>Writer</h1>");
    for (const href of ["/friends/of/writer", "/u/writer/photos", "/u/writer/blog", "/u/writer/comments"]) expect(line).toContain(`href="${href}"`);
    expect(line).toContain('action="/u/writer/block"');
    expect(line).toContain('class="button small bar-action" href="/messages/writer">Send Message</a>');
    expect(theirs).not.toContain('class="profile-bar"');
    const mine = await text(pal, "/u/pal");
    expect(mine).toContain('class="button small bar-action" href="/edit">Design my profile</a>');
    expect(mine).toContain('href="/settings/profile">Profile details</a>');
    expect(mine).not.toContain('action="/u/pal/block"');
  });
});

describe("one name menu on your own profile", () => {
  it("folds the account links into the profile's name menu and drops the second name menu", async () => {
    const mine = await text(pal, "/u/pal");
    expect(mine).not.toContain('class="nav-menu nav-you"');
    const menu = mine.slice(mine.indexOf('class="nav-menu profile-menu"'), mine.indexOf("</details>", mine.indexOf('class="nav-menu profile-menu"')));
    for (const bit of ['href="/settings"', 'href="/feedback"', 'action="/logout"', 'href="/settings/profile"', 'href="/u/pal/comments"']) expect(menu).toContain(bit);
    expect(menu.match(/href="\/u\/pal\/comments"/g)).toHaveLength(1);
  });

  it("keeps your own name menu on other people's profiles and other pages", async () => {
    expect(await text(pal, "/u/writer")).toContain('class="nav-menu nav-you"');
    expect(await text(pal, "/")).toContain('class="nav-menu nav-you"');
  });
});

describe("pages that moved", () => {
  it("drops the link-only Profile section from Settings and points to Create", async () => {
    const page = await text(pal, "/settings");
    expect(page).not.toContain('id="profile-section"');
    expect(page).toContain('<a href="/settings/profile">Profile details</a>');
  });

  it("lists My boxes on the box library page, with Remove for your own only", async () => {
    db().prepare("INSERT INTO saved_boxes (user_id, name, box_json, created_at) VALUES (?, 'Spinner', '{}', 1)").run(idOf("pal"));
    const id = (db().prepare("SELECT id FROM saved_boxes").get() as { id: number }).id;
    const page = await text(pal, "/library");
    expect(page).toContain('id="my-boxes"');
    expect(page).toContain(`<b>Spinner</b> <form method="post" action="/library/mine/${id}/delete"`);
    expect(await text(admin, "/library")).not.toContain("Spinner");
    const nope = await call(env, "POST", `/library/mine/${id}/delete`, { cookie: admin, form: {} });
    expect(nope.status).toBe(303);
    expect(db().prepare("SELECT COUNT(*) AS n FROM saved_boxes").get()).toEqual({ n: 1 });
    const res = await call(env, "POST", `/library/mine/${id}/delete`, { cookie: pal, form: {} });
    expect(res.headers.get("Location")).toBe("/library#my-boxes");
    expect(db().prepare("SELECT COUNT(*) AS n FROM saved_boxes").get()).toEqual({ n: 0 });
  });

  it("gives admin a jump menu and a Tools section", async () => {
    const page = await text(admin, "/admin");
    for (const id of ["invites", "members", "settings", "media-settings", "embed-settings", "activity", "tools"]) {
      expect(page).toContain(`href="#${id}"`);
      expect(page).toContain(`id="${id}"`);
    }
    const tools = page.slice(page.indexOf('id="tools"'));
    expect(tools).toContain('href="/admin/trace"');
    expect(tools).toContain('href="/admin/diagnostics"');
  });

  it("calls My audio Music", async () => {
    expect(await text(pal, "/audio")).toContain("<h1>Music</h1>");
  });
});
