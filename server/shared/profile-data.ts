/** Builds the platform-supplied ProfileData (friends, comments, actions) for one profile. */
import type { ProfileData } from "../../src/model.js";
import type { D1Database } from "./d1.js";

export interface ProfileOwner {
  id: number;
  username: string;
  display_name: string;
  headline: string;
  mood: string;
}

export async function loadProfileData(db: D1Database, owner: ProfileOwner, siteOrigin: string): Promise<ProfileData> {
  const site = new URL(siteOrigin).origin;
  const friends = await db
    .prepare(
      `SELECT u.username, u.display_name FROM friends f JOIN users u ON u.id = f.friend_id
       WHERE f.user_id = ? AND f.status = 'accepted'
       ORDER BY f.top_rank IS NULL, f.top_rank, f.created_at LIMIT 40`,
    )
    .bind(owner.id)
    .all<{ username: string; display_name: string }>();
  return {
    user: { name: owner.display_name, headline: owner.headline || undefined, mood: owner.mood || undefined },
    friends: friends.results.map((f) => ({ name: f.display_name, url: `${site}/u/${f.username}` })),
    comments: [],
    actions: [
      { label: "Add to Friends", url: `${site}/friends/add/${owner.username}` },
      { label: "View Friends", url: `${site}/friends/of/${owner.username}` },
    ],
  };
}
