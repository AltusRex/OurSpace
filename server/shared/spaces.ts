/**
 * Shared boards (connected scripts) as the profile renderer sees them. Both Workers use this:
 * the content Worker to draw High scores boxes that show a shared board, the site Worker to
 * answer after a score is saved. See src/script/spaces.ts for the script side.
 */
import type { ProfileData } from "../../src/model.js";
import type { D1Database } from "./d1.js";

export const BOARD_SIZE = 25;

/** SQL that is true when users `a` and `b` are friends (accepted both ways round). */
export const FRIENDS_SQL = (a: string, b: string) =>
  `EXISTS (SELECT 1 FROM friends ff WHERE ff.user_id = ${a} AND ff.friend_id = ${b} AND ff.status = 'accepted')`;

export interface BoardRow {
  name: string;
  url: string;
  score: number;
}

/** The top of several boards at once, by space id. */
export async function topOfBoards(db: D1Database, ids: number[], siteOrigin: string): Promise<Map<number, BoardRow[]>> {
  const out = new Map<number, BoardRow[]>(ids.map((id) => [id, []]));
  if (!ids.length) return out;
  const site = new URL(siteOrigin).origin;
  const rows = await db
    .prepare(
      `SELECT space_id, username, display_name, best FROM (
         SELECT p.space_id, u.username, u.display_name, p.best,
                ROW_NUMBER() OVER (PARTITION BY p.space_id ORDER BY p.best DESC, p.updated_at) AS rn
         FROM space_players p JOIN users u ON u.id = p.user_id
         WHERE p.best IS NOT NULL AND p.space_id IN (${ids.map(() => "?").join(",")})
       ) WHERE rn <= ${BOARD_SIZE} ORDER BY space_id, best DESC, rn`,
    )
    .bind(...ids)
    .all<{ space_id: number; username: string; display_name: string; best: number }>();
  for (const r of rows.results) out.get(r.space_id)?.push({ name: r.display_name, url: `${site}/u/${r.username}`, score: r.best });
  return out;
}

/**
 * The boards a profile shows: the ones it hosts (by short and full name) and the ones it has
 * joined, while the host is still its friend. Boards stay visible when
 * shared boards are switched off; only new scores stop.
 */
export async function loadSpaceBoards(db: D1Database, owner: { id: number; username: string }, siteOrigin: string): Promise<NonNullable<ProfileData["spaceBoards"]>> {
  try {
    const hosted = await db
      .prepare("SELECT id, name FROM spaces WHERE owner_id = ? AND closed_at IS NULL ORDER BY id LIMIT 20")
      .bind(owner.id)
      .all<{ id: number; name: string }>();
    const joined = await db
      .prepare(
        `SELECT s.id, s.name, u.username FROM space_members m JOIN spaces s ON s.id = m.space_id JOIN users u ON u.id = s.owner_id
         WHERE m.member_id = ?1 AND s.closed_at IS NULL AND ${FRIENDS_SQL("u.id", "?1")} ORDER BY s.id LIMIT 50`,
      )
      .bind(owner.id)
      .all<{ id: number; name: string; username: string }>();
    const list = [
      ...hosted.results.map((s) => ({ id: s.id, space: `${owner.username}/${s.name}`, names: [s.name, `${owner.username}/${s.name}`] })),
      ...joined.results.map((s) => ({ id: s.id, space: `${s.username}/${s.name}`, names: [`${s.username}/${s.name}`] })),
    ];
    const tops = await topOfBoards(db, list.map((b) => b.id), siteOrigin);
    return list.map((b) => ({ space: b.space, names: b.names, scores: tops.get(b.id) ?? [] }));
  } catch {
    // Before migration 0014 runs there are no shared boards.
    return [];
  }
}
