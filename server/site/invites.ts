/**
 * Invites from members. Admins can invite anyone without limits (from /admin). An admin can
 * also make a member an "inviter": they get /invites, where they can make a few links of
 * their own. Inviters can't make admins or other inviters, and their invites expire sooner.
 */
import { randomBytes, sha256Hex, toB64url } from "../shared/crypto.js";
import { html, type Html } from "../shared/html.js";
import { getCookie, readForm, redirect } from "../shared/http.js";
import { page, type Ctx } from "./context.js";
import type { SessionUser } from "./session.js";
import { cleanText } from "./social.js";
import { page as layout } from "./views.js";

/** Limits for inviters who aren't admins. */
export const INVITER_OPEN_LIMIT = 3;
export const INVITER_MONTHLY_LIMIT = 10;
export const INVITER_MAX_DAYS = 7;

export interface MyInviteRow {
  id: number;
  note: string;
  created_at: number;
  expires_at: number;
  used_at: number | null;
  used_by_name: string | null;
}

/** Stores a new invite and returns its /join link. The token itself is never stored. */
export async function makeInvite(ctx: Ctx, by: SessionUser, note: string, days: number): Promise<string> {
  const token = toB64url(randomBytes(24));
  await ctx.db
    .prepare("INSERT INTO invites (token_hash, created_by, note, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
    .bind(await sha256Hex(token), by.id, note, ctx.now, ctx.now + days * 86400)
    .run();
  ctx.track("invite-created");
  return `${ctx.url.origin}/join/${token}`;
}

/*
 * A new invite link is shown once. The form posts, then redirects, so refreshing the page can't
 * make a second link. The link rides along in a short-lived cookie that the next page view reads
 * and clears; only the hash is ever stored in the database.
 */
const NEW_INVITE_COOKIE = "__Host-ourspace_new_invite";
const TOKEN_RE = /^[A-Za-z0-9_-]{20,64}$/;

/** Redirect to `location`, carrying the new invite link for one page view. */
export function redirectWithInvite(location: string, link: string): Response {
  const token = link.slice(link.lastIndexOf("/") + 1);
  return redirect(location, { "Set-Cookie": `${NEW_INVITE_COOKIE}=${token}; Path=/; Max-Age=300; HttpOnly; Secure; SameSite=Strict` });
}

/** The invite link made just before this page view, if any, and the header that forgets it. */
export function takeNewInvite(ctx: Ctx): { link?: string; headers: Record<string, string> } {
  const token = getCookie(ctx.req, NEW_INVITE_COOKIE);
  if (!token) return { headers: {} };
  const headers = { "Set-Cookie": `${NEW_INVITE_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict` };
  return TOKEN_RE.test(token) ? { link: `${ctx.url.origin}/join/${token}`, headers } : { headers };
}

export function readInviteForm(form: URLSearchParams | null, maxDays: number): { note: string; days: number } {
  const days = Math.min(maxDays, Math.max(1, Math.floor(Number(form?.get("days") ?? "7")) || 7));
  return { note: cleanText(form?.get("note") ?? "", 80).replace(/\n/g, " "), days };
}

/** Why this inviter can't make another invite right now, or null. Admins are never limited. */
export async function inviterLimit(ctx: Ctx, u: SessionUser): Promise<string | null> {
  if (u.is_admin) return null;
  const row = await ctx.db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM invites WHERE created_by = ?1 AND used_at IS NULL AND expires_at > ?2) AS open,
         (SELECT COUNT(*) FROM invites WHERE created_by = ?1 AND created_at > ?3) AS month`,
    )
    .bind(u.id, ctx.now, ctx.now - 30 * 86400)
    .first<{ open: number; month: number }>();
  if ((row?.open ?? 0) >= INVITER_OPEN_LIMIT)
    return `You have ${INVITER_OPEN_LIMIT} invite links waiting to be used. Delete one or wait for someone to join before making another.`;
  if ((row?.month ?? 0) >= INVITER_MONTHLY_LIMIT) return `You've made ${INVITER_MONTHLY_LIMIT} invite links in the last 30 days, which is the limit for now.`;
  return null;
}

async function myInvites(ctx: Ctx, u: SessionUser): Promise<MyInviteRow[]> {
  const rows = await ctx.db
    .prepare(
      `SELECT i.id, i.note, i.created_at, i.expires_at, i.used_at, u.username AS used_by_name
       FROM invites i LEFT JOIN users u ON u.id = i.used_by WHERE i.created_by = ? ORDER BY i.created_at DESC LIMIT 100`,
    )
    .bind(u.id)
    .all<MyInviteRow>();
  return rows.results;
}

const day = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);

