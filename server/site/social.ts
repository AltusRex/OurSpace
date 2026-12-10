/**
 * Profile comments, private messages and the "new on OurSpace" list.
 *
 * Comments are public to members and go through the anti-hustle filter. Messages are private
 * and unfiltered (the filter is about public promotion, not what friends say to each other).
 */
import type { D1Database } from "../shared/d1.js";
import { html, type Html } from "../shared/html.js";
import { readForm, redirect } from "../shared/http.js";
import { hustleCheck } from "../shared/hustle.js";
import { PICTURE } from "../shared/profile-data.js";
import { notFound, page, type Ctx } from "./context.js";
import { findUser, relation, safeBack } from "./friends.js";
import { BLOCKED_MESSAGE, BLOCKED_SQL, blockState } from "./safety.js";
import { loadBlocklist } from "./profile-api.js";
import type { SessionUser } from "./session.js";
import { page as layout } from "./views.js";

export const MAX_COMMENT = 1000;
export const MAX_MESSAGE = 4000;
export const COMMENTS_PER_HOUR = 30;
export const MESSAGES_PER_HOUR = 60;

/** A time, readable as UTC without script; the site script shows it in the reader's own time zone. */
export const when = (t: number): Html =>
  html`<time datetime="${new Date(t * 1000).toISOString()}" data-local>${new Date(t * 1000).toLocaleString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })} UTC</time>`;

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f‪-‮⁦-⁩]/g;
export const cleanText = (s: string, max: number): string => s.replace(/\r\n?/g, "\n").replace(CONTROL, "").replace(/\n{4,}/g, "\n\n\n").trim().slice(0, max);

function panel(title: string, body: Html, cls = "", id = ""): Html {
  return html`<section class="panel ${cls}"${id ? html` id="${id}"` : ""}><h1>${title}</h1><div class="body">${body}</div></section>`;
}

/* ---------------------------------------------------------------- comments */

export interface CommentRow {
  id: number;
  author_id: number;
  username: string;
  display_name: string;
  body: string;
  created_at: number;
  pending: number;
  picture: string | null;
}

/**
 * Comments on a profile as `viewerId` sees them: approved ones, plus ones still waiting for
 * approval when the viewer is the profile's owner or wrote them. Waiting comments come first.
 */
export async function loadComments(db: D1Database, profileId: number, viewerId: number, limit = 50): Promise<CommentRow[]> {
  const rows = await db
    .prepare(
      `SELECT c.id, c.author_id, u.username, u.display_name, c.body, c.created_at, c.pending,
         ${PICTURE("u")} AS picture
       FROM comments c JOIN users u ON u.id = c.author_id
       WHERE c.profile_id = ?1 AND (c.pending = 0 OR c.author_id = ?2 OR c.profile_id = ?2)
       ORDER BY c.pending DESC, c.created_at DESC, c.id DESC LIMIT ?3`,
    )
    .bind(profileId, viewerId, limit)
    .all<CommentRow>();
  return rows.results;
}

/** The platform's comment section under every profile (outside the profile frame). */
export function commentsPanel(
  me: SessionUser,
  owner: { id: number; username: string; display_name: string },
  comments: CommentRow[],
  error?: string,
  draft = "",
  pictureUrl: (key: string | null) => string | null = () => null,
): Html {
  const pic = (key: string | null) => {
    const src = pictureUrl(key);
    return src ? html`<img class="avatar" src="${src}" alt="" loading="lazy">` : "";
  };
  const canDelete = (c: CommentRow) => c.author_id === me.id || owner.id === me.id;
  const shown = comments.filter((c) => !c.pending).length;
  const waiting = comments.length - shown;
  return panel(
    `${owner.display_name}'s comments (${shown})`,
    html`<form method="post" action="/u/${owner.username}/comments">
<label for="comment-body">${owner.id === me.id ? "Write on your own profile" : `Leave ${owner.display_name} a comment`}</label>
${error ? html`<p class="error" role="alert">${error}</p>` : ""}
<textarea id="comment-body" name="body" maxlength="${MAX_COMMENT}" required>${draft}</textarea>
<button type="submit">Post comment</button>
</form>
${owner.id === me.id && waiting ? html`<p class="new-strip">${waiting} comment${waiting === 1 ? "" : "s"} waiting for your approval</p>` : ""}
${comments.map(
  (c) => html`<article class="comment${c.pending ? " pending" : ""}"><div class="who">${pic(c.picture)}<a href="/u/${c.username}">${c.display_name}</a><span class="when">${when(c.created_at)}</span>${
    c.author_id !== me.id && !c.pending ? html`<a class="small-link" href="/u/${c.username}/comments#comment-body">Reply on their page</a>` : ""
  }${
    c.pending ? html`<span class="muted">${owner.id === me.id ? "Waiting for your approval" : "Waiting for approval"}</span>` : ""
  }${
    c.pending && owner.id === me.id
      ? html`<form method="post" action="/u/${owner.username}/comments/approve" class="inline"><input type="hidden" name="id" value="${c.id}"><button type="submit" class="small">Approve</button></form>`
      : ""
  }${
    canDelete(c)
      ? html`<form method="post" action="/u/${owner.username}/comments/delete" class="inline"><input type="hidden" name="id" value="${c.id}"><button type="submit" class="small secondary">Delete</button></form>`
      : ""
  }</div><div class="text">${c.body}</div></article>`,
)}`,
    "",
    "comments",
  );
}

