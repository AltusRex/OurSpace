/** Builds the platform-supplied ProfileData (friends, comments, actions) for one profile. */
import type { ProfileData } from "../../src/model.js";
import type { D1Database } from "./d1.js";
import { photoUrl } from "./r2.js";
import { loadSpaceBoards } from "./spaces.js";

/**
 * SQL for a member's profile-picture object key, given their users row alias: the square crop they
 * chose (migrations/0018) when it belongs to their current picture, otherwise the whole photo.
 */
export const PICTURE = (u: string) =>
  `COALESCE((SELECT c.object_key FROM picture_crops c WHERE c.user_id = ${u}.id AND c.photo_id = ${u}.picture_photo_id),
    (SELECT p.object_key FROM photos p WHERE p.id = ${u}.picture_photo_id AND p.user_id = ${u}.id))`;

export interface ProfileOwner {
  id: number;
  username: string;
  display_name: string;
  headline: string;
  mood: string;
}

/** `mediaOrigin` is the content origin, where profile pictures are served. */
export async function loadProfileData(db: D1Database, owner: ProfileOwner, siteOrigin: string, mediaOrigin?: string): Promise<ProfileData> {
  const site = new URL(siteOrigin).origin;
  const pic = (key: string | null) => (key && mediaOrigin ? photoUrl(mediaOrigin, key) : undefined);
  const me = await db.prepare(`SELECT ${PICTURE("u")} AS picture FROM users u WHERE u.id = ?`).bind(owner.id).first<{ picture: string | null }>();
  const friends = await db
    .prepare(
      `SELECT u.username, u.display_name, ${PICTURE("u")} AS picture, f.top_rank FROM friends f JOIN users u ON u.id = f.friend_id
       WHERE f.user_id = ? AND f.status = 'accepted'
       ORDER BY f.top_rank IS NULL, f.top_rank, f.created_at LIMIT 40`,
    )
    .bind(owner.id)
    .all<{ username: string; display_name: string; picture: string | null; top_rank: number | null }>();
  const friendCount = await db
    .prepare("SELECT COUNT(*) AS n FROM friends WHERE user_id = ? AND status = 'accepted'")
    .bind(owner.id)
    .first<{ n: number }>();
  const comments = await db
    .prepare(
      `SELECT u.username, u.display_name, ${PICTURE("u")} AS picture, c.body, c.created_at FROM comments c JOIN users u ON u.id = c.author_id
       WHERE c.profile_id = ? AND c.pending = 0 ORDER BY c.created_at DESC, c.id DESC LIMIT 50`,
    )
    .bind(owner.id)
    .all<{ username: string; display_name: string; picture: string | null; body: string; created_at: number }>();
  const scores = await db
    .prepare(
      `SELECT u.username, u.display_name, s.score FROM scores s JOIN users u ON u.id = s.user_id
       WHERE s.profile_id = ? ORDER BY s.score DESC, s.updated_at LIMIT 25`,
    )
    .bind(owner.id)
    .all<{ username: string; display_name: string; score: number }>()
    .catch(() => ({ results: [] as { username: string; display_name: string; score: number }[] }));
  // On a private profile only friends get this far, and they may read friends-only entries too.
  const blog = await db
    .prepare(
      `SELECT b.id, b.title, b.mood, b.created_at FROM blog_posts b
       WHERE b.author_id = ?1 AND (b.visibility = 'members' OR EXISTS (SELECT 1 FROM profiles p WHERE p.user_id = ?1 AND p.private = 1))
       ORDER BY b.created_at DESC, b.id DESC LIMIT 10`,
    )
    .bind(owner.id)
    .all<{ id: number; title: string; mood: string; created_at: number }>()
    .catch(() => ({ results: [] as { id: number; title: string; mood: string; created_at: number }[] }));
  return {
    user: { name: owner.display_name, picture: pic(me?.picture ?? null), headline: owner.headline || undefined, mood: owner.mood || undefined },
    friends: friends.results.map((f) => ({ name: f.display_name, url: `${site}/u/${f.username}`, picture: pic(f.picture), top: f.top_rank != null || undefined })),
    friendCount: friendCount?.n ?? friends.results.length,
    comments: comments.results.map((c) => ({
      author: c.display_name,
      authorUrl: `${site}/u/${c.username}`,
      picture: pic(c.picture),
      date: new Date(c.created_at * 1000).toLocaleString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }),
      text: c.body,
    })),
    scores: scores.results.map((r) => ({ name: r.display_name, url: `${site}/u/${r.username}`, score: r.score })),
    spaceBoards: await loadSpaceBoards(db, owner, siteOrigin),
    blog: blog.results.map((b) => ({
      title: b.title,
      url: `${site}/blog/${b.id}`,
      date: new Date(b.created_at * 1000).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" }),
      mood: b.mood || undefined,
    })),
    blogUrl: `${site}/u/${owner.username}/blog`,
    actions: [
      { label: "Add to Friends", url: `${site}/friends/add/${owner.username}` },
      { label: "Send Message", url: `${site}/messages/${owner.username}` },
      { label: "Leave a Comment", url: `${site}/u/${owner.username}/comments` },
      { label: "View Friends", url: `${site}/friends/of/${owner.username}` },
    ],
  };
}
