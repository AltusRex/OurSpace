/** Cookie sessions. The cookie holds 256 random bits; the database only holds their SHA-256. */
import { randomBytes, sha256Hex, toB64url } from "../shared/crypto.js";
import type { D1Database, D1PreparedStatement } from "../shared/d1.js";
import { getCookie, SESSION_COOKIE, sessionCookie } from "../shared/http.js";

export const SESSION_TTL_SECONDS = 30 * 24 * 3600;

export interface SessionUser {
  id: number;
  username: string;
  display_name: string;
  is_admin: number;
  can_invite: number;
  /** The member allows profiles to play music and videos on their own (Settings). */
  allow_autoplay: number;
  /** The member wants every profile's boxes shown straight (Settings, Accessibility). */
  straighten_boxes: number;
  token_hash: string;
  /** Unread private messages and incoming friend requests, for the nav bar. */
  unread: number;
  requests: number;
  /** Comments on the member's own profile waiting for approval (Settings, comment approval). */
  pending_comments?: number;
}

export async function loadSession(db: D1Database, req: Request, now: number): Promise<SessionUser | null> {
  const token = getCookie(req, SESSION_COOKIE);
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  return db
    .prepare(
      `SELECT u.id, u.username, u.display_name, u.is_admin, u.can_invite, u.allow_autoplay, u.straighten_boxes, s.token_hash,
         (SELECT COUNT(*) FROM messages m WHERE m.recipient_id = u.id AND m.read_at IS NULL) AS unread,
         (SELECT COUNT(*) FROM friends f WHERE f.friend_id = u.id AND f.status = 'pending') AS requests,
         (SELECT COUNT(*) FROM comments c WHERE c.profile_id = u.id AND c.pending = 1) AS pending_comments
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
    .bind(await sha256Hex(token), now)
    .first<SessionUser>();
}

export interface NewSession {
  cookie: string;
  statements: D1PreparedStatement[];
}

/** Returns the Set-Cookie value plus the statements to run (alone or inside a larger batch). */
export async function newSession(db: D1Database, userId: number, now: number): Promise<NewSession> {
  const token = toB64url(randomBytes(32));
  return {
    cookie: sessionCookie(token, SESSION_TTL_SECONDS),
    statements: [
      db.prepare("DELETE FROM sessions WHERE user_id = ? AND expires_at <= ?").bind(userId, now),
      db
        .prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
        .bind(await sha256Hex(token), userId, now, now + SESSION_TTL_SECONDS),
    ],
  };
}
