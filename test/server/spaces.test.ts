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

function submit(cookie: string | undefined, body: Record<string, unknown>, path = "/spaces/submit") {
  const headers = new Headers({ "Content-Type": "application/json", Origin: SITE });
  if (cookie) headers.set("Cookie", cookie);
  return site.fetch(new Request(`${SITE}${path}`, { method: "POST", headers, body: JSON.stringify(body) }), env.siteEnv);
}
const write = (cookie: string, body: Record<string, unknown>) => submit(cookie, body, "/spaces/write");
async function read(cookie: string, via: string, ...spaces: string[]) {
  const q = new URLSearchParams({ via });
  for (const sp of spaces) q.append("space", sp);
  const res = await call(env, "GET", `/spaces/read?${q}`, { cookie });
  return (await res.json()) as { poll: number; spaces: { space: string; asked: string; data: any }[] };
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
    expect(await first.json()).toEqual({ join: true, kind: "board", space: "writer/starboard", host: "Writer Person", board: "starboard", pages: 2 });
    expect(q("SELECT COUNT(*) AS n FROM space_players")).toEqual([{ n: 0 }]);

    const joined = await submit(joe, { space: "writer/starboard", via: "pal", score: 7, join: true });
    expect(joined.status).toBe(200);
    expect(await joined.json()).toMatchObject({ ok: true, space: "writer/starboard", top: [{ name: "Joe Visitor", score: 7 }], data: { kind: "board" } });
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
    expect(notes).toMatch(/a "board", a "store" or a "counter"/);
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

describe("shared stores and counters", () => {
  const stores: Layout = { version: 1, containers: [], script: "--@space moods store\n--@space hugs counter\n" };
  const joiner: Layout = { version: 1, containers: [], script: "--@join writer/moods\n--@join writer/hugs\n" };
  beforeEach(async () => {
    expect((await saveLayout(env, writer, stores)).body.diagnostics).toEqual([]);
    expect((await saveLayout(env, pal, joiner)).body.diagnostics).toEqual([]);
  });

  it("asks before a store keeps anything, then keeps each visitor's own entries apart", async () => {
    const first = await write(joe, { space: "writer/moods", via: "pal", op: "set", key: "mood", value: "happy" });
    expect(first.status).toBe(428);
    expect(await first.json()).toMatchObject({ join: true, kind: "store", board: "moods", pages: 2 });
    expect(q("SELECT COUNT(*) AS n FROM space_entries")).toEqual([{ n: 0 }]);

    expect((await write(joe, { space: "writer/moods", via: "pal", op: "set", key: "mood", value: "happy", join: true })).status).toBe(200);
    await write(writer, { space: "moods", via: "writer", op: "set", key: "mood", value: "emo", join: true });
    // Joe writes the same key again: only his own entry changes.
    const res = await write(joe, { space: "writer/moods", via: "pal", op: "set", key: "mood", value: "hyper" });
    expect(await res.json()).toEqual({
      ok: true,
      space: "writer/moods",
      data: { kind: "store", entries: [{ key: "mood", value: "hyper", mine: true }, { key: "mood", value: "emo" }] },
    });
    // Each reader sees their own marked; scripts never get names.
    const seen = await read(writer, "pal", "writer/moods");
    expect(seen.spaces[0].data.entries).toEqual([{ key: "mood", value: "hyper" }, { key: "mood", value: "emo", mine: true }]);
    expect(JSON.stringify(seen)).not.toMatch(/Joe|Writer Person/);
    // nil removes your own entry.
    await write(joe, { space: "writer/moods", via: "pal", op: "set", key: "mood", value: null });
    expect(q("SELECT value FROM space_entries")).toEqual([{ value: '"emo"' }]);
  });

  it("refuses hustle, oversize text, odd values, the wrong kind, and a full store", async () => {
    const set = (value: unknown, key = "k") => write(joe, { space: "writer/moods", via: "pal", op: "set", key, value, join: true });
    expect((await set("buy my stuff, link in bio")).status).toBe(422);
    expect((await set("x".repeat(201))).status).toBe(413);
    expect((await set({ nested: 1 })).status).toBe(400);
    expect((await set(1, "<script>")).status).toBe(400);
    expect((await write(joe, { space: "writer/moods", via: "pal", op: "add", n: 1 })).status).toBe(409);
    expect((await write(joe, { space: "writer/hugs", via: "pal", op: "set", key: "k", value: 1 })).status).toBe(409);
    env.DB.raw.prepare("INSERT OR REPLACE INTO site_settings (key, value, updated_at) VALUES ('space_store_rows', '10', 0)").run();
    for (let i = 0; i < 10; i++) expect((await set(i, `k${i}`)).status).toBe(200);
    expect((await set(1, "k10")).status).toBe(409);
    // Changing an entry you already have still works in a full store.
    expect((await set(99, "k3")).status).toBe(200);
  });

  it("counts without a Join, in small steps, and shares one number", async () => {
    const add = (cookie: string, via: string, space: string, n: number) => write(cookie, { space, via, op: "add", n });
    expect(await (await add(joe, "pal", "writer/hugs", 1)).json()).toEqual({ ok: true, space: "writer/hugs", data: { kind: "counter", value: 1 } });
    await add(writer, "writer", "hugs", 5);
    expect((await add(joe, "pal", "writer/hugs", 101)).status).toBe(400);
    expect((await add(joe, "pal", "writer/hugs", 0)).status).toBe(400);
    expect(q("SELECT COUNT(*) AS n FROM space_players")).toEqual([{ n: 0 }]);
    const seen = await read(joe, "pal", "writer/hugs", "writer/moods", "joe/nothing");
    expect(seen.poll).toBe(20);
    expect(seen.spaces.map((x) => [x.asked, x.data.kind])).toEqual([
      ["writer/hugs", "counter"],
      ["writer/moods", "store"],
    ]);
    expect(seen.spaces[0].data.value).toBe(6);
    // The rendered profile hands the same values to its scripts.
    const doc = await frameDoc("pal", joe);
    expect(doc).toContain("&quot;kind&quot;:&quot;counter&quot;,&quot;value&quot;:6");
  });

  it("limits writes per minute", async () => {
    env.DB.raw.prepare("INSERT OR REPLACE INTO site_settings (key, value, updated_at) VALUES ('space_writes_per_minute', '3', 0)").run();
    const add = () => write(joe, { space: "writer/hugs", via: "pal", op: "add", n: 1 });
    for (let i = 0; i < 3; i++) expect((await add()).status).toBe(200);
    expect((await add()).status).toBe(429);
  });

  it("stops reads and writes when pairing ends", async () => {
    await saveLayout(env, pal, { version: 1, containers: [] });
    expect((await write(joe, { space: "writer/hugs", via: "pal", op: "add", n: 1 })).status).toBe(404);
    expect((await read(joe, "pal", "writer/hugs")).spaces).toEqual([]);
  });

  it("lists joined spaces in Settings, and Leave removes the visitor's entries", async () => {
    await write(joe, { space: "writer/moods", via: "pal", op: "set", key: "mood", value: "happy", join: true });
    const settings = await (await call(env, "GET", "/settings", { cookie: joe })).text();
    expect(settings).toContain("writer/moods");
    expect(settings).toContain("1 entry of yours");
    const id = /name="id" value="(\d+)"/.exec(settings)![1];
    await call(env, "POST", "/spaces/leave", { cookie: joe, form: { id } });
    expect(q("SELECT COUNT(*) AS n FROM space_entries")).toEqual([{ n: 0 }]);
    expect(q("SELECT COUNT(*) AS n FROM space_players")).toEqual([{ n: 0 }]);
  });

  it("lets the host clear a store and a counter", async () => {
    await write(joe, { space: "writer/moods", via: "pal", op: "set", key: "mood", value: "happy", join: true });
    await write(joe, { space: "writer/hugs", via: "pal", op: "add", n: 3 });
    await call(env, "POST", "/spaces/clear", { cookie: writer, form: { name: "moods" } });
    await call(env, "POST", "/spaces/clear", { cookie: writer, form: { name: "hugs" } });
    expect(q("SELECT COUNT(*) AS n FROM space_entries")).toEqual([{ n: 0 }]);
    expect(q("SELECT counter FROM spaces WHERE name = 'hugs'")).toEqual([{ counter: 0 }]);
  });
});