export type CommentResult = { ok: true } | { ok: false; error: string; draft: string };

export async function postComment(ctx: Ctx, me: SessionUser, owner: { id: number }): Promise<CommentResult> {
  const form = await readForm(ctx.req);
  const body = cleanText(form?.get("body") ?? "", MAX_COMMENT);
  if (!body) return { ok: false, error: "Write something first.", draft: "" };
  if ((await blockState(ctx.db, me.id, owner.id)) !== "none") return { ok: false, error: BLOCKED_MESSAGE, draft: "" };
  const hustle = hustleCheck(body, await loadBlocklist(ctx.db));
  if (hustle) ctx.track("comment-hustle");
  if (hustle) return { ok: false, error: `This comment wasn't posted because it ${hustle}. OurSpace is hustle-free: no selling, tip jars or self-promo in comments.`, draft: body };
  const recent = await ctx.db.prepare("SELECT COUNT(*) AS n FROM comments WHERE author_id = ? AND created_at > ?").bind(me.id, ctx.now - 3600).first<{ n: number }>();
  if ((recent?.n ?? 0) >= COMMENTS_PER_HOUR) return { ok: false, error: "You've posted a lot of comments this hour. Take a breather and try again later.", draft: body };
  // Comments wait for approval when the owner asked for that; the owner's own never do.
  await ctx.db
    .prepare(
      `INSERT INTO comments (profile_id, author_id, body, created_at, pending)
       VALUES (?1, ?2, ?3, ?4, CASE WHEN ?1 <> ?2 AND COALESCE((SELECT approve_comments FROM profiles WHERE user_id = ?1), 0) = 1 THEN 1 ELSE 0 END)`,
    )
    .bind(owner.id, me.id, body, ctx.now)
    .run();
  ctx.track("comment");
  return { ok: true };
}

/** The author or the profile's owner can delete a comment. */
export async function deleteComment(ctx: Ctx, me: SessionUser, ownerName: string): Promise<Response> {
  const form = await readForm(ctx.req);
  const owner = await findUser(ctx.db, ownerName);
  const id = Number(form?.get("id"));
  if (owner && Number.isInteger(id)) {
    await ctx.db.prepare("DELETE FROM comments WHERE id = ? AND profile_id = ? AND (author_id = ? OR profile_id = ?)").bind(id, owner.id, me.id, me.id).run();
  }
  return redirect(`/u/${ownerName.toLowerCase()}/comments`);
}

/* ---------------------------------------------------------------- messages */

interface Convo {
  other_id: number;
  username: string;
  display_name: string;
  last_at: number;
  last_body: string;
  last_from_me: number;
  unread: number;
}

