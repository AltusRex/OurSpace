/**
 * Blocking and comment approval.
 *
 * A block works both ways: once either person blocks the other, neither can send a friend
 * request, comment on the other's profile or send a message, and the blocked person can't open
 * the blocker's profile. Blocking also ends any friendship or pending request between the two and
 * removes the blocked person's comments from the blocker's profile.
 */
import type { D1Database } from "../shared/d1.js";
import { html, type Html } from "../shared/html.js";
import { readForm, redirect } from "../shared/http.js";
import { notFound, type Ctx } from "./context.js";
import { findUser, safeBack } from "./friends.js";
import type { SessionUser } from "./session.js";

export type BlockState = "none" | "i-blocked" | "blocked-me";

export async function blockState(db: D1Database, me: number, them: number): Promise<BlockState> {
  if (me === them) return "none";
  const rows = await db
    .prepare("SELECT blocker_id FROM blocks WHERE (blocker_id = ?1 AND blocked_id = ?2) OR (blocker_id = ?2 AND blocked_id = ?1)")
    .bind(me, them)
    .all<{ blocker_id: number }>();
  if (rows.results.some((r) => r.blocker_id === me)) return "i-blocked";
  if (rows.results.length) return "blocked-me";
  return "none";
}

/** SQL that is true when users `a` and `b` (column names or ?-params) have a block either way. */
export const BLOCKED_SQL = (a: string, b: string) =>
  `EXISTS (SELECT 1 FROM blocks bl WHERE (bl.blocker_id = ${a} AND bl.blocked_id = ${b}) OR (bl.blocker_id = ${b} AND bl.blocked_id = ${a}))`;

export const BLOCKED_MESSAGE = "You can't do that: one of you has blocked the other.";

export async function blockPost(ctx: Ctx, me: SessionUser, name: string): Promise<Response> {
  const them = await findUser(ctx.db, name);
  if (!them) return notFound(ctx, "Nobody here goes by that name.");
  if (them.id === me.id) return redirect(`/u/${me.username}`);
  const db = ctx.db;
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)").bind(me.id, them.id, ctx.now),
    db.prepare("DELETE FROM friends WHERE (user_id = ?1 AND friend_id = ?2) OR (user_id = ?2 AND friend_id = ?1)").bind(me.id, them.id),
    db.prepare("DELETE FROM comments WHERE profile_id = ? AND author_id = ?").bind(me.id, them.id),
  ]);
  ctx.track("block");
  return redirect(`/u/${them.username}`);
}

export async function unblockPost(ctx: Ctx, me: SessionUser, name: string): Promise<Response> {
  const form = await readForm(ctx.req);
  const them = await findUser(ctx.db, name);
  if (them) await ctx.db.prepare("DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?").bind(me.id, them.id).run();
  return redirect(safeBack(form?.get("back") ?? null, them ? `/u/${them.username}` : "/settings"));
}

/** The Block / Unblock control in the profile bar. */
export function blockButton(state: BlockState, them: { username: string; display_name: string }): Html {
  if (state === "i-blocked") {
    return html`<span class="muted">You blocked ${them.display_name}.</span> <form method="post" action="/u/${them.username}/unblock" class="inline"><button type="submit" class="small secondary">Unblock</button></form>`;
  }
  return html`<details class="inline-menu"><summary>Block</summary><form method="post" action="/u/${them.username}/block" class="inline">
<p>Blocking ${them.display_name} ends your friendship, removes their comments from your profile, and stops friend requests, comments and messages between you. They aren't told, but they can't open your profile.</p>
<button type="submit" class="small secondary">Block ${them.display_name}</button></form></details>`;
}

/* ---------------------------------------------------------------- settings */

export interface PrivacySettings {
  approveComments: boolean;
  privateProfile: boolean;
  /** Visitors may "Steal this!" boxes from the profile (on by default). */
  allowSteal: boolean;
  blocked: { username: string; display_name: string }[];
}

export async function loadPrivacy(db: D1Database, me: number): Promise<PrivacySettings> {
  const [p, b] = await Promise.all([
    db.prepare("SELECT approve_comments, private, allow_steal FROM profiles WHERE user_id = ?").bind(me).first<{ approve_comments: number; private: number; allow_steal: number }>(),
    db
      .prepare("SELECT u.username, u.display_name FROM blocks b JOIN users u ON u.id = b.blocked_id WHERE b.blocker_id = ? ORDER BY b.created_at DESC")
      .bind(me)
      .all<{ username: string; display_name: string }>(),
  ]);
  return { approveComments: !!p?.approve_comments, privateProfile: !!p?.private, allowSteal: p ? !!p.allow_steal : true, blocked: b.results };
}

export async function commentSettingsPost(ctx: Ctx, me: SessionUser): Promise<Response> {
  const form = await readForm(ctx.req);
  const on = form?.get("approve") === "on" ? 1 : 0;
  await ctx.db.prepare("UPDATE profiles SET approve_comments = ? WHERE user_id = ?").bind(on, me.id).run();
  return redirect("/settings?saved=comments#comments");
}

