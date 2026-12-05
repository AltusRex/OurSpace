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

export const STORE_READ = 300;

export interface SpaceRow {
  id: number;
  kind: string;
  counter: number;
}

type StoreValue = string | number | boolean;

/** A store's newest entries, marking the viewer's own when `viewerId` is given. */
export async function storeEntries(db: D1Database, ids: number[], viewerId?: number): Promise<Map<number, { key: string; value: StoreValue; mine?: boolean }[]>> {
  const out = new Map<number, { key: string; value: StoreValue; mine?: boolean }[]>(ids.map((id) => [id, []]));
  if (!ids.length) return out;
  const rows = await db
    .prepare(
      `SELECT space_id, user_id, key, value FROM (
         SELECT e.*, ROW_NUMBER() OVER (PARTITION BY e.space_id ORDER BY e.updated_at DESC, e.rowid DESC) AS rn
         FROM space_entries e WHERE e.space_id IN (${ids.map(() => "?").join(",")})
       ) WHERE rn <= ${STORE_READ} ORDER BY space_id, rn`,
    )
    .bind(...ids)
    .all<{ space_id: number; user_id: number; key: string; value: string }>();
  for (const r of rows.results) {
    let value: StoreValue;
    try {
      value = JSON.parse(r.value);
    } catch {
      continue;
    }
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") continue;
    out.get(r.space_id)?.push(viewerId !== undefined && r.user_id === viewerId ? { key: r.key, value, mine: true } : { key: r.key, value });
  }
  return out;
}

/** What scripts see of several spaces, by id: a board's top, a store's entries, a counter's number. */
export async function spaceContents(db: D1Database, spaces: SpaceRow[], siteOrigin: string, viewerId?: number) {
  const tops = await topOfBoards(db, spaces.filter((s) => s.kind === "board").map((s) => s.id), siteOrigin);
  const stores = await storeEntries(db, spaces.filter((s) => s.kind === "store").map((s) => s.id), viewerId);
  return new Map(
    spaces.map((s) => [
      s.id,
      s.kind === "store"
        ? { kind: "store" as const, scores: [] as BoardRow[], entries: stores.get(s.id) ?? [] }
        : s.kind === "counter"
          ? { kind: "counter" as const, scores: [] as BoardRow[], value: s.counter }
          : { kind: "board" as const, scores: tops.get(s.id) ?? [] },
    ]),
  );
}

/**
 * The spaces a profile shows: the ones it hosts (by short and full name) and the ones it has
 * joined, while the host is still its friend. They stay visible when shared spaces are switched
 * off; only new writes stop.
 */
export async function loadSpaceBoards(db: D1Database, owner: { id: number; username: string }, siteOrigin: string): Promise<NonNullable<ProfileData["spaceBoards"]>> {
  try {
    const hosted = await db
      .prepare("SELECT id, name, kind, counter FROM spaces WHERE owner_id = ? AND closed_at IS NULL ORDER BY id LIMIT 20")
      .bind(owner.id)
      .all<{ id: number; name: string; kind: string; counter: number }>();
    const joined = await db
      .prepare(
        `SELECT s.id, s.name, s.kind, s.counter, u.username FROM space_members m JOIN spaces s ON s.id = m.space_id JOIN users u ON u.id = s.owner_id
         WHERE m.member_id = ?1 AND s.closed_at IS NULL AND ${FRIENDS_SQL("u.id", "?1")} ORDER BY s.id LIMIT 50`,
      )
      .bind(owner.id)
      .all<{ id: number; name: string; kind: string; counter: number; username: string }>();
    const list = [
      ...hosted.results.map((s) => ({ ...s, space: `${owner.username}/${s.name}`, names: [s.name, `${owner.username}/${s.name}`] })),
      ...joined.results.map((s) => ({ ...s, space: `${s.username}/${s.name}`, names: [`${s.username}/${s.name}`] })),
    ];
    const contents = await spaceContents(db, list, siteOrigin);
    return list.map((b) => ({ space: b.space, names: b.names, ...contents.get(b.id)! }));
  } catch {
    // Before migration 0016 runs there are no shared spaces.
    return [];
  }
}
