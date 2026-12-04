/**
 * Private profiles. When a member turns "Private profile" on, only they and their friends can open
 * their profile, its comments, photos, friends list and blog. Everyone else sees the name, the
 * profile picture and an Add to Friends button, like MySpace's private profiles.
 *
 * Every page that shows a member's own content asks `access()` first. Blocks still win: someone
 * the owner blocked gets the same "Nobody here" answer as before, so a block isn't announced.
 */
import type { D1Database } from "../shared/d1.js";
import { html } from "../shared/html.js";
import { readForm, redirect } from "../shared/http.js";
import { page, type Ctx } from "./context.js";
import { friendButton, relation } from "./friends.js";
import { blockButton, blockState } from "./safety.js";
import type { SessionUser } from "./session.js";
import * as views from "./views.js";

export type Access = "open" | "private" | "blocked";

/** SQL that is true when `viewer` may see `owner`'s content (column names or ?-params). */
export const CAN_SEE_SQL = (owner: string, viewer: string) =>
  `(${owner} = ${viewer} OR NOT EXISTS (SELECT 1 FROM profiles pv WHERE pv.user_id = ${owner} AND pv.private = 1)
    OR EXISTS (SELECT 1 FROM friends fv WHERE fv.user_id = ${owner} AND fv.friend_id = ${viewer} AND fv.status = 'accepted'))`;

export async function isPrivate(db: D1Database, owner: number): Promise<boolean> {
  const row = await db.prepare("SELECT private FROM profiles WHERE user_id = ?").bind(owner).first<{ private: number }>();
  return !!row?.private;
}

/** Whether `viewer` may see `owner`'s profile and everything on it. */
export async function access(db: D1Database, viewer: number, owner: number): Promise<Access> {
  if (viewer === owner) return "open";
  if ((await blockState(db, viewer, owner)) === "blocked-me") return "blocked";
  const row = await db.prepare(`SELECT ${CAN_SEE_SQL("?1", "?2")} AS ok`).bind(owner, viewer).first<{ ok: number }>();
  return row?.ok ? "open" : "private";
}

/** What a non-friend sees instead of a private profile (or its photos, comments, blog...). */
export async function privatePage(ctx: Ctx, me: SessionUser, owner: { id: number; username: string; display_name: string }, picture?: string | null): Promise<Response> {
  const [rel, blocked] = await Promise.all([relation(ctx.db, me.id, owner.id), blockState(ctx.db, me.id, owner.id)]);
  const bar = blocked === "i-blocked" ? blockButton(blocked, owner) : html`${friendButton(rel, owner)} <a class="button small" href="/messages/${owner.username}">Send Message</a> ${blockButton(blocked, owner)}`;
  return page(
    views.page(
      owner.display_name,
      me,
      html`<section class="panel narrow private-profile"><h1>${owner.display_name}</h1><div class="body">
${picture ? html`<img class="avatar big" src="${picture}" alt="">` : ""}
<p class="muted">ourspace/${owner.username}</p>
<p><b>This profile is set to private.</b> ${rel === "sent" ? `${owner.display_name} has your friend request.` : `Only ${owner.display_name}'s friends can see it. Add them as a friend to see their page.`}</p>
<p class="private-actions">${bar}</p>
</div></section>`,
    ),
    403,
  );
}

export async function privacySettingsPost(ctx: Ctx, me: SessionUser): Promise<Response> {
  const form = await readForm(ctx.req);
  const on = form?.get("private") === "on" ? 1 : 0;
  await ctx.db
    .prepare("INSERT INTO profiles (user_id, private, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(user_id) DO UPDATE SET private = ?2")
    .bind(me.id, on, ctx.now)
    .run();
  ctx.track(on ? "profile-private" : "profile-public");
  return redirect("/settings?saved=privacy#privacy");
}