export async function inboxPage(ctx: Ctx, me: SessionUser): Promise<Response> {
  // "New message": the friend picker sends ?to=name.
  const to = (ctx.url.searchParams.get("to") ?? "").toLowerCase();
  if (/^[a-z0-9_]{3,20}$/.test(to)) return redirect(`/messages/${to}`);
  const friendRows = await ctx.db
    .prepare(
      `SELECT u.username, u.display_name FROM friends f JOIN users u ON u.id = f.friend_id
       WHERE f.user_id = ? AND f.status = 'accepted' ORDER BY u.display_name COLLATE NOCASE LIMIT 500`,
    )
    .bind(me.id)
    .all<{ username: string; display_name: string }>();
  const newMessage = friendRows.results.length
    ? html`<form method="get" action="/messages" class="new-message"><label for="msg-to">New message to</label> <select id="msg-to" name="to" required><option value="">Pick a friend…</option>${friendRows.results.map(
        (f) => html`<option value="${f.username}">${f.display_name} (${f.username})</option>`,
      )}</select> <button type="submit" class="small">Write</button></form>`
    : "";
  const rows = await ctx.db
    .prepare(
      `WITH mine AS (
         SELECT CASE WHEN sender_id = ?1 THEN recipient_id ELSE sender_id END AS other_id, id, body, created_at, sender_id, recipient_id, read_at
         FROM messages WHERE sender_id = ?1 OR recipient_id = ?1
       ), latest AS (
         SELECT other_id, MAX(id) AS last_id, SUM(CASE WHEN recipient_id = ?1 AND read_at IS NULL THEN 1 ELSE 0 END) AS unread FROM mine GROUP BY other_id
       )
       SELECT l.other_id, u.username, u.display_name, m.created_at AS last_at, m.body AS last_body, (m.sender_id = ?1) AS last_from_me, l.unread
       FROM latest l JOIN mine m ON m.id = l.last_id JOIN users u ON u.id = l.other_id
       ORDER BY m.id DESC LIMIT 100`,
    )
    .bind(me.id)
    .all<Convo>();
  const list = rows.results;
  return page(
    layout(
      "Messages",
      me,
      panel(
        "Messages",
        html`${newMessage}${list.length
          ? html`${list.map(
              (c) => html`<div class="convo${c.unread ? " unread" : ""}"><div><a class="who" href="/messages/${c.username}">${c.display_name}</a>${
                c.unread ? html` <span class="count-inline">(${c.unread} new)</span>` : ""
              }<div class="preview">${c.last_from_me ? "You: " : ""}${c.last_body.slice(0, 120)}</div></div><span class="muted">${when(c.last_at)}</span></div>`,
            )}`
          : html`<p class="muted">No messages yet. Pick a friend above, or open someone's profile and press Send Message.</p>`}`,
      ),
    ),
  );
}

interface Msg {
  id: number;
  sender_id: number;
  body: string;
  created_at: number;
}

