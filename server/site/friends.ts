/**
 * Friends: requests, accepting, removing and the Top 8.
 *
 * A request is one `pending` row (requester -> target). Accepting turns it into two `accepted`
 * rows, one per direction, so each person can rank the other in their own Top 8 (top_rank).
 */
import type { D1Database } from "../shared/d1.js";
import { html, type Html } from "../shared/html.js";
import { readForm, redirect } from "../shared/http.js";
import { notFound, page, type Ctx } from "./context.js";
import type { SessionUser } from "./session.js";
import { page as layout } from "./views.js";
import { BLOCKED_MESSAGE, BLOCKED_SQL, blockState } from "./safety.js";
import { access, privatePage } from "./privacy.js";

export type Relation = "self" | "friends" | "sent" | "received" | "none";

interface Person {
  id: number;
  username: string;
  display_name: string;
}

export const MAX_FRIENDS = 2000;

export async function findUser(db: D1Database, username: string): Promise<Person | null> {
  return db.prepare("SELECT id, username, display_name FROM users WHERE username = ?").bind(username.toLowerCase()).first<Person>();
}

export async function relation(db: D1Database, me: number, them: number): Promise<Relation> {
  if (me === them) return "self";
  const rows = await db
    .prepare("SELECT user_id, status FROM friends WHERE (user_id = ?1 AND friend_id = ?2) OR (user_id = ?2 AND friend_id = ?1)")
    .bind(me, them)
    .all<{ user_id: number; status: string }>();
  if (rows.results.some((r) => r.status === "accepted")) return "friends";
  if (rows.results.some((r) => r.user_id === me)) return "sent";
  if (rows.results.some((r) => r.user_id === them)) return "received";
  return "none";
}

function acceptStatements(db: D1Database, me: number, requester: number, now: number) {
  return [
    db.prepare("UPDATE friends SET status = 'accepted' WHERE user_id = ? AND friend_id = ? AND status = 'pending'").bind(requester, me),
    db
      .prepare(
        `INSERT INTO friends (user_id, friend_id, status, created_at)
         SELECT ?1, ?2, 'accepted', ?3 WHERE EXISTS (SELECT 1 FROM friends WHERE user_id = ?2 AND friend_id = ?1 AND status = 'accepted')
         ON CONFLICT(user_id, friend_id) DO UPDATE SET status = 'accepted'`,
      )
      .bind(me, requester, now),
  ];
}

/** Only same-site paths, so a crafted link can't bounce people elsewhere after a form post. */
export function safeBack(value: string | null, fallback: string): string {
  return value && /^\/[A-Za-z0-9/_-]*$/.test(value) && !value.startsWith("//") ? value : fallback;
}

async function friendCount(db: D1Database, id: number): Promise<number> {
  const row = await db.prepare("SELECT COUNT(*) AS n FROM friends WHERE user_id = ? AND status = 'accepted'").bind(id).first<{ n: number }>();
  return row?.n ?? 0;
}

/* ---------------------------------------------------------------- actions */

export async function addFriend(ctx: Ctx, me: SessionUser, name: string): Promise<Response> {
  const form = await readForm(ctx.req);
  const them = await findUser(ctx.db, name);
  if (!them) return notFound(ctx, "Nobody here goes by that name.");
  const back = safeBack(form?.get("back") ?? null, `/u/${them.username}`);
  if ((await blockState(ctx.db, me.id, them.id)) !== "none") return page(messageBox(me, "Can't add friend", BLOCKED_MESSAGE), 403);
  const rel = await relation(ctx.db, me.id, them.id);
  if (rel === "received") {
    await ctx.db.batch(acceptStatements(ctx.db, me.id, them.id, ctx.now));
    ctx.track("friend-accepted");
  } else if (rel === "none") {
    if ((await friendCount(ctx.db, me.id)) >= MAX_FRIENDS) return page(messageBox(me, "Too many friends", `You've reached ${MAX_FRIENDS} friends, the testbed's limit.`), 400);
    await ctx.db.prepare("INSERT OR IGNORE INTO friends (user_id, friend_id, status, created_at) VALUES (?, ?, 'pending', ?)").bind(me.id, them.id, ctx.now).run();
    ctx.track("friend-request");
  }
  return redirect(back);
}

export async function respond(ctx: Ctx, me: SessionUser): Promise<Response> {
  const form = await readForm(ctx.req);
  const them = form ? await findUser(ctx.db, form.get("name") ?? "") : null;
  if (them) {
    if (form!.get("action") === "accept") {
      await ctx.db.batch(acceptStatements(ctx.db, me.id, them.id, ctx.now));
      ctx.track("friend-accepted");
    }
    else await ctx.db.prepare("DELETE FROM friends WHERE user_id = ? AND friend_id = ? AND status = 'pending'").bind(them.id, me.id).run();
  }
  return redirect(safeBack(form?.get("back") ?? null, "/friends"));
}

