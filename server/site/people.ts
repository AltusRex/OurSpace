/**
 * The People page: find members by name, see friends of your friends, and browse everyone.
 * Nothing here is ranked by engagement: search is by name, and the lists are by mutual friends
 * and by join date. Members who blocked you, or whom you blocked, don't appear.
 */
import { html, type Html } from "../shared/html.js";
import { page, type Ctx } from "./context.js";
import { BLOCKED_SQL } from "./safety.js";
import type { SessionUser } from "./session.js";
import { page as layout } from "./views.js";

export const PEOPLE_PAGE_SIZE = 60;

interface PersonRow {
  username: string;
  display_name: string;
  created_at: number;
  mine: string | null;
  theirs: string | null;
  mutual?: number;
}

const panel = (title: string, body: Html) => html`<section class="panel"><h1>${title}</h1><div class="body">${body}</div></section>`;

/** `%` and `_` typed in the search box match themselves, not "anything". */
export const likePattern = (q: string): string => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

const RELATION = `(SELECT status FROM friends f WHERE f.user_id = ?1 AND f.friend_id = u.id) AS mine,
  (SELECT status FROM friends f WHERE f.user_id = u.id AND f.friend_id = ?1) AS theirs`;

function card(p: PersonRow, back: string, now: number): Html {
  const d = Math.floor((now - p.created_at) / 86400);
  const joined = d <= 0 ? "joined today" : d === 1 ? "joined yesterday" : `joined ${d} days ago`;
  const extra = p.mutual ? `${p.mutual} mutual friend${p.mutual === 1 ? "" : "s"}` : joined;
  return html`<li><a href="/u/${p.username}"><b>${p.display_name}</b></a><span class="joined">${p.username} · ${extra}</span>${
    p.mine === "accepted"
      ? html`<span class="ok">Friends</span>`
      : p.mine === "pending"
        ? html`<span class="muted">Request sent</span>`
        : html`<form method="post" action="/friends/add/${p.username}"><input type="hidden" name="back" value="${back}"><button type="submit" class="small">${p.theirs === "pending" ? "Accept friend request" : "Add to Friends"}</button></form>`
  }</li>`;
}

const list = (rows: PersonRow[], back: string, now: number) => html`<ul class="new-members">${rows.map((p) => card(p, back, now))}</ul>`;

export async function peoplePage(ctx: Ctx, me: SessionUser): Promise<Response> {
  const q = (ctx.url.searchParams.get("q") ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
  const pageNo = Math.max(1, Math.min(1000, Number.parseInt(ctx.url.searchParams.get("page") ?? "1", 10) || 1));
  const search = html`<form method="get" action="/people" class="people-search" role="search">
<label for="people-q">Find someone by name or username</label>
<div class="people-search-row"><input type="search" id="people-q" name="q" value="${q}" maxlength="40" autocomplete="off" autocapitalize="none" spellcheck="false"> <button type="submit">Search</button></div>
</form>`;

  if (q) {
    const rows = await ctx.db
      .prepare(
        `SELECT u.username, u.display_name, u.created_at, ${RELATION}
         FROM users u WHERE u.id <> ?1 AND NOT ${BLOCKED_SQL("u.id", "?1")}
           AND (u.username LIKE ?2 ESCAPE '\\' OR u.display_name LIKE ?2 ESCAPE '\\')
         ORDER BY (u.username = ?3) DESC, u.display_name COLLATE NOCASE LIMIT 50`,
      )
      .bind(me.id, likePattern(q), q.toLowerCase())
      .all<PersonRow>();
    const back = `/people`;
    return page(
      layout(
        "People",
        me,
        html`${panel("People", search)}${panel(
          `Results for “${q}”`,
          rows.results.length ? list(rows.results, back, ctx.now) : html`<p class="muted">Nobody here goes by that. Check the spelling, or try part of the name.</p>`,
        )}`,
      ),
    );
  }

  const [fof, everyone, total] = await Promise.all([
    ctx.db
      .prepare(
        `SELECT u.username, u.display_name, u.created_at, ${RELATION}, COUNT(*) AS mutual
         FROM friends mf JOIN friends ff ON ff.user_id = mf.friend_id AND ff.status = 'accepted'
         JOIN users u ON u.id = ff.friend_id
         WHERE mf.user_id = ?1 AND mf.status = 'accepted' AND u.id <> ?1
           AND NOT EXISTS (SELECT 1 FROM friends x WHERE x.user_id = ?1 AND x.friend_id = u.id AND x.status = 'accepted')
           AND NOT ${BLOCKED_SQL("u.id", "?1")}
         GROUP BY u.id ORDER BY mutual DESC, u.created_at DESC LIMIT 12`,
      )
      .bind(me.id)
      .all<PersonRow>(),
    ctx.db
      .prepare(
        `SELECT u.username, u.display_name, u.created_at, ${RELATION}
         FROM users u WHERE u.id <> ?1 AND NOT ${BLOCKED_SQL("u.id", "?1")}
         ORDER BY u.created_at DESC, u.id DESC LIMIT ?2 OFFSET ?3`,
      )
      .bind(me.id, PEOPLE_PAGE_SIZE, (pageNo - 1) * PEOPLE_PAGE_SIZE)
      .all<PersonRow>(),
    ctx.db.prepare(`SELECT COUNT(*) AS n FROM users u WHERE u.id <> ?1 AND NOT ${BLOCKED_SQL("u.id", "?1")}`).bind(me.id).first<{ n: number }>(),
  ]);
  const pages = Math.max(1, Math.ceil((total?.n ?? 0) / PEOPLE_PAGE_SIZE));
  const pager =
    pages > 1
      ? html`<p class="pager">${pageNo > 1 ? html`<a href="/people?page=${pageNo - 1}">&larr; Newer</a>` : ""} Page ${pageNo} of ${pages} ${
          pageNo < pages ? html`<a href="/people?page=${pageNo + 1}">Older &rarr;</a>` : ""
        }</p>`
      : "";
  return page(
    layout(
      "People",
      me,
      html`${panel("People", search)}${
        fof.results.length && pageNo === 1 ? panel("Friends of your friends", list(fof.results, "/people", ctx.now)) : ""
      }${panel(
        `Everyone on OurSpace (${total?.n ?? 0})`,
        everyone.results.length
          ? html`<p class="muted">Newest first.</p>${list(everyone.results, "/people", ctx.now)}${pager}`
          : html`<p class="muted">Nobody else is here yet.${me.is_admin || me.can_invite ? html` <a href="/invites">Invite someone</a>.` : ""}</p>`,
      )}`,
    ),
  );
}
