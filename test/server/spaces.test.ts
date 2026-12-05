/** Connected scripts, phase 1: shared boards between friends' profiles (server/site/spaces.ts). */
import { beforeEach, describe, expect, it } from "vitest";
import site from "../../server/site/index.js";
import type { Layout } from "../../src/model.js";
import { BOOT, call, fetchContent, inviteLink, join, key, makeEnv, saveLayout, SITE, type Env } from "./harness.js";

let env: Env;
let writer: string; // hosts the board
let pal: string; // writer's friend, joins the board
let joe: string; // writer's friend too, but not pal's: a visitor on pal's page
beforeEach(async () => {
  env = makeEnv();
  writer = (await join(env, BOOT, "writer", "correct horse battery", "Writer Person")).cookie;
  pal = (await join(env, await inviteLink(env, writer, "pal"), "pal", "another good password", "Pal Friend")).cookie;
  joe = (await join(env, await inviteLink(env, writer, "joe"), "joe", "a third good password", "Joe Visitor")).cookie;
});

const host: Layout = {
  version: 1,
  containers: [{ id: "board", type: "high-scores", props: { count: 5, space: "starboard" } }],
  script: "--@space starboard board\nspace():submit(1)\n",
};
const member = (ref = "writer/starboard"): Layout => ({
  version: 1,
  containers: [{ id: "board", type: "high-scores", props: { count: 5, space: ref } }],
  script: `--@join ${ref}\nspace():submit(1)\n`,
});

function submit(cookie: string | undefined, body: Record<string, unknown>) {
  const headers = new Headers({ "Content-Type": "application/json", Origin: SITE });
  if (cookie) headers.set("Cookie", cookie);
  return site.fetch(new Request(`${SITE}/spaces/submit`, { method: "POST", headers, body: JSON.stringify(body) }), env.siteEnv);
}
const q = <T>(sql: string, ...args: (string | number)[]) => env.DB.raw.prepare(sql).all(...args) as T[];

async function frameDoc(name: string, as: string): Promise<string> {
  const html = await (await call(env, "GET", `/u/${name}`, { cookie: as })).text();
  const src = /<iframe class="profile-frame" src="([^"]+)"/.exec(html)![1].replace(/&#38;/g, "&");
  return (await fetchContent(env, src)).text();
}

