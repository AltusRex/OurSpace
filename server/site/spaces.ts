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
import { mergeSpaceTags, SPACE_KINDS, SPACE_REF, spaceTagProblems } from "../../src/script/spaces.js";
import type { D1Database } from "../shared/d1.js";
import { readForm, redirect } from "../shared/http.js";
import { loadSettings, type SpaceSettings } from "../shared/settings.js";
import { FRIENDS_SQL, topOfBoards } from "../shared/spaces.js";
import { isLocked, recordFailure } from "../shared/throttle.js";
import { json, type Ctx } from "./context.js";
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

/**
 * A score for a shared board, from the profile page of `via` (where the visitor is playing).
 * Body: { space, via, score, join? }. Answers 428 with what to tell the visitor when they
 * haven't joined the board yet; they join by sending the score again with join: true.
 */
export async function submit(ctx: Ctx, me: SessionUser): Promise<Response> {
  if (!(ctx.req.headers.get("Content-Type") ?? "").toLowerCase().startsWith("application/json")) return json({ error: "Expected JSON." }, 415);
  let body: { space?: unknown; via?: unknown; score?: unknown; join?: unknown };
  try {
    body = JSON.parse((await ctx.req.text()).slice(0, 400));
  } catch {
    return json({ error: "That wasn't valid JSON." }, 400);
  }
  const score = body?.score;
  if (typeof score !== "number" || !Number.isInteger(score) || Math.abs(score) > 1_000_000_000) return json({ error: "Scores are whole numbers." }, 400);
  const asked = typeof body.space === "string" ? body.space.toLowerCase() : "";
  const ref = SPACE_REF.exec(asked);
  if (!ref || typeof body.via !== "string") return json({ error: "That isn't a shared board." }, 400);

  const settings = await loadSettings(ctx.db);
  if (!settings.scriptingEnabled || !settings.spaces.enabled) return json({ error: "Shared boards are switched off right now." }, 403);

  // The page the visitor is on, and the board's host. A short name is the page's own board.
  const via = await findUser(ctx.db, body.via);
  const nobody = json({ error: "There's no shared board here." }, 404);
  if (!via || (await access(ctx.db, me.id, via.id)) !== "open") return nobody;
  const host = ref[1] ? await findUser(ctx.db, ref[1]) : via;
  if (!host) return nobody;
  const space = await ctx.db
    .prepare("SELECT id, name FROM spaces WHERE owner_id = ? AND name = ? AND kind = 'board' AND closed_at IS NULL")
    .bind(host.id, ref[2])
    .first<{ id: number; name: string }>();
  if (!space) return nobody;
  // The page must still be paired with the board, and its owner still the host's friend.
  if (via.id !== host.id) {
    const ok = await ctx.db
      .prepare(`SELECT 1 AS ok FROM space_members WHERE space_id = ?1 AND member_id = ?2 AND ${FRIENDS_SQL("?2", "?3")}`)
      .bind(space.id, via.id, host.id)
      .first<{ ok: number }>();
    if (!ok) return nobody;
  }
  // Blocks either way keep a visitor off the host's board.
  if ((await blockState(ctx.db, me.id, host.id)) !== "none") return nobody;

  const full = `${host.username}/${space.name}`;
  const joined = await ctx.db.prepare("SELECT 1 AS ok FROM space_players WHERE space_id = ? AND user_id = ?").bind(space.id, me.id).first();
  if (!joined) {
    if (body.join !== true) {
      const pages = await ctx.db.prepare("SELECT COUNT(*) AS n FROM space_members WHERE space_id = ?").bind(space.id).first<{ n: number }>();
      return json({ join: true, space: full, host: host.display_name, board: space.name, pages: (pages?.n ?? 0) + 1 }, 428);
    }
    await ctx.db.prepare("INSERT OR IGNORE INTO space_players (space_id, user_id, joined_at, updated_at) VALUES (?1, ?2, ?3, ?3)").bind(space.id, me.id, ctx.now).run();
    ctx.track("space-join");
  }

  const key = `space:${me.id}:${space.id}`;
  if (await isLocked(ctx.db, [key], ctx.now)) return json({ error: "That's a lot of games for one hour. Try again later." }, 429);
  await recordFailure(ctx.db, key, { max: settings.scoreSubmitsPerHour, windowSeconds: 3600, lockSeconds: 3600 }, ctx.now);
  await ctx.db
    .prepare("UPDATE space_players SET best = ?3, updated_at = ?4 WHERE space_id = ?1 AND user_id = ?2 AND (best IS NULL OR ?3 > best)")
    .bind(space.id, me.id, score, ctx.now)
    .run();
  ctx.track("space-score");
  const top = (await topOfBoards(ctx.db, [space.id], ctx.url.origin)).get(space.id) ?? [];
  return json({ ok: true, space: full, top: top.map((r) => ({ name: r.name, score: r.score })) });
}

/** The host clears one of their boards (scores only; who joined is kept). */
export async function clear(ctx: Ctx, me: SessionUser): Promise<Response> {
  const form = await readForm(ctx.req);
  const name = String(form?.get("name") ?? "").toLowerCase();
  await ctx.db
    .prepare("UPDATE space_players SET best = NULL WHERE space_id IN (SELECT id FROM spaces WHERE owner_id = ? AND name = ?)")
    .bind(me.id, name)
    .run();
  return redirect("/edit");
}
