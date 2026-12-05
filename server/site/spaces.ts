/**
 * Connected scripts ("spaces"), phase 1: shared scoreboards between friends' profiles.
 *
 * A host's script declares `--@space starboard board`; saving the profile opens the space. A
 * friend's script declares `--@join host/starboard`; saving pairs their profile with it, if the
 * two are friends. When a visitor scores on either page, the profile frame passes the score to
 * the page around it (the site origin, which holds the visitor's session), and the page posts it
 * here. The first time, the page asks the visitor to Join; nothing is saved before they do.
 *
 * The server decides who is writing (the session), whether the page may write (pairing and
 * friendship, checked again on every write) and how often (the same hourly throttle as High
 * scores). Like High scores, a determined visitor can fake a score; the host can clear the board.
 */
import type { CompiledProfile } from "../../src/compile.js";
import type { Diagnostic } from "../../src/diagnostics.js";
import { MAX_COUNTER_STEP, MAX_STORE_TEXT, mergeSpaceTags, SPACE_KINDS, SPACE_REF, spaceTagProblems, STORE_KEY } from "../../src/script/spaces.js";
import type { D1Database } from "../shared/d1.js";
import { readForm, redirect } from "../shared/http.js";
import { html } from "../shared/html.js";
import { hustleCheck } from "../shared/hustle.js";
import { loadSettings, type SiteSettings, type SpaceSettings } from "../shared/settings.js";
import { FRIENDS_SQL, spaceContents, type SpaceRow } from "../shared/spaces.js";
import { isLocked, recordFailure } from "../shared/throttle.js";
import { json, type Ctx } from "./context.js";
import { loadBlocklist } from "./profile-api.js";
import { findUser } from "./friends.js";
import { access } from "./privacy.js";
import { blockState } from "./safety.js";
import type { SessionUser } from "./session.js";

const warn = (message: string): Diagnostic => ({ level: "warning", source: "Shared boards", message });

/** Every script a compiled profile carries. */
export const profileScripts = (c: Pick<CompiledProfile, "script" | "boxScripts">): string[] => [c.script ?? "", ...(c.boxScripts ?? []).map((b) => b.script)].filter((s) => s.trim());

/**
 * Brings the profile's spaces in line with its scripts after a save: opens declared spaces,
 * closes ones no longer declared (keeping their boards), and pairs or unpairs joined ones.
 * Returns warnings for the editor, in plain words.
 */
export async function syncSpaces(db: D1Database, me: { id: number; username: string }, compiled: Pick<CompiledProfile, "script" | "boxScripts">, limits: SpaceSettings, now: number): Promise<Diagnostic[]> {
  const scripts = profileScripts(compiled);
  const out: Diagnostic[] = [...new Set(scripts.flatMap(spaceTagProblems))].map(warn);
  const tags = mergeSpaceTags(scripts);

  // Hosted spaces.
  let hosts = tags.hosts.filter((h) => (SPACE_KINDS as readonly string[]).includes(h.kind));
  if (hosts.length > limits.perProfile) {
    out.push(warn(`A profile may host ${limits.perProfile} shared boards. These weren't opened: ${hosts.slice(limits.perProfile).map((h) => h.name).join(", ")}.`));
    hosts = hosts.slice(0, limits.perProfile);
  }
  const statements = hosts.map((h) =>
    db
      .prepare(
        `INSERT INTO spaces (owner_id, name, kind, created_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (owner_id, name) DO UPDATE SET kind = ?3, closed_at = NULL`,
      )
      .bind(me.id, h.name, h.kind, now),
  );
  const keep = hosts.map((h) => h.name);
  statements.push(
    db
      .prepare(`UPDATE spaces SET closed_at = ?2 WHERE owner_id = ?1 AND closed_at IS NULL${keep.length ? ` AND name NOT IN (${keep.map((_, i) => `?${i + 3}`).join(",")})` : ""}`)
      .bind(me.id, now, ...keep),
  );
  await db.batch(statements);

  // Joined spaces. A profile's own spaces need no pairing.
  let joins = tags.joins.filter((j) => j.host !== me.username);
  if (joins.length > limits.joinsPerProfile) {
    out.push(warn(`A profile may join ${limits.joinsPerProfile} shared boards. These weren't joined: ${joins.slice(limits.joinsPerProfile).map((j) => `${j.host}/${j.name}`).join(", ")}.`));
    joins = joins.slice(0, limits.joinsPerProfile);
  }
  const paired: number[] = [];
  for (const j of joins) {
    const space = await db
      .prepare(
        `SELECT s.id, u.display_name, ${FRIENDS_SQL("u.id", "?3")} AS friends,
                (SELECT COUNT(*) FROM space_members m WHERE m.space_id = s.id AND m.member_id != ?3) AS members
         FROM spaces s JOIN users u ON u.id = s.owner_id WHERE u.username = ?1 AND s.name = ?2 AND s.closed_at IS NULL`,
      )
      .bind(j.host, j.name, me.id)
      .first<{ id: number; display_name: string; friends: number; members: number }>();
    const label = `${j.host}/${j.name}`;
    if (!space) out.push(warn(`${label}: there's no open board by that name. Check the username and the board's name.`));
    else if (!space.friends) out.push(warn(`${label}: only ${space.display_name}'s friends can join this board. It will work once you're friends.`));
    else if (space.members >= limits.membersMax) out.push(warn(`${label}: this board already has ${limits.membersMax} profiles, the most it can have.`));
    else {
      await db.prepare("INSERT OR IGNORE INTO space_members (space_id, member_id, joined_at) VALUES (?, ?, ?)").bind(space.id, me.id, now).run();
      paired.push(space.id);
    }
  }
  await db
    .prepare(`DELETE FROM space_members WHERE member_id = ?1${paired.length ? ` AND space_id NOT IN (${paired.map((_, i) => `?${i + 2}`).join(",")})` : ""}`)
    .bind(me.id, ...paired)
    .run();
  return out;
}

