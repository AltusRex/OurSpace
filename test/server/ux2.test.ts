/** UX audit batch 2: finding people, the phone menu and settings sections. */
import { beforeEach, describe, expect, it } from "vitest";
import { likePattern } from "../../server/site/people.js";
import { BOOT, call, clearFriendships, inviteLink, join, makeEnv, type Env } from "./harness.js";

let env: Env;
let writer: string;
let pal: string;
let joey: string;
beforeEach(async () => {
  env = makeEnv();
  writer = (await join(env, BOOT, "writer", "correct horse battery", "Writer")).cookie;
  pal = (await join(env, await inviteLink(env, writer, "pal"), "pal", "another good password", "Pal Smith")).cookie;
  joey = (await join(env, await inviteLink(env, writer, "joey"), "joey", "yet another password", "Joey 100%")).cookie;
  clearFriendships(env);
});

const text = async (cookie: string, path: string) => (await call(env, "GET", path, { cookie })).text();
const befriend = async (a: string, b: string, aName: string, bName: string) => {
  await call(env, "POST", `/friends/add/${bName}`, { cookie: a, form: {} });
  await call(env, "POST", `/friends/add/${aName}`, { cookie: b, form: {} });
};

describe("people page", () => {
  it("finds members by part of the username or display name", async () => {
    const page = await text(writer, "/people?q=smi");
    expect(page).toContain('href="/u/pal"><b>Pal Smith</b>');
    expect(page).not.toContain('href="/u/joey"');
    expect(await text(writer, "/people?q=JOE")).toContain('href="/u/joey"');
  });

  it("treats % and _ as plain characters", async () => {
    expect(likePattern("a%_b\\")).toBe("%a\\%\\_b\\\\%");
    const page = await text(writer, "/people?q=%25");
    expect(page).toContain('href="/u/joey"');
    expect(page).not.toContain('href="/u/pal"');
  });

  it("escapes the search text", async () => {
    const page = await text(writer, `/people?q=${encodeURIComponent('"><script>x</script>')}`);
    expect(page).not.toContain("<script>x");
  });

  it("leaves out people who blocked you or whom you blocked", async () => {
    await call(env, "POST", "/u/writer/block", { cookie: pal, form: {} });
    expect(await text(writer, "/people?q=pal")).not.toContain('href="/u/pal"');
    expect(await text(writer, "/people")).not.toContain('href="/u/pal"');
  });

  it("lists friends of your friends with the mutual count, and everyone newest first", async () => {
    await befriend(writer, pal, "writer", "pal");
    await befriend(pal, joey, "pal", "joey");
    const page = await text(writer, "/people");
    expect(page).toContain("Friends of your friends");
    expect(page).toMatch(/href="\/u\/joey"><b>Joey 100%<\/b><\/a><span class="joined">joey · 1 mutual friend<\/span>/);
    expect(page).toContain("Everyone on OurSpace (2)");
    expect(page.indexOf('href="/u/joey"><b>', page.indexOf("Everyone on OurSpace"))).toBeLessThan(page.indexOf('href="/u/pal"><b>', page.indexOf("Everyone on OurSpace")));
  });

  it("is in the menu and linked from home and Friends", async () => {
    expect(await text(writer, "/")).toContain('<a href="/people">Find more people');
    expect(await text(writer, "/friends")).toContain('href="/people"');
    expect(await text(writer, "/messages")).toContain('<a class="nav" href="/people">People</a>');
  });
});

describe("menu", () => {
  it("has a Menu button for phones, hidden until the script turns it on, with the waiting count", async () => {
    await call(env, "POST", "/messages/writer", { cookie: pal, form: { body: "yo" } });
    const page = await text(writer, "/");
    expect(page).toMatch(/<button type="button" class="nav menu-toggle" aria-expanded="false" aria-controls="nav-links" hidden>Menu<span class="count">1<\/span><\/button>/);
    expect(page).toContain('<div class="nav-links" id="nav-links">');
  });
});

describe("settings", () => {
  it("comes in four sections, in order, with a menu", async () => {
    const page = await text(writer, "/settings");
    const ids = ["privacy-safety", "display", "sign-in", "your-data"];
    for (const id of ids) expect(page).toContain(`href="#${id}"`);
    const at = ids.map((id) => page.indexOf(`<div class="settings-section" id="${id}">`));
    expect(at.every((n) => n > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    // Privacy comes before the password form; delete is in Your data.
    expect(page.indexOf('action="/settings/privacy"')).toBeLessThan(page.indexOf('action="/settings/password"'));
    expect(page.indexOf('action="/settings/delete"')).toBeGreaterThan(at[3]);
  });

  it("marks the toggles to save on change, and they still work as plain forms", async () => {
    const page = await text(writer, "/settings");
    for (const action of ["/settings/privacy", "/settings/steal", "/settings/autoplay", "/settings/accessibility"])
      expect(page).toMatch(new RegExp(`<form (class="autosave" method="post" action="${action}"|method="post" action="${action}" class="autosave")>`));
    const res = await call(env, "POST", "/settings/comments", { cookie: writer, form: { approve: "on" } });
    // Comment approval lives on your own Comments page now, next to the comments you approve.
    expect(res.headers.get("Location")).toBe("/u/writer/comments?saved=1");
    const comments = await text(writer, "/u/writer/comments?saved=1");
    expect(comments).toMatch(/<form class="autosave" method="post" action="\/settings\/comments">/);
    expect(comments).toContain("Saved.");
    expect(page).toContain('href="/u/writer/comments#comments"');
    expect(await text(pal, "/u/writer/comments")).not.toContain('action="/settings/comments"');
  });
});

describe("profile page on phones", () => {
  it("keeps the profile bar on one scrolling row and hides the footer (CSS)", async () => {
    const css = await (await call(env, "GET", "/static/site.css")).text();
    expect(css).toContain("body.profile-view .profile-bar{flex-wrap:nowrap;overflow-x:auto");
    expect(css).toContain("body.profile-view .site-foot{display:none}");
    void joey;
  });
});