export async function conversationPage(ctx: Ctx, me: SessionUser, name: string, error?: string, draft = "", status = 200): Promise<Response> {
  const them = await findUser(ctx.db, name);
  if (!them) return notFound(ctx, "Nobody here goes by that name.");
  if (them.id === me.id) return redirect("/messages");
  const [msgs] = await Promise.all([
    ctx.db
      .prepare(
        `SELECT * FROM (SELECT id, sender_id, body, created_at FROM messages
           WHERE (sender_id = ?1 AND recipient_id = ?2) OR (sender_id = ?2 AND recipient_id = ?1)
           ORDER BY id DESC LIMIT 200) ORDER BY id`,
      )
      .bind(me.id, them.id)
      .all<Msg>(),
    ctx.db.prepare("UPDATE messages SET read_at = ? WHERE recipient_id = ? AND sender_id = ? AND read_at IS NULL").bind(ctx.now, me.id, them.id).run(),
  ]);
  const rel = await relation(ctx.db, me.id, them.id);
  return page(
    layout(
      `Messages with ${them.display_name}`,
      me,
      panel(
        `${them.display_name}`,
        html`<p><a href="/u/${them.username}">View profile</a> · <a href="/messages">All messages</a>${rel === "friends" ? "" : html` · <span class="muted">You aren't friends yet.</span>`}</p>
${msgs.results.length ? "" : html`<p class="muted">Say hi! Only the two of you can see these messages.</p>`}
${msgs.results.map(
  (m) => html`<div class="msg${m.sender_id === me.id ? " mine" : ""}"><div class="text">${m.body}</div><div class="when">${m.sender_id === me.id ? "You" : them.display_name}, ${when(m.created_at)}</div></div>`,
)}
<form method="post" action="/messages/${them.username}">
${error ? html`<p class="error" role="alert">${error}</p>` : ""}
<label for="message-body">Message</label>
<textarea id="message-body" name="body" maxlength="${MAX_MESSAGE}" required>${draft}</textarea>
<button type="submit">Send</button>
</form>`,
      ),
    ),
    status,
  );
}

export async function sendMessage(ctx: Ctx, me: SessionUser, name: string): Promise<Response> {
  const them = await findUser(ctx.db, name);
  if (!them) return notFound(ctx, "Nobody here goes by that name.");
  if (them.id === me.id) return redirect("/messages");
  const form = await readForm(ctx.req);
  const body = cleanText(form?.get("body") ?? "", MAX_MESSAGE);
  if (!body) return conversationPage(ctx, me, name, "Write something first.", "", 400);
  if ((await blockState(ctx.db, me.id, them.id)) !== "none") return conversationPage(ctx, me, name, BLOCKED_MESSAGE, "", 403);
  const recent = await ctx.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE sender_id = ? AND created_at > ?").bind(me.id, ctx.now - 3600).first<{ n: number }>();
  if ((recent?.n ?? 0) >= MESSAGES_PER_HOUR) return conversationPage(ctx, me, name, "You've sent a lot of messages this hour. Try again a bit later.", body, 429);
  await ctx.db.prepare("INSERT INTO messages (sender_id, recipient_id, body, created_at) VALUES (?, ?, ?, ?)").bind(me.id, them.id, body, ctx.now).run();
  ctx.track("message");
  return redirect(`/messages/${them.username}`);
}

/* ---------------------------------------------------------------- new members */

export async function newMembersPanel(ctx: Ctx, me: SessionUser): Promise<Html> {
  const rows = await ctx.db
    .prepare(
      `SELECT u.username, u.display_name, u.created_at,
         (SELECT status FROM friends f WHERE f.user_id = ?1 AND f.friend_id = u.id) AS mine,
         (SELECT status FROM friends f WHERE f.user_id = u.id AND f.friend_id = ?1) AS theirs
       FROM users u WHERE u.id <> ?1 AND NOT ${BLOCKED_SQL("u.id", "?1")} ORDER BY u.created_at DESC, u.id DESC LIMIT 12`,
    )
    .bind(me.id)
    .all<{ username: string; display_name: string; created_at: number; mine: string | null; theirs: string | null }>();
  if (!rows.results.length) return html`${panel("New on OurSpace", html`<p class="muted">Nobody else is here yet. ${me.is_admin || me.can_invite ? html`<a href="/invites">Invite someone</a>.` : ""}</p>`)}`;
  const daysAgo = (t: number) => {
    const d = Math.floor((ctx.now - t) / 86400);
    return d <= 0 ? "joined today" : d === 1 ? "joined yesterday" : `joined ${d} days ago`;
  };
  return panel(
    "New on OurSpace",
    html`<p>Say hi to the newest people here.</p><ul class="new-members">${rows.results.map(
      (p) => html`<li><a href="/u/${p.username}"><b>${p.display_name}</b></a><span class="joined">${p.username} · ${daysAgo(p.created_at)}</span>${
        p.mine === "accepted"
          ? html`<span class="ok">Friends</span>`
          : p.mine === "pending"
            ? html`<span class="muted">Request sent</span>`
            : html`<form method="post" action="/friends/add/${p.username}"><input type="hidden" name="back" value="/"><button type="submit" class="small">${p.theirs === "pending" ? "Accept friend request" : "Add to Friends"}</button></form>`
      }</li>`,
    )}</ul><p><a href="/people">Find more people, or search by name</a></p>`,
  );
}

/* ---------------------------------------------------------------- new for you */

export interface NewForYou {
  comments: number;
  waiting: number;
  bulletins: number;
}

export async function newForYouCounts(ctx: Ctx, me: SessionUser, bulletins: number): Promise<NewForYou> {
  const row = await ctx.db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM comments c WHERE c.profile_id = ?1 AND c.author_id <> ?1 AND c.pending = 0
            AND c.created_at > (SELECT comments_seen_at FROM users WHERE id = ?1)) AS comments,
         (SELECT COUNT(*) FROM comments c WHERE c.profile_id = ?1 AND c.pending = 1) AS waiting`,
    )
    .bind(me.id)
    .first<{ comments: number; waiting: number }>();
  return { comments: row?.comments ?? 0, waiting: row?.waiting ?? 0, bulletins };
}

/** The red "you have new stuff" lines at the top of the home page. Nothing here is ranked or pushed. */
export function newForYouPanel(me: SessionUser, n: NewForYou): Html {
  const plural = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  const items: Html[] = [];
  if (me.unread) items.push(html`<li><a href="/messages">${plural(me.unread, "new message", "new messages")}!</a></li>`);
  if (n.comments) items.push(html`<li><a href="/u/${me.username}/comments">${plural(n.comments, "new comment", "new comments")}!</a></li>`);
  if (n.waiting) items.push(html`<li><a href="/u/${me.username}/comments">${plural(n.waiting, "comment", "comments")} waiting for approval!</a></li>`);
  if (me.requests) items.push(html`<li><a href="/friends">${plural(me.requests, "new friend request", "new friend requests")}!</a></li>`);
  if (n.bulletins) items.push(html`<li><a href="/bulletins">${plural(n.bulletins, "new bulletin", "new bulletins")}!</a></li>`);
  return panel(
    "New for you",
    items.length ? html`<ul class="new-strip">${items}</ul>` : html`<p class="muted">Nothing new. You're all caught up.</p>`,
    "",
    "new-for-you",
  );
}

/** When the owner opens their own comments page, their new comments count as seen. */
export async function markCommentsSeen(ctx: Ctx, me: SessionUser): Promise<void> {
  await ctx.db.prepare("UPDATE users SET comments_seen_at = ? WHERE id = ?").bind(ctx.now, me.id).run();
}

export { safeBack };