interface Resolved extends SpaceRow {
  name: string;
  /** host/name */
  full: string;
  host: { id: number; username: string; display_name: string };
}

const NOBODY = () => json({ error: "There's no shared space here." }, 404);

/**
 * Finds the space a script names (`ref`) from the page of `viaName`, as `me` sees it: the page
 * must be open to `me`, paired with the space (or be the host's own), its owner still the host's
 * friend, and no block either way between `me` and the host. Null when any of that fails.
 */
async function resolve(ctx: Ctx, me: SessionUser, ref: string, viaName: unknown): Promise<Resolved | null> {
  const m = SPACE_REF.exec(ref.toLowerCase());
  if (!m || typeof viaName !== "string") return null;
  const via = await findUser(ctx.db, viaName);
  if (!via || (await access(ctx.db, me.id, via.id)) !== "open") return null;
  const host = m[1] ? await findUser(ctx.db, m[1]) : via;
  if (!host) return null;
  const space = await ctx.db
    .prepare("SELECT id, name, kind, counter FROM spaces WHERE owner_id = ? AND name = ? AND closed_at IS NULL")
    .bind(host.id, m[2])
    .first<{ id: number; name: string; kind: string; counter: number }>();
  if (!space) return null;
  if (via.id !== host.id) {
    const ok = await ctx.db
      .prepare(`SELECT 1 AS ok FROM space_members WHERE space_id = ?1 AND member_id = ?2 AND ${FRIENDS_SQL("?2", "?3")}`)
      .bind(space.id, via.id, host.id)
      .first<{ ok: number }>();
    if (!ok) return null;
  }
  if ((await blockState(ctx.db, me.id, host.id)) !== "none") return null;
  return { ...space, full: `${host.username}/${space.name}`, host };
}

async function readJson(ctx: Ctx): Promise<Record<string, unknown> | Response> {
  if (!(ctx.req.headers.get("Content-Type") ?? "").toLowerCase().startsWith("application/json")) return json({ error: "Expected JSON." }, 415);
  try {
    const body = JSON.parse((await ctx.req.text()).slice(0, 8192));
    return body && typeof body === "object" ? body : json({ error: "That wasn't valid JSON." }, 400);
  } catch {
    return json({ error: "That wasn't valid JSON." }, 400);
  }
}

async function switchedOn(ctx: Ctx): Promise<SiteSettings | Response> {
  const settings = await loadSettings(ctx.db);
  if (!settings.scriptingEnabled || !settings.spaces.enabled) return json({ error: "Shared spaces are switched off right now." }, 403);
  return settings;
}