export async function cancelOrRemove(ctx: Ctx, me: SessionUser): Promise<Response> {
  const form = await readForm(ctx.req);
  const them = form ? await findUser(ctx.db, form.get("name") ?? "") : null;
  if (them) {
    await ctx.db.batch([
      ctx.db.prepare("DELETE FROM friends WHERE user_id = ? AND friend_id = ?").bind(me.id, them.id),
      // Removing a friend ends it both ways; cancelling a request only touches my own row.
      ctx.db.prepare("DELETE FROM friends WHERE user_id = ? AND friend_id = ? AND status = 'accepted'").bind(them.id, me.id),
    ]);
  }
  return redirect(safeBack(form?.get("back") ?? null, "/friends"));
}

export async function saveTop8(ctx: Ctx, me: SessionUser): Promise<Response> {
  const form = await readForm(ctx.req);
  const picks: string[] = [];
  for (let i = 1; i <= 8; i++) {
    const v = (form?.get(`top${i}`) ?? "").toLowerCase();
    if (v && !picks.includes(v)) picks.push(v);
  }
  await ctx.db.batch([
    ctx.db.prepare("UPDATE friends SET top_rank = NULL WHERE user_id = ?").bind(me.id),
    ...picks.map((name, i) =>
      ctx.db
        .prepare("UPDATE friends SET top_rank = ? WHERE user_id = ? AND status = 'accepted' AND friend_id = (SELECT id FROM users WHERE username = ?)")
        .bind(i + 1, me.id, name),
    ),
  ]);
  return redirect("/friends?saved=top8");
}

/* ---------------------------------------------------------------- pages */

export async function addFriendPage(ctx: Ctx, me: SessionUser, name: string): Promise<Response> {
  const them = await findUser(ctx.db, name);
  if (!them) return notFound(ctx, "Nobody here goes by that name.");
  const rel = await relation(ctx.db, me.id, them.id);
  const body =
    rel === "self"
      ? html`<p>That's you! You're already your own best friend.</p>`
      : rel === "friends"
        ? html`<p>You and ${them.display_name} are already friends.</p>`
        : rel === "sent"
          ? html`<p>Your friend request to ${them.display_name} is waiting for them to accept.</p>`
          : html`<p>${rel === "received" ? html`${them.display_name} already asked to be your friend. Accept?` : html`Send ${them.display_name} a friend request?`}</p>
<form method="post" action="/friends/add/${them.username}"><input type="hidden" name="back" value="/u/${them.username}"><button type="submit">${rel === "received" ? "Accept" : "Add to Friends"}</button></form>`;
  return page(layout("Add friend", me, panel(`Add ${them.display_name}`, html`${body}<p><a href="/u/${them.username}">Back to their profile</a></p>`, "narrow")));
}

interface Row {
  username: string;
  display_name: string;
  top_rank?: number | null;
  created_at: number;
}

