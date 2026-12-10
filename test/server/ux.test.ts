/** UX audit batch 1: smaller paths through the site that used to be hidden or awkward. */
import { beforeEach, describe, expect, it } from "vitest";
import { BOOT, designAll, call, follow, inviteLink, join, makeEnv, type Env } from "./harness.js";

let env: Env;
let writer: string;
let pal: string;
beforeEach(async () => {
  env = makeEnv();
  writer = (await join(env, BOOT, "writer", "correct horse battery", "Writer")).cookie;
  pal = (await join(env, await inviteLink(env, writer, "pal"), "pal", "another good password", "Pal")).cookie;
});

const text = async (cookie: string, path: string) => (await call(env, "GET", path, { cookie })).text();

describe("joining", () => {
  it("says who sent the invite and offers a one-tap authenticator link and a copyable key", async () => {
    const token = await inviteLink(env, writer, "joey");
    const page = await (await call(env, "GET", `/join/${token}`)).text();
    expect(page).toContain("Writer invited you!");
    expect(page).toMatch(/<a class="button" href="otpauth:\/\/totp\/OurSpace%3A/);
    expect(page).toContain('data-copy="totp-key"');
  });

  it("escapes the inviter's display name", async () => {
    await call(env, "POST", "/settings/profile", { cookie: writer, form: { display_name: "<b>W</b>", headline: "", mood: "" } });
    const page = await (await call(env, "GET", `/join/${await inviteLink(env, writer, "joey")}`)).text();
    expect(page).not.toContain("<b>W</b>");
    expect(page).toContain("&#60;b&#62;W&#60;/b&#62; invited you");
  });
});

describe("invites", () => {
  it("offers Copy and Share buttons for a new link", async () => {
    const res = await call(env, "POST", "/invites", { cookie: writer, form: { note: "joey", days: "7" } });
    expect(res.status).toBe(303);
    const page = await (await follow(env, res, writer)).text();
    expect(page).toMatch(/<code id="new-invite-link">https:\/\/site\.test\/join\/[A-Za-z0-9_-]+<\/code>/);
    expect(page).toContain('data-copy="new-invite-link"');
    expect(page).toContain('data-share="new-invite-link"');
    // The link shows once: a refresh (no new post) neither repeats it nor makes another.
    expect(await (await call(env, "GET", "/invites", { cookie: writer })).text()).not.toContain('id="new-invite-link"');
  });
});

describe("messages", () => {
  it("starts a new conversation from the inbox with a friend picker", async () => {
    const inbox = await text(writer, "/messages");
    expect(inbox).toContain('<form method="get" action="/messages" class="new-message">');
    expect(inbox).toContain('<option value="pal">Pal (pal)</option>');
    const res = await call(env, "GET", "/messages?to=Pal", { cookie: writer });
    expect(res.status).toBe(303);
    expect(res.headers.get("Location")).toBe("/messages/pal");
  });

  it("ignores a junk ?to", async () => {
    const res = await call(env, "GET", "/messages?to=../admin", { cookie: writer });
    expect(res.status).toBe(200);
  });
});

describe("times", () => {
  it("are machine-readable so the page can show the reader's own time zone", async () => {
    await call(env, "POST", "/messages/writer", { cookie: pal, form: { body: "yo" } });
    const page = await text(writer, "/messages/pal");
    expect(page).toMatch(/<time datetime="\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z" data-local>[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d\d [AP]M UTC<\/time>/);
  });

  it("the site script is on every page", async () => {
    for (const path of ["/", "/friends", "/messages"]) expect(await text(writer, path)).toContain('<script src="/static/auth.js');
  });
});

describe("comments and friends", () => {
  it("offers a reply link to the commenter's own page", async () => {
    await call(env, "POST", "/u/writer/comments", { cookie: pal, form: { body: "thanks for the add" } });
    const mine = await text(writer, "/u/writer/comments");
    expect(mine).toContain('href="/u/pal/comments#comment-body">Reply on their page</a>');
    // No reply link on your own comment.
    expect(await text(pal, "/u/writer/comments")).not.toContain("Reply on their page");
  });

  it("asks before removing a friend", async () => {
    expect(await text(writer, "/friends")).toContain('data-confirm-text="Remove Pal as a friend? This ends it for both of you."');
  });
});

describe("one menu everywhere", () => {
  it("the editor uses the main site menu, with the unread count", async () => {
    await call(env, "POST", "/messages/writer", { cookie: pal, form: { body: "yo" } });
    designAll(env);
    const editor = await text(writer, "/edit");
    for (const link of ['href="/bulletins"', 'href="/messages">Messages <span class="count">1</span>', 'href="/library">Box library']) expect(editor).toContain(link);
  });
});

describe("editor helpers", () => {
  it("draws stand-ins for players in the editor preview, keeping their height", async () => {
    const { embedStandIns } = await import("../../server/site/editor/preview.js");
    const { compileLayout } = await import("../../src/compile.js");
    const { renderProfileDocument } = await import("../../src/render.js");
    const { fakeHooks, MEDIA } = await import("../helpers.js");
    const c = await compileLayout({ version: 1, containers: [{ id: "v", type: "embed", props: { provider: "youtube", id: "dQw4w9WgXcQ" } }] }, { hooks: fakeHooks, mediaOrigin: MEDIA });
    const doc = renderProfileDocument(c, { user: { name: "x" } }, { mediaOrigin: MEDIA });
    expect(doc).toContain('<iframe class="embed-frame"');
    const out = embedStandIns(doc);
    expect(out).not.toContain("<iframe");
    expect(out).toMatch(/<div class="embed-standin" style="height:\d+px">&#9654; YouTube player/);
  });

  it("offers every template but the attack demo, with valid colours only", async () => {
    const { galleryPresets, presetSwatches } = await import("../../server/site/editor/preview.js");
    const { PRESETS } = await import("../../playground/presets.js");
    const keys = galleryPresets(PRESETS).map(([k]) => k);
    expect(keys).toContain("classic");
    expect(keys).not.toContain("attack");
    for (const [, p] of galleryPresets(PRESETS)) for (const c of presetSwatches(p.layout)) expect(c).toMatch(/^#[0-9a-f]{3,8}$/i);
    expect(presetSwatches({ version: 1, theme: { bg: "red;background:url(x)" }, containers: [] } as never)).toEqual([]);
  });

  it("the profile API says up front when scripts are still locked", async () => {
    const api = async (cookie: string) => (await (await call(env, "GET", "/api/profile", { cookie })).json()) as { scripting: { allowed: boolean; needFriends?: number; friends?: number } };
    expect((await api(pal)).scripting).toEqual({ allowed: true });
    await call(env, "POST", "/admin/settings", { cookie: writer, form: { script_unlock_friends: "5" } });
    const s = (await api(pal)).scripting;
    expect(s.allowed).toBe(false);
    expect(s.needFriends).toBe(5);
    expect(typeof s.friends).toBe("number");
    // Admins can always script.
    expect((await api(writer)).scripting.allowed).toBe(true);
  });
});