/**
 * Whether `me` has joined the space. If not, and this request isn't their Join, answers 428 with
 * what the page should tell them; nothing is saved before they press Join.
 */
async function ensureJoined(ctx: Ctx, me: SessionUser, space: Resolved, join: unknown): Promise<Response | null> {
  const joined = await ctx.db.prepare("SELECT 1 AS ok FROM space_players WHERE space_id = ? AND user_id = ?").bind(space.id, me.id).first();
  if (joined) return null;
  if (join !== true) {
    const pages = await ctx.db.prepare("SELECT COUNT(*) AS n FROM space_members WHERE space_id = ?").bind(space.id).first<{ n: number }>();
    return json({ join: true, kind: space.kind, space: space.full, host: space.host.display_name, board: space.name, pages: (pages?.n ?? 0) + 1 }, 428);
  }
  await ctx.db.prepare("INSERT OR IGNORE INTO space_players (space_id, user_id, joined_at, updated_at) VALUES (?1, ?2, ?3, ?3)").bind(space.id, me.id, ctx.now).run();
  ctx.track("space-join");
  return null;
}

const contentsFor = async (ctx: Ctx, me: SessionUser, space: Resolved) => {
  const c = (await spaceContents(ctx.db, [space], ctx.url.origin, me.id)).get(space.id)!;
  return c.kind === "board"
    ? { kind: "board", top: c.scores.map((r) => ({ name: r.name, score: r.score })) }
    : c.kind === "store"
      ? { kind: "store", entries: c.entries }
      : { kind: "counter", value: c.value };
};

/**
 * A score for a shared board, from the profile page of `via` (where the visitor is playing).
 * Body: { space, via, score, join? }. Answers 428 when the visitor hasn't joined the board yet;
 * they join by sending the score again with join: true.
 */
export async function submit(ctx: Ctx, me: SessionUser): Promise<Response> {
  const body = await readJson(ctx);
  if (body instanceof Response) return body;
  const score = body.score;
  if (typeof score !== "number" || !Number.isInteger(score) || Math.abs(score) > 1_000_000_000) return json({ error: "Scores are whole numbers." }, 400);
  if (typeof body.space !== "string" || !SPACE_REF.test(body.space.toLowerCase()) || typeof body.via !== "string") return json({ error: "That isn't a shared board." }, 400);
  const settings = await switchedOn(ctx);
  if (settings instanceof Response) return settings;
  const space = await resolve(ctx, me, body.space, body.via);
  if (!space || space.kind !== "board") return NOBODY();
  const ask = await ensureJoined(ctx, me, space, body.join);
  if (ask) return ask;

  const key = `space:${me.id}:${space.id}`;
  if (await isLocked(ctx.db, [key], ctx.now)) return json({ error: "That's a lot of games for one hour. Try again later." }, 429);
  await recordFailure(ctx.db, key, { max: settings.scoreSubmitsPerHour, windowSeconds: 3600, lockSeconds: 3600 }, ctx.now);
  await ctx.db
    .prepare("UPDATE space_players SET best = ?3, updated_at = ?4 WHERE space_id = ?1 AND user_id = ?2 AND (best IS NULL OR ?3 > best)")
    .bind(space.id, me.id, score, ctx.now)
    .run();
  ctx.track("space-score");
  const data = await contentsFor(ctx, me, space);
  return json({ ok: true, space: space.full, top: data.kind === "board" ? data.top : [], data });
}

/** Per visitor and space: the most entries one visitor may keep in one store. */
export const MAX_KEYS_PER_VISITOR = 50;

/**
 * A store entry (op "set": { key, value }, value null removes it) or a counter step (op "add":
 * { n }). Store writes need the visitor to have joined, like boards; counters keep nothing
 * about who added, so they don't. Text goes through the same anti-hustle check as comments.
 */