export async function friendsPage(ctx: Ctx, me: SessionUser): Promise<Response> {
  const q = (sql: string) => ctx.db.prepare(sql).bind(me.id).all<Row>();
  const [friends, incoming, outgoing, everyone] = await Promise.all([
    q(`SELECT u.username, u.display_name, f.top_rank, f.created_at FROM friends f JOIN users u ON u.id = f.friend_id
       WHERE f.user_id = ? AND f.status = 'accepted' ORDER BY f.top_rank IS NULL, f.top_rank, lower(u.display_name)`),
    q(`SELECT u.username, u.display_name, f.created_at FROM friends f JOIN users u ON u.id = f.user_id
       WHERE f.friend_id = ? AND f.status = 'pending' ORDER BY f.created_at DESC`),
    q(`SELECT u.username, u.display_name, f.created_at FROM friends f JOIN users u ON u.id = f.friend_id
       WHERE f.user_id = ? AND f.status = 'pending' ORDER BY f.created_at DESC`),
    q(`SELECT u.username, u.display_name, u.created_at FROM users u
       WHERE u.id <> ?1 AND NOT ${BLOCKED_SQL("u.id", "?1")} AND NOT EXISTS (SELECT 1 FROM friends f WHERE (f.user_id = ?1 AND f.friend_id = u.id) OR (f.user_id = u.id AND f.friend_id = ?1))
       ORDER BY u.created_at DESC LIMIT 200`),
  ]);
  const f = friends.results;
  const saved = ctx.url.searchParams.get("saved") === "top8";
  const pick = (i: number) => {
    const current = f.find((x) => x.top_rank === i)?.username ?? "";
    return html`<label for="top${i}">#${i}</label><select id="top${i}" name="top${i}"><option value="">(empty)</option>${f.map(
      (x) => html`<option value="${x.username}"${x.username === current ? html` selected` : ""}>${x.display_name} (${x.username})</option>`,
    )}</select>`;
  };
  const person = (p: Row, actions: Html) => html`<li class="person"><a href="/u/${p.username}"><b>${p.display_name}</b></a> <span class="muted">${p.username}</span> ${actions}</li>`;
  const button = (action: string, label: string, name: string, extra: Html | string = "", cls = "", confirmText = "") =>
    html`<form method="post" action="${action}" class="inline"><input type="hidden" name="name" value="${name}">${extra}<button type="submit" class="small ${cls}"${confirmText ? html` data-confirm-text="${confirmText}"` : ""}>${label}</button></form>`;

  return page(
    layout(
      "Friends",
      me,
      html`${
        incoming.results.length
          ? panel(
              `Friend requests (${incoming.results.length})`,
              html`<ul class="people">${incoming.results.map((p) =>
                person(
                  p,
                  html`${button("/friends/respond", "Accept", p.username, html`<input type="hidden" name="action" value="accept">`)}${button(
                    "/friends/respond",
                    "Decline",
                    p.username,
                    html`<input type="hidden" name="action" value="decline">`,
                    "secondary",
                  )}`,
                ),
              )}</ul>`,
            )
          : ""
      }
${panel(
  `Your friends (${f.length})`,
  f.length
    ? html`<ul class="people">${f.map((p) => person(p, button("/friends/remove", "Remove", p.username, "", "secondary", `Remove ${p.display_name} as a friend? This ends it for both of you.`)))}</ul>`
    : html`<p class="muted">No friends yet. Everyone starts somewhere! Add people from the list below.</p>`,
)}
${
  f.length
    ? panel(
        "Your Top 8",
        html`${saved ? html`<p class="ok" role="status">Top 8 saved.</p>` : ""}<p>Pick who shows up in the Top friends box on your profile. Only the people you pick show there. Leave every slot empty to show your first friends instead.</p>
<form method="post" action="/friends/top8" class="top8-form">${[1, 2, 3, 4, 5, 6, 7, 8].map(pick)}<button type="submit">Save Top 8</button></form>`,
      )
    : ""
}
${
  outgoing.results.length
    ? panel(
        "Requests you sent",
        html`<ul class="people">${outgoing.results.map((p) => person(p, button("/friends/remove", "Cancel", p.username, "", "secondary")))}</ul>`,
      )
    : ""
}
${panel(
  "Everyone else on OurSpace",
  everyone.results.length
    ? html`<p><a href="/people">Search by name, or see friends of your friends</a></p><ul class="people">${everyone.results.map((p) =>
        person(p, html`<form method="post" action="/friends/add/${p.username}" class="inline"><input type="hidden" name="back" value="/friends"><button type="submit" class="small">Add</button></form>`),
      )}</ul>`
    : html`<p class="muted">You know everyone here already.</p>`,
)}`,
    ),
  );
}

export async function friendsOfPage(ctx: Ctx, me: SessionUser, name: string): Promise<Response> {
  const them = await findUser(ctx.db, name);
  const seen = them ? await access(ctx.db, me.id, them.id) : "blocked";
  if (!them || seen === "blocked") return notFound(ctx, "Nobody here goes by that name.");
  if (seen === "private") return privatePage(ctx, me, them);
  const rows = await ctx.db
    .prepare(
      `SELECT u.username, u.display_name, f.created_at FROM friends f JOIN users u ON u.id = f.friend_id
       WHERE f.user_id = ? AND f.status = 'accepted' ORDER BY f.top_rank IS NULL, f.top_rank, lower(u.display_name)`,
    )
    .bind(them.id)
    .all<Row>();
  return page(
    layout(
      `${them.display_name}'s friends`,
      me,
      panel(
        `${them.display_name}'s friends (${rows.results.length})`,
        rows.results.length
          ? html`<ul class="people">${rows.results.map((p) => html`<li class="person"><a href="/u/${p.username}"><b>${p.display_name}</b></a> <span class="muted">${p.username}</span></li>`)}</ul>`
          : html`<p class="muted">No friends yet.</p>`,
      ),
    ),
  );
}

/** The friend button in the profile bar (outside the profile frame, so no layout can fake it). */
export function friendButton(rel: Relation, them: { username: string }): Html {
  const back = html`<input type="hidden" name="back" value="/u/${them.username}">`;
  const post = (action: string, label: string, cls = "", extra: Html | string = "") =>
    html`<form method="post" action="${action}" class="inline">${back}<input type="hidden" name="name" value="${them.username}">${extra}<button type="submit" class="small ${cls}">${label}</button></form>`;
  switch (rel) {
    case "self":
      return html``;
    case "friends":
      return html`<span class="ok">Friends</span>`;
    case "sent":
      return html`<span class="muted">Request sent</span> ${post("/friends/remove", "Cancel", "secondary")}`;
    case "received":
      return post("/friends/respond", "Accept friend request", "", html`<input type="hidden" name="action" value="accept">`);
    default:
      return html`<form method="post" action="/friends/add/${them.username}" class="inline">${back}<button type="submit" class="small">Add to Friends</button></form>`;
  }
}

function panel(title: string, body: Html, cls = ""): Html {
  return html`<section class="panel ${cls}"><h1>${title}</h1><div class="body">${body}</div></section>`;
}

function messageBox(me: SessionUser, title: string, msg: string): Html {
  return layout(title, me, panel(title, html`<p>${msg}</p>`, "narrow"));
}
