/**
 * High scores for profile games. A profile script calls scores.submit(n); the profile frame
 * passes it to the profile page, which posts it here as the signed-in visitor. Each visitor
 * keeps only their best score per profile.
 *
 * Scores are reported by the visitor's own browser, so someone determined can fake one. That's
 * accepted for a fun board: the limits below stop floods, and the owner can clear the board.
 */
import { readForm, redirect } from "../shared/http.js";
import { loadSettings } from "../shared/settings.js";
import { isLocked, recordFailure } from "../shared/throttle.js";
import { json, type Ctx } from "./context.js";
import { findUser } from "./friends.js";
import { access } from "./privacy.js";
import type { SessionUser } from "./session.js";

export const MAX_SCORE = 1_000_000_000;

export async function topScores(ctx: Ctx, profileId: number, limit = 25) {
  const rows = await ctx.db
    .prepare(
      `SELECT u.username, u.display_name AS name, s.score FROM scores s JOIN users u ON u.id = s.user_id
       WHERE s.profile_id = ? ORDER BY s.score DESC, s.updated_at LIMIT ?`,
    )
    .bind(profileId, limit)
    .all<{ username: string; name: string; score: number }>();
  return rows.results.map((r) => ({ name: r.name, score: r.score }));
}

export async function submit(ctx: Ctx, me: SessionUser, name: string): Promise<Response> {
  if (!(ctx.req.headers.get("Content-Type") ?? "").toLowerCase().startsWith("application/json")) return json({ error: "Expected JSON." }, 415);
  const owner = await findUser(ctx.db, name);
  if (!owner || (await access(ctx.db, me.id, owner.id)) !== "open") return json({ error: "Nobody here goes by that name." }, 404);
  let body: { score?: unknown };
  try {
    body = JSON.parse((await ctx.req.text()).slice(0, 200));
  } catch {
    return json({ error: "That wasn't valid JSON." }, 400);
  }
  const score = body?.score;
  if (typeof score !== "number" || !Number.isInteger(score) || Math.abs(score) > MAX_SCORE) return json({ error: "Scores are whole numbers." }, 400);

  const settings = await loadSettings(ctx.db);
  if (!settings.scriptingEnabled) return json({ error: "Profile games are switched off right now." }, 403);
  const key = `score:${me.id}:${owner.id}`;
  if (await isLocked(ctx.db, [key], ctx.now)) return json({ error: "That's a lot of games for one hour. Try again later." }, 429);
  await recordFailure(ctx.db, key, { max: settings.scoreSubmitsPerHour, windowSeconds: 3600, lockSeconds: 3600 }, ctx.now);

  await ctx.db
    .prepare(
      `INSERT INTO scores (profile_id, user_id, score, updated_at) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT (profile_id, user_id) DO UPDATE SET score = ?3, updated_at = ?4 WHERE ?3 > scores.score`,
    )
    .bind(owner.id, me.id, score, ctx.now)
    .run();
  ctx.track("score");
  return json({ ok: true, top: await topScores(ctx, owner.id) });
}

/** The profile owner clears their board. */
export async function clear(ctx: Ctx, me: SessionUser): Promise<Response> {
  await readForm(ctx.req);
  await ctx.db.prepare("DELETE FROM scores WHERE profile_id = ?").bind(me.id).run();
  return redirect("/edit");
}