export async function write(ctx: Ctx, me: SessionUser): Promise<Response> {
  const body = await readJson(ctx);
  if (body instanceof Response) return body;
  if (typeof body.space !== "string" || !SPACE_REF.test(body.space.toLowerCase()) || typeof body.via !== "string") return json({ error: "That isn't a shared space." }, 400);
  if (body.op !== "set" && body.op !== "add") return json({ error: "Unknown change." }, 400);
  const settings = await switchedOn(ctx);
  if (settings instanceof Response) return settings;
  const space = await resolve(ctx, me, body.space, body.via);
  if (!space) return NOBODY();
  if ((body.op === "set" && space.kind !== "store") || (body.op === "add" && space.kind !== "counter"))
    return json({ error: `"${space.full}" is a ${space.kind}, which can't do that.` }, 409);

  let n = 0;
  let key = "";
  let value: string | number | boolean | null = null;
  if (body.op === "add") {
    n = typeof body.n === "number" && Number.isInteger(body.n) ? body.n : NaN;
    if (!(Math.abs(n) >= 1 && Math.abs(n) <= MAX_COUNTER_STEP)) return json({ error: `A counter moves by 1 to ${MAX_COUNTER_STEP} at a time.` }, 400);
  } else {
    key = typeof body.key === "string" ? body.key : "";
    if (!STORE_KEY.test(key)) return json({ error: "That isn't a store key." }, 400);
    const v = body.value;
    if (typeof v === "string") {
      if (v.length > MAX_STORE_TEXT || new TextEncoder().encode(JSON.stringify(v)).length > settings.spaces.valueBytes) return json({ error: "That's too much text for one entry." }, 413);
      const why = hustleCheck(`${key}\n${v}`, await loadBlocklist(ctx.db));
      if (why) return json({ error: `That can't go on a shared space: it ${why}.` }, 422);
      value = v;
    } else if (typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 1e12)) value = v;
    else if (v !== null) return json({ error: "A store holds text, a number or true/false." }, 400);
    const ask = await ensureJoined(ctx, me, space, body.join);
    if (ask) return ask;
  }

  const limitKey = `spacew:${me.id}:${space.id}`;
  if (await isLocked(ctx.db, [limitKey], ctx.now)) return json({ error: "Slow down a little: try again in a minute." }, 429);
  await recordFailure(ctx.db, limitKey, { max: settings.spaces.writesPerMinute, windowSeconds: 60, lockSeconds: 60 }, ctx.now);

  if (body.op === "add") {
    await ctx.db.prepare("UPDATE spaces SET counter = MAX(-1000000000000, MIN(1000000000000, counter + ?2)) WHERE id = ?1").bind(space.id, n).run();
    space.counter = (await ctx.db.prepare("SELECT counter FROM spaces WHERE id = ?").bind(space.id).first<{ counter: number }>())?.counter ?? 0;
    ctx.track("space-write");
  } else if (value === null) {
    await ctx.db.prepare("DELETE FROM space_entries WHERE space_id = ? AND user_id = ? AND key = ?").bind(space.id, me.id, key).run();
  } else {
    const exists = await ctx.db.prepare("SELECT 1 AS ok FROM space_entries WHERE space_id = ? AND user_id = ? AND key = ?").bind(space.id, me.id, key).first();
    if (!exists) {
      const counts = await ctx.db
        .prepare("SELECT COUNT(*) AS total, SUM(user_id = ?2) AS mine FROM space_entries WHERE space_id = ?1")
        .bind(space.id, me.id)
        .first<{ total: number; mine: number | null }>();
      if ((counts?.total ?? 0) >= settings.spaces.storeRows) return json({ error: "This store is full. Changing your own entries still works." }, 409);
      if ((counts?.mine ?? 0) >= MAX_KEYS_PER_VISITOR) return json({ error: `You can keep ${MAX_KEYS_PER_VISITOR} entries in one store.` }, 409);
    }
    await ctx.db
      .prepare(
        // REPLACE gives a changed entry a new rowid, so "newest first" holds within one second too.
        "INSERT OR REPLACE INTO space_entries (space_id, user_id, key, value, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)",
      )
      .bind(space.id, me.id, key, JSON.stringify(value), ctx.now)
      .run();
    ctx.track("space-write");
  }
  return json({ ok: true, space: space.full, data: await contentsFor(ctx, me, space) });
}

/**
 * Fresh contents of the spaces a profile's scripts use: GET /spaces/read?via=pal&space=a&space=b.
 * Reading needs no Join: it shows what anyone on that page can already see. Spaces the visitor
 * can't reach from that page are left out. `poll` says how often to ask again.
 */