describe("shared boards", () => {
  it("opens a board on save, pairs a friend's profile, and asks a visitor to Join first", async () => {
    expect((await saveLayout(env, writer, host)).body.diagnostics).toEqual([]);
    expect(q("SELECT name, kind, closed_at FROM spaces")).toEqual([{ name: "starboard", kind: "board", closed_at: null }]);
    expect((await saveLayout(env, pal, member())).body.diagnostics).toEqual([]);
    expect(q("SELECT COUNT(*) AS n FROM space_members")).toEqual([{ n: 1 }]);

    // The page around the frame tells the frame which profile it is.
    const page = await (await call(env, "GET", "/u/pal", { cookie: joe })).text();
    expect(page).toContain('data-via="pal"');

    // Joe plays on pal's page: nothing is saved until he presses Join.
    const first = await submit(joe, { space: "writer/starboard", via: "pal", score: 7 });
    expect(first.status).toBe(428);
    expect(await first.json()).toEqual({ join: true, space: "writer/starboard", host: "Writer Person", board: "starboard", pages: 2 });
    expect(q("SELECT COUNT(*) AS n FROM space_players")).toEqual([{ n: 0 }]);

    const joined = await submit(joe, { space: "writer/starboard", via: "pal", score: 7, join: true });
    expect(joined.status).toBe(200);
    expect(await joined.json()).toEqual({ ok: true, space: "writer/starboard", top: [{ name: "Joe Visitor", score: 7 }] });
    // Lower scores don't replace the best one; higher ones do. The host's page writes by short name.
    await submit(joe, { space: "writer/starboard", via: "pal", score: 3 });
    expect(q("SELECT best FROM space_players")).toEqual([{ best: 7 }]);
    const own = await submit(writer, { space: "starboard", via: "writer", score: 9, join: true });
    expect((await own.json()).top).toEqual([
      { name: "Writer Person", score: 9 },
      { name: "Joe Visitor", score: 7 },
    ]);

    // Both profiles draw the same board.
    for (const [name, as] of [
      ["writer", pal],
      ["pal", writer],
    ] as const) {
      const doc = await frameDoc(name, as);
      expect(doc).toContain('data-space="writer/starboard"');
      expect(doc).toMatch(/Writer Person<\/a> <span class="score">9/);
    }
  });

  it("only pairs friends' profiles, and says why in plain words", async () => {
    await saveLayout(env, writer, host);
    await saveLayout(env, pal, { ...host, script: "--@space palboard board\n" });
    // Joe isn't pal's friend, so he can't pair with pal's board.
    const notes = (await saveLayout(env, joe, member("pal/palboard"))).body.diagnostics!.map((d) => d.message).join("\n");
    expect(notes).toMatch(/only Pal Friend's friends can join/);
    expect((await saveLayout(env, joe, member("pal/nothing"))).body.diagnostics!.map((d) => d.message).join()).toMatch(/no open board/);
    expect(q("SELECT COUNT(*) AS n FROM space_members")).toEqual([{ n: 0 }]);
    // A visitor can't write through an unpaired page either.
    expect((await submit(writer, { space: "pal/palboard", via: "joe", score: 1, join: true })).status).toBe(404);
  });

  it("stops writes when the friendship ends, the page unpairs, or the host blocks the visitor", async () => {
    await saveLayout(env, writer, host);
    await saveLayout(env, pal, member());
    const play = () => submit(joe, { space: "writer/starboard", via: "pal", score: 5, join: true });
    expect((await play()).status).toBe(200);

    await call(env, "POST", "/friends/remove", { cookie: writer, form: { name: "pal" } });
    expect(q("SELECT COUNT(*) AS n FROM friends WHERE status = 'accepted' AND ((user_id = 1 AND friend_id = 2) OR (user_id = 2 AND friend_id = 1))")).toEqual([{ n: 0 }]);
    expect((await play()).status).toBe(404);
    // Pal's page no longer shows the board either.
    expect(await frameDoc("pal", joe)).not.toContain("Joe Visitor");

    env.DB.raw.exec("INSERT INTO friends (user_id, friend_id, status, created_at) VALUES (1, 2, 'accepted', 0), (2, 1, 'accepted', 0)");
    expect((await play()).status).toBe(200);
    await saveLayout(env, pal, { version: 1, containers: [] });
    expect((await play()).status).toBe(404);

    await saveLayout(env, pal, member());
    expect((await play()).status).toBe(200);
    await call(env, "POST", "/u/joe/block", { cookie: writer });
    expect((await play()).status).toBe(404);
  });

  it("closes a board when its line goes, keeps its scores, and reopens it", async () => {
    await saveLayout(env, writer, host);
    await submit(writer, { space: "starboard", via: "writer", score: 4, join: true });
    await saveLayout(env, writer, { version: 1, containers: [] });
    expect(q<{ closed_at: number | null }>("SELECT closed_at FROM spaces")[0].closed_at).not.toBeNull();
    expect((await submit(writer, { space: "starboard", via: "writer", score: 5 })).status).toBe(404);
    await saveLayout(env, writer, host);
    expect(q("SELECT closed_at FROM spaces")).toEqual([{ closed_at: null }]);
    expect(q("SELECT best FROM space_players")).toEqual([{ best: 4 }]);
  });

  it("refuses what it should: signed out, bad input, switched off, too many boards", async () => {
    await saveLayout(env, writer, host);
    expect((await submit(undefined, { space: "starboard", via: "writer", score: 1 })).status).toBe(401);
    expect((await submit(joe, { space: "starboard", via: "writer", score: 1.5 })).status).toBe(400);
    expect((await submit(joe, { space: "../x", via: "writer", score: 1 })).status).toBe(400);
    expect((await submit(joe, { space: "nope", via: "writer", score: 1 })).status).toBe(404);
    const h = new Headers({ "Content-Type": "text/plain", Origin: SITE, Cookie: joe });
    expect((await site.fetch(new Request(`${SITE}/spaces/submit`, { method: "POST", headers: h, body: "{}" }), env.siteEnv)).status).toBe(415);

    env.DB.raw.prepare("INSERT OR REPLACE INTO site_settings (key, value, updated_at) VALUES ('spaces_enabled', '0', 0)").run();
    expect((await submit(joe, { space: "starboard", via: "writer", score: 1, join: true })).status).toBe(403);
    env.DB.raw.prepare("INSERT OR REPLACE INTO site_settings (key, value, updated_at) VALUES ('spaces_enabled', '1', 0), ('spaces_per_profile', '1', 0)").run();
    const notes = (await saveLayout(env, writer, { ...host, script: "--@space a board\n--@space b board\n--@space c chat\n" })).body.diagnostics!.map((d) => d.message).join("\n");
    expect(notes).toMatch(/may host 1 shared boards/);
    expect(notes).toMatch(/only "board"/);
    expect(q("SELECT name FROM spaces WHERE closed_at IS NULL")).toEqual([{ name: "a" }]);
  });

  it("limits how often a visitor scores on one board", async () => {
    env.DB.raw.prepare("INSERT OR REPLACE INTO site_settings (key, value, updated_at) VALUES ('score_submits_per_hour', '2', 0)").run();
    await saveLayout(env, writer, host);
    const go = () => submit(joe, { space: "starboard", via: "writer", score: 1, join: true });
    expect((await go()).status).toBe(200);
    expect((await go()).status).toBe(200);
    expect((await go()).status).toBe(429);
  });

  it("lets the host clear a board, and delete-everything removes a player's rows", async () => {
    await saveLayout(env, writer, host);
    await submit(joe, { space: "starboard", via: "writer", score: 6, join: true });
    await call(env, "POST", "/spaces/clear", { cookie: writer, form: { name: "starboard" } });
    expect(q("SELECT best FROM space_players")).toEqual([{ best: null }]);

    await submit(joe, { space: "starboard", via: "writer", score: 6 });
    const res = await call(env, "POST", "/settings/delete", { cookie: joe, form: { confirm_username: "joe", current_key: await key("joe", "a third good password") } });
    expect(res.status).toBeLessThan(400);
    expect(q("SELECT COUNT(*) AS n FROM space_players")).toEqual([{ n: 0 }]);
  });
});
