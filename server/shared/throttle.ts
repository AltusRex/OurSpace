/** Counts failed sign-in and recovery attempts in D1 and locks a key out once it hits the limit. */
import type { D1Database } from "./d1.js";

export interface ThrottleRule {
  max: number;
  windowSeconds: number;
  lockSeconds: number;
}

export const LOGIN_PER_USER: ThrottleRule = { max: 10, windowSeconds: 900, lockSeconds: 900 };
export const LOGIN_PER_IP: ThrottleRule = { max: 30, windowSeconds: 900, lockSeconds: 900 };
export const RECOVER_PER_USER: ThrottleRule = { max: 5, windowSeconds: 3600, lockSeconds: 3600 };

export async function isLocked(db: D1Database, keys: string[], now: number): Promise<boolean> {
  if (!keys.length) return false;
  const row = await db
    .prepare(`SELECT 1 AS hit FROM auth_throttle WHERE key IN (${keys.map(() => "?").join(",")}) AND locked_until > ? LIMIT 1`)
    .bind(...keys, now)
    .first();
  return row !== null;
}

/**
 * Failure rows hold an IP address (the "ip:" keys), so they don't outlive their purpose: rows
 * whose window and lock both ended over a day ago are deleted on every sign-in, successful or
 * not. The Privacy Policy (docs/PRIVACY.md) promises this.
 */
export const THROTTLE_KEEP_SECONDS = 86400;

export async function pruneThrottle(db: D1Database, now: number): Promise<void> {
  await db.prepare("DELETE FROM auth_throttle WHERE window_start < ?1 AND locked_until < ?1").bind(now - THROTTLE_KEEP_SECONDS).run();
}

export async function recordFailure(db: D1Database, key: string, rule: ThrottleRule, now: number): Promise<void> {
  await pruneThrottle(db, now);
  const windowFloor = now - rule.windowSeconds;
  // On conflict, column names on the right-hand side refer to the row's old values.
  await db
    .prepare(
      `INSERT INTO auth_throttle (key, fails, window_start, locked_until) VALUES (?1, 1, ?2, CASE WHEN 1 >= ?4 THEN ?2 + ?5 ELSE 0 END)
       ON CONFLICT(key) DO UPDATE SET
         fails        = CASE WHEN window_start < ?3 THEN 1 ELSE fails + 1 END,
         window_start = CASE WHEN window_start < ?3 THEN ?2 ELSE window_start END,
         locked_until = CASE WHEN (CASE WHEN window_start < ?3 THEN 1 ELSE fails + 1 END) >= ?4 THEN ?2 + ?5 ELSE locked_until END`,
    )
    .bind(key, now, windowFloor, rule.max, rule.lockSeconds)
    .run();
}

export async function clearFailures(db: D1Database, key: string): Promise<void> {
  await db.prepare("DELETE FROM auth_throttle WHERE key = ?").bind(key).run();
}