export function inviteTable(rows: (MyInviteRow & { created_by_name?: string | null })[], now: number, revokeAction: string, showCreator = false): Html {
  if (!rows.length) return html`<p class="muted">No invites yet.</p>`;
  return html`<table><thead><tr><th>For</th>${showCreator ? html`<th>By</th>` : ""}<th>Created</th><th>Status</th><th></th></tr></thead><tbody>${rows.map(
    (i) => html`<tr><td>${i.note || "(no note)"}</td>${showCreator ? html`<td>${i.created_by_name ?? "(deleted)"}</td>` : ""}<td>${day(i.created_at)}</td><td>${
      i.used_at
        ? html`Used by <a href="/u/${i.used_by_name ?? ""}">${i.used_by_name ?? "a deleted account"}</a>`
        : i.expires_at <= now
          ? "Expired"
          : html`Open until ${day(i.expires_at)}`
    }</td><td>${
      i.used_at
        ? ""
        : html`<form method="post" action="${revokeAction}"><input type="hidden" name="id" value="${i.id}"><button class="secondary small" type="submit">Delete</button></form>`
    }</td></tr>`,
  )}</tbody></table>`;
}

export function newLinkPanel(link: string): Html {
  return html`<section class="panel"><h1>New invite link</h1><div class="body"><p>Send this to the person you're inviting. Copy it now: it won't be shown again.</p>
<p class="link-box"><code id="new-invite-link">${link}</code></p>
<p class="link-actions"><button type="button" data-copy="new-invite-link" hidden>Copy link</button> <button type="button" class="secondary" data-share="new-invite-link" data-title="Join me on OurSpace" data-text="Here's your invite to OurSpace:" hidden>Share…</button></p></div></section>`;
}

export async function invitesPage(ctx: Ctx, u: SessionUser, newLink?: string, error?: string, status = 200): Promise<Response> {
  const fresh = newLink || error ? { headers: {} } : takeNewInvite(ctx);
  newLink ??= fresh.link;
  const [rows, limit] = await Promise.all([myInvites(ctx, u), inviterLimit(ctx, u)]);
  const maxDays = u.is_admin ? 30 : INVITER_MAX_DAYS;
  return page(
    layout(
      "Invite people",
      u,
      html`${error ? html`<p class="error" role="alert">${error}</p>` : ""}${newLink ? newLinkPanel(newLink) : ""}
<section class="panel narrow"><h1>Invite someone</h1><div class="body">
<p>Invite people you know. Each link works once.${
        u.is_admin ? "" : html` You can have ${INVITER_OPEN_LIMIT} open links at a time.`
      }</p>
${
  limit
    ? html`<p class="muted">${limit}</p>`
    : html`<form method="post" action="/invites">
<label for="note">Who is it for? <span class="hint">(only you and admins see this)</span></label>
<input type="text" id="note" name="note" maxlength="80">
<label for="days">Expires after (days)</label>
<input type="number" id="days" name="days" value="${Math.min(7, maxDays)}" min="1" max="${maxDays}">
<button type="submit">Create invite link</button>
</form>`
}
</div></section>
<section class="panel"><h1>My invites</h1><div class="body">${inviteTable(rows, ctx.now, "/invites/revoke")}</div></section>`,
    ),
    status,
    fresh.headers,
  );
}

export async function createPost(ctx: Ctx, u: SessionUser): Promise<Response> {
  const form = await readForm(ctx.req);
  if (!form) return invitesPage(ctx, u, undefined, "That form didn't come through.", 400);
  const limit = await inviterLimit(ctx, u);
  if (limit) return invitesPage(ctx, u, undefined, limit, 429);
  const { note, days } = readInviteForm(form, u.is_admin ? 30 : INVITER_MAX_DAYS);
  return redirectWithInvite("/invites", await makeInvite(ctx, u, note, days));
}

/** Members can delete their own unused invites. */
export async function revokePost(ctx: Ctx, u: SessionUser): Promise<Response> {
  const id = Number((await readForm(ctx.req))?.get("id"));
  if (Number.isInteger(id)) await ctx.db.prepare("DELETE FROM invites WHERE id = ? AND created_by = ? AND used_at IS NULL").bind(id, u.id).run();
  return redirect("/invites");
}

/** Admin only: turn a member's inviter permission on or off. Admins can always invite. */
export async function setInviter(ctx: Ctx): Promise<Response> {
  const form = await readForm(ctx.req);
  const username = (form?.get("username") ?? "").toLowerCase();
  const on = form?.get("on") === "1" ? 1 : 0;
  const statements = [ctx.db.prepare("UPDATE users SET can_invite = ? WHERE username = ? AND is_admin = 0").bind(on, username)];
  // Taking the permission away also cancels the links they haven't had used yet.
  if (!on) statements.push(ctx.db.prepare("DELETE FROM invites WHERE used_at IS NULL AND created_by = (SELECT id FROM users WHERE username = ? AND is_admin = 0)").bind(username));
  await ctx.db.batch(statements);
  return redirect("/admin#members");
}
