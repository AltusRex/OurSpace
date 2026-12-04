/**
 * Bulletins: a short post that goes to all of your friends at once, like the old bulletin board.
 *
 * Only you and your friends see them. The board is newest first and never ranked, and it ends:
 * bulletins disappear 10 days after they're posted. They go through the anti-hustle filter.
 */
import { html, type Html } from "../shared/html.js";
import { readForm, redirect } from "../shared/http.js";
import { hustleCheck } from "../shared/hustle.js";
import { page, type Ctx } from "./context.js";
import { loadBlocklist } from "./profile-api.js";
import type { SessionUser } from "./session.js";
import { cleanText, when } from "./social.js";
import { page as layout } from "./views.js";

export const BULLETIN_DAYS = 10;
export const BULLETIN_TTL = BULLETIN_DAYS * 86400;
export const MAX_SUBJECT = 80;
export const MAX_BULLETIN = 2000;
export const BULLETINS_PER_DAY = 10;

export interface BulletinRow {
  id: number;
  author_id: number;
  username: string;
  display_name: string;
  subject: string;
  body: string;
  created_at: number;
}

/** My own bulletins and my friends', from the last 10 days, newest first. */
export async function loadBoard(ctx: Ctx, me: SessionUser, limit = 200): Promise<BulletinRow[]> {
  const rows = await ctx.db
    .prepare(
      `SELECT b.id, b.author_id, u.username, u.display_name, b.subject, b.body, b.created_at
       FROM bulletins b JOIN users u ON u.id = b.author_id
       WHERE b.created_at > ?2
         AND (b.author_id = ?1 OR EXISTS (SELECT 1 FROM friends f WHERE f.user_id = ?1 AND f.friend_id = b.author_id AND f.status = 'accepted'))
       ORDER BY b.created_at DESC, b.id DESC LIMIT ?3`,
    )
    .bind(me.id, ctx.now - BULLETIN_TTL, limit)
    .all<BulletinRow>();
  return rows.results;
}

/** How many friends' bulletins arrived since I last opened the board. */
export async function newBulletinCount(ctx: Ctx, me: SessionUser): Promise<number> {
  const row = await ctx.db
    .prepare(
      `SELECT COUNT(*) AS n FROM bulletins b
       WHERE b.created_at > MAX(?2, (SELECT bulletins_seen_at FROM users WHERE id = ?1)) AND b.author_id <> ?1
         AND EXISTS (SELECT 1 FROM friends f WHERE f.user_id = ?1 AND f.friend_id = b.author_id AND f.status = 'accepted')`,
    )
    .bind(me.id, ctx.now - BULLETIN_TTL)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

const leftIn = (now: number, t: number) => {
  const days = Math.ceil((t + BULLETIN_TTL - now) / 86400);
  return days <= 1 ? "gone tomorrow" : `gone in ${days} days`;
};

export function bulletinList(me: SessionUser, rows: BulletinRow[], now: number): Html {
  return html`${rows.map(
    (b) => html`<article class="bulletin"><div class="who"><a href="/u/${b.username}">${b.display_name}</a><span class="when">${when(b.created_at)} · ${leftIn(now, b.created_at)}</span>${
      b.author_id === me.id
        ? html`<form method="post" action="/bulletins/delete" class="inline"><input type="hidden" name="id" value="${b.id}"><button type="submit" class="small secondary">Delete</button></form>`
        : ""
    }</div>${b.subject ? html`<h2 class="subject">${b.subject}</h2>` : ""}<div class="text">${b.body}</div></article>`,
  )}`;
}

export async function boardPage(ctx: Ctx, me: SessionUser, error?: string, draft = { subject: "", body: "" }, status = 200): Promise<Response> {
  const rows = await loadBoard(ctx, me);
  if (!error) await ctx.db.prepare("UPDATE users SET bulletins_seen_at = ? WHERE id = ?").bind(ctx.now, me.id).run();
  return page(
    layout(
      "Bulletins",
      me,
      html`<section class="panel"><h1>Post a bulletin</h1><div class="body">
<p>A bulletin goes to all your friends at once. It disappears after ${BULLETIN_DAYS} days.</p>
<form method="post" action="/bulletins">
${error ? html`<p class="error" role="alert">${error}</p>` : ""}
<label for="bulletin-subject">Subject <span class="hint">(optional)</span></label>
<input type="text" id="bulletin-subject" name="subject" maxlength="${MAX_SUBJECT}" value="${draft.subject}">
<label for="bulletin-body">Bulletin</label>
<textarea id="bulletin-body" name="body" maxlength="${MAX_BULLETIN}" required>${draft.body}</textarea>
<button type="submit">Post bulletin</button>
</form></div></section>
<section class="panel" id="board"><h1>Bulletin board</h1><div class="body">
${rows.length ? bulletinList(me, rows, ctx.now) : html`<p class="muted">No bulletins from you or your friends in the last ${BULLETIN_DAYS} days.</p>`}
<p class="caught-up">You're all caught up.</p>
</div></section>`,
    ),
    status,
  );
}

export async function postBulletin(ctx: Ctx, me: SessionUser): Promise<Response> {
  const form = await readForm(ctx.req);
  const subject = cleanText(form?.get("subject") ?? "", MAX_SUBJECT).replace(/\s+/g, " ");
  const body = cleanText(form?.get("body") ?? "", MAX_BULLETIN);
  const draft = { subject, body };
  if (!body) return boardPage(ctx, me, "Write something first.", draft, 400);
  const hustle = hustleCheck(`${subject}\n${body}`, await loadBlocklist(ctx.db));
  if (hustle) {
    ctx.track("bulletin-hustle");
    return boardPage(ctx, me, `This bulletin wasn't posted because it ${hustle}. OurSpace is hustle-free: no selling, tip jars or self-promo.`, draft, 400);
  }
  const recent = await ctx.db.prepare("SELECT COUNT(*) AS n FROM bulletins WHERE author_id = ? AND created_at > ?").bind(me.id, ctx.now - 86400).first<{ n: number }>();
  if ((recent?.n ?? 0) >= BULLETINS_PER_DAY) return boardPage(ctx, me, `That's ${BULLETINS_PER_DAY} bulletins today. Save some for tomorrow!`, draft, 429);
  await ctx.db.batch([
    ctx.db.prepare("INSERT INTO bulletins (author_id, subject, body, created_at) VALUES (?, ?, ?, ?)").bind(me.id, subject, body, ctx.now),
    // Bulletins expire; clearing old ones here keeps the table small without a scheduled job.
    ctx.db.prepare("DELETE FROM bulletins WHERE created_at <= ?").bind(ctx.now - BULLETIN_TTL),
  ]);
  ctx.track("bulletin");
  return redirect("/bulletins#board");
}

export async function deleteBulletin(ctx: Ctx, me: SessionUser): Promise<Response> {
  const form = await readForm(ctx.req);
  const id = Number(form?.get("id"));
  if (Number.isInteger(id)) await ctx.db.prepare("DELETE FROM bulletins WHERE id = ? AND author_id = ?").bind(id, me.id).run();
  return redirect("/bulletins#board");
}