/** The owner approves a waiting comment on their own profile. */
export async function approveComment(ctx: Ctx, me: SessionUser, ownerName: string): Promise<Response> {
  const form = await readForm(ctx.req);
  const id = Number(form?.get("id"));
  if (ownerName.toLowerCase() === me.username && Number.isInteger(id)) {
    const r = await ctx.db.prepare("UPDATE comments SET pending = 0, created_at = ? WHERE id = ? AND profile_id = ? AND pending = 1").bind(ctx.now, id, me.id).run();
    if (r.meta.changes) ctx.track("comment-approved");
  }
  return redirect(`/u/${ownerName.toLowerCase()}#comments`);
}

/** Settings panels for comment approval, the block list and deleting the account. */
export interface SettingsPanels {
  privacy: Html;
  steal: Html;
  comments: Html;
  blocked: Html;
  deleteAll: Html;
}

export function settingsPanels(me: SessionUser, privacy: PrivacySettings, saved: string | null = null): SettingsPanels {
  const box = (title: string, body: Html, id = "") => html`<section class="panel narrow"${id ? html` id="${id}"` : ""}><h1>${title}</h1><div class="body">${body}</div></section>`;
  return { privacy: box(
    "Who can see your profile",
    html`${saved === "privacy" ? html`<p class="ok" role="status">Saved.</p>` : ""}<form class="autosave" method="post" action="/settings/privacy">
<label class="check"><input type="checkbox" name="private"${privacy.privateProfile ? html` checked` : ""}> Private profile: only my friends can see it</label>
<p class="hint">When this is on, people who aren't your friends see only your name, your profile picture and an Add to Friends button. Your profile, comments, photos, friends list and blog are for your friends. Anyone can still send you a friend request or a message.</p>
<button type="submit">Save</button>
</form>`,
    "privacy",
  ),
  steal: box(
    "Steal this!",
    html`${saved === "steal" ? html`<p class="ok" role="status">Saved.</p>` : ""}<form class="autosave" method="post" action="/settings/steal">
<label class="check"><input type="checkbox" name="allow_steal"${privacy.allowSteal ? html` checked` : ""}> Let visitors steal my boxes</label>
<p class="hint">Visitors who can see your profile get a <b>Steal this!</b> button on the boxes that are your own work: a box with a Lua script, or HTML you wrote. It copies the box (with its style and script) into their editor. Boxes whose script hosts a shared space get <b>Join this!</b>, which copies the version that joins your space. Stock boxes everyone already has (a Top 8, comments, untouched template boxes), your header, About me and music player, hidden boxes, and the photos and songs you uploaded are never copied. Visitors can also open <b>View source</b> to see your profile script, CSS and your boxes' HTML. Switching this off hides both. To keep one box to yourself, switch it off for that box in the editor.</p>
<button type="submit">Save</button>
</form>`,
    "steal",
  ),
  comments: box(
    "Comments on your profile",
    html`${saved === "comments" ? html`<p class="ok" role="status">Saved.</p>` : ""}<form class="autosave" method="post" action="/settings/comments">
<label class="check"><input type="checkbox" name="approve"${privacy.approveComments ? html` checked` : ""}> Approve comments before they show on my profile</label>
<p class="hint">New comments wait on your comments page until you approve them. Only you and the person who wrote one can see it while it waits.</p>
<button type="submit">Save</button>
</form>`,
    "comments",
  ),
  blocked: box(
  "Blocked people",
  privacy.blocked.length
    ? html`<ul class="people">${privacy.blocked.map(
        (b) =>
          html`<li class="person"><b>${b.display_name}</b> <span class="muted">${b.username}</span> <form method="post" action="/u/${b.username}/unblock" class="inline"><input type="hidden" name="back" value="/settings"><button type="submit" class="small secondary">Unblock</button></form></li>`,
      )}</ul>`
    : html`<p class="muted">You haven't blocked anyone. To block someone, open their profile and use Block in the bar at the top.</p>`,
  ),
  deleteAll: box(
  "Delete everything",
  html`<p>This deletes your account and everything in it, right now: your profile, layout, photos and albums, music tracks, blog, comments you wrote or received, messages, bulletins, friends, saved and shared boxes, scores and feedback. There's no undo and no grace period.</p>
<details><summary>Delete my account</summary>
<form method="post" action="/settings/delete" data-derive data-username="${me.username}">
<label for="confirm-username">Type your username (<b>${me.username}</b>) to confirm</label>
<input type="text" id="confirm-username" name="confirm_username" autocomplete="off" autocapitalize="none" spellcheck="false" required>
<label for="pw-current-del">Current password</label>
<input type="password" id="pw-current-del" data-key="current_key" autocomplete="current-password" required>
<button type="submit" class="danger">Delete everything now</button>
<p class="form-status" role="status"></p>
</form></details>`,
  ),
  };
}
