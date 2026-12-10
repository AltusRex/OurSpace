/** UX audit pass 2: Home, the authenticator setup on phones, and form posts that redirect. */
import { beforeEach, describe, expect, it } from "vitest";
import { BOOT, call, inviteLink, join, makeEnv, type Env } from "./harness.js";

let env: Env;
let writer: string;
beforeEach(async () => {
  env = makeEnv();
  writer = (await join(env, BOOT, "writer", "correct horse battery", "Writer")).cookie;
});

describe("home", () => {
  it("has a one-click way back to your own profile", async () => {
    const page = await (await call(env, "GET", "/", { cookie: writer })).text();
    expect(page).toContain('<a class="button small" href="/u/writer">My profile</a>');
  });

  it("shows no reset note unless the page came from a reset", async () => {
    expect(await (await call(env, "GET", "/", { cookie: writer })).text()).not.toContain("Password changed");
  });
});

describe("authenticator setup", () => {
  it("marks the key section so phones can open it, and keeps the QR code for computers", async () => {
    const page = await (await call(env, "GET", `/join/${await inviteLink(env, writer)}`)).text();
    expect(page).toContain('<details class="totp-key">');
    expect(page).toContain('<p class="auth-desk">');
    expect(page).toContain('class="qr"');
    expect(page).toContain('class="auth-phone"');
  });
});

describe("account deleted page", () => {
  it("is a plain page anyone can load", async () => {
    const res = await call(env, "GET", "/goodbye");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Account deleted");
  });
});

describe("make it yours", () => {
  const form = (extra: Record<string, string> = {}) => ({
    display_name: "Writer W",
    headline: "hello world",
    mood: "stoked",
    about: "I draw comics.\n\nAlso <b>bold</b> claims.",
    meet: "",
    music: "Fall Out Boy",
    look: "classic",
    ...extra,
  });
  const layoutOf = (username: string) =>
    JSON.parse((env.DB.raw.prepare("SELECT p.layout_json AS j FROM profiles p JOIN users u ON u.id = p.user_id WHERE u.username = ?").get(username) as { j: string }).j);
  const find = (layout: { containers: { type: string; props?: Record<string, unknown>; children?: unknown[] }[] }, type: string) => {
    const all: { type: string; props?: Record<string, unknown> }[] = [];
    const walk = (list: typeof layout.containers) => list.forEach((c) => { all.push(c); if (c.children) walk(c.children as typeof layout.containers); });
    walk(layout.containers);
    return all.filter((c) => c.type === type);
  };

  it("joining lands on Make it yours, and the editor sends you there until you have a design", async () => {
    const page = await (await call(env, "GET", `/join/${await inviteLink(env, writer)}`)).text();
    expect(page).toContain("Create my account");
    const pal = (await join(env, await inviteLink(env, writer), "pal", "another good password", "Pal")).cookie;
    const edit = await call(env, "GET", "/edit", { cookie: pal });
    expect(edit.status).toBe(303);
    expect(edit.headers.get("Location")).toBe("/welcome");
    // Adding a box from the library still opens the editor directly.
    expect((await call(env, "GET", "/edit?block=3", { cookie: pal })).status).toBe(200);
    const welcome = await (await call(env, "GET", "/welcome", { cookie: pal })).text();
    expect(welcome).toContain("Make it yours, Pal!");
    expect(welcome).not.toContain("replaces your current design");
  });

  it("offers Classic first and marked Recommended, and never the attack demo", async () => {
    const page = await (await call(env, "GET", "/welcome", { cookie: writer })).text();
    const first = /name="look" value="([a-z]+)"( checked)?/.exec(page)!;
    expect(first[1]).toBe("classic");
    expect(first[2]).toBe(" checked");
    expect(page).toContain('Classic <span class="tag">Recommended</span>');
    expect(page).not.toContain('value="attack"');
  });

  it("builds the profile from the answers, without sample media", async () => {
    const res = await call(env, "POST", "/welcome", { cookie: writer, form: form({ look: "emo" }) });
    expect(res.status).toBe(303);
    expect(res.headers.get("Location")).toBe("/u/writer?welcome=1");
    const layout = layoutOf("writer");
    const [blurbs] = find(layout, "blurbs");
    expect(blurbs.props!.aboutMe).toBe("<p>I draw comics.</p><p>Also &lt;b&gt;bold&lt;/b&gt; claims.</p>");
    // A blank answer keeps the look's own text.
    expect(String(blurbs.props!.meet)).not.toBe("");
    const [likes] = find(layout, "interests");
    expect(likes.props).toMatchObject({ music: "Fall Out Boy", movies: "", general: "" });
    expect(find(layout, "embed")).toEqual([]);
    expect(JSON.stringify(layout)).not.toContain("media:song");
    expect(JSON.stringify(layout)).not.toContain("example.org");
    for (const p of find(layout, "music-player")) expect(p.props).toMatchObject({ song: "", artist: "" });
    const row = env.DB.raw.prepare("SELECT u.display_name, p.headline, p.mood FROM users u JOIN profiles p ON p.user_id = u.id WHERE u.username = 'writer'").get();
    expect(row).toEqual({ display_name: "Writer W", headline: "hello world", mood: "stoked" });
    const profile = await (await call(env, "GET", "/u/writer?welcome=1", { cookie: writer })).text();
    expect(profile).toContain("Your profile is live!");
  });

  it("adds About me and Interests boxes to looks that don't have them", async () => {
    await call(env, "POST", "/welcome", { cookie: writer, form: form({ look: "grid" }) });
    const layout = layoutOf("writer");
    expect(find(layout, "blurbs")).toHaveLength(1);
    expect(find(layout, "interests")).toHaveLength(1);
    expect(find(layout, "image").filter((i) => i.props?.src === "media:me")).toEqual([]);
  });

  it("start from scratch warns that it replaces your design", async () => {
    await call(env, "POST", "/welcome", { cookie: writer, form: form() });
    const page = await (await call(env, "GET", "/welcome", { cookie: writer })).text();
    expect(page).toContain("Start from scratch");
    expect(page).toContain("replaces your current design");
    expect((await call(env, "GET", "/edit", { cookie: writer })).status).toBe(200);
  });

  it("refuses a bad display name and keeps the answers", async () => {
    const res = await call(env, "POST", "/welcome", { cookie: writer, form: form({ display_name: "  " }) });
    expect(res.status).toBe(400);
    const page = await res.text();
    expect(page).toContain("Choose a display name");
    expect(page).toContain("I draw comics.");
  });

  it("shows a first-weeks checklist on Home until it's done", async () => {
    let home = await (await call(env, "GET", "/", { cookie: writer })).text();
    expect(home).toContain("Make it yours");
    expect(home).toContain('<a href="/welcome">Set up your profile</a>');
    await call(env, "POST", "/welcome", { cookie: writer, form: form() });
    home = await (await call(env, "GET", "/", { cookie: writer })).text();
    expect(home).toContain("<s>Set up your profile</s>");
    env.DB.raw.prepare("UPDATE users SET created_at = created_at - 15 * 86400").run();
    home = await (await call(env, "GET", "/", { cookie: writer })).text();
    expect(home).not.toContain("Make it yours");
  });
});