export async function read(ctx: Ctx, me: SessionUser): Promise<Response> {
  const settings = await loadSettings(ctx.db);
  const via = ctx.url.searchParams.get("via");
  const asked = [...new Set(ctx.url.searchParams.getAll("space").map((s) => s.toLowerCase()))].slice(0, 20);
  const out: { space: string; asked: string; data: unknown }[] = [];
  if (settings.scriptingEnabled && settings.spaces.enabled)
    for (const ref of asked) {
      const space = await resolve(ctx, me, ref, via);
      if (space) out.push({ space: space.full, asked: ref, data: await contentsFor(ctx, me, space) });
    }
  return new Response(JSON.stringify({ poll: settings.spaces.pollSeconds, spaces: out }), {
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

/** The host clears one of their spaces: a board's scores, a store's entries, a counter's number. */
export async function clear(ctx: Ctx, me: SessionUser): Promise<Response> {
  const form = await readForm(ctx.req);
  const name = String(form?.get("name") ?? "").toLowerCase();
  const mine = "(SELECT id FROM spaces WHERE owner_id = ?1 AND name = ?2)";
  await ctx.db.batch([
    ctx.db.prepare(`UPDATE space_players SET best = NULL WHERE space_id IN ${mine}`).bind(me.id, name),
    ctx.db.prepare(`DELETE FROM space_entries WHERE space_id IN ${mine}`).bind(me.id, name),
    ctx.db.prepare("UPDATE spaces SET counter = 0 WHERE owner_id = ?1 AND name = ?2").bind(me.id, name),
  ]);
  return redirect("/edit");
}

/** The shared spaces a member has joined, for Settings. */
export async function joinedSpaces(db: D1Database, me: number) {
  try {
    const rows = await db
      .prepare(
        `SELECT s.id, s.name, s.kind, u.username, u.display_name, p.best,
                (SELECT COUNT(*) FROM space_entries e WHERE e.space_id = s.id AND e.user_id = ?1) AS entries
         FROM space_players p JOIN spaces s ON s.id = p.space_id JOIN users u ON u.id = s.owner_id
         WHERE p.user_id = ?1 ORDER BY p.joined_at DESC LIMIT 100`,
      )
      .bind(me)
      .all<{ id: number; name: string; kind: string; username: string; display_name: string; best: number | null; entries: number }>();
    return rows.results;
  } catch {
    return [];
  }
}

/** The Settings panel listing joined spaces, each with a Leave button. */
export function joinedPanel(list: Awaited<ReturnType<typeof joinedSpaces>>) {
  return html`<section class="panel" id="shared-spaces"><h2>Shared boards and stores you joined</h2><div class="body">
<p class="muted">When you press Join on a friend's game, your display name and best score (boards) or what you add (stores) show on every profile that shows it. Leaving removes all of it.</p>
${
  list.length
    ? html`<ul class="joined-spaces">${list.map(
        (s) =>
          html`<li><b>${s.username}/${s.name}</b> (${s.kind}, hosted by ${s.display_name})${s.kind === "board" && s.best !== null ? html`: your best is ${s.best}` : ""}${
            s.kind === "store" ? html`: ${s.entries} ${s.entries === 1 ? "entry" : "entries"} of yours` : ""
          } <form method="post" action="/spaces/leave" class="inline"><input type="hidden" name="id" value="${s.id}"><button type="submit" class="secondary small">Leave and remove mine</button></form></li>`,
      )}</ul>`
    : html`<p>You haven't joined any yet.</p>`
}
</div></section>`;
}

/** Leaves a space: the visitor's Join, score and store entries go. */
export async function leave(ctx: Ctx, me: SessionUser): Promise<Response> {
  const form = await readForm(ctx.req);
  const id = Number(form?.get("id"));
  if (Number.isInteger(id))
    await ctx.db.batch([
      ctx.db.prepare("DELETE FROM space_entries WHERE space_id = ? AND user_id = ?").bind(id, me.id),
      ctx.db.prepare("DELETE FROM space_players WHERE space_id = ? AND user_id = ?").bind(id, me.id),
    ]);
  return redirect("/settings#shared-spaces");
}
