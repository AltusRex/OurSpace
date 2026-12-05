/**
 * In-house analytics: daily counters, never per-person rows. Each request adds one route view
 * (by route pattern, so no usernames), a status class when it fails, and any events the
 * handler recorded with track(). They're written in one batch after the response is ready.
 */
import type { D1Database } from "../shared/d1.js";

/** Events handlers may record. Keep this list short and coarse: it's for spotting trends. */
export type StatEvent =
  | "signup"
  | "login"
  | "login-failed"
  | "profile-saved"
  | "profile-details-saved"
  | "profile-rejected"
  | "comment"
  | "comment-hustle"
  | "message"
  | "friend-request"
  | "friend-accepted"
  | "invite-created"
  | "feedback"
  | "score"
  | "space-join"
  | "space-score"
  | "space-write"
  | "bulletin"
  | "bulletin-hustle"
  | "block"
  | "comment-approved"
  | "account-deleted"
  | "photo-upload"
  | "audio-upload"
  | "box-saved"
  | "blog-post"
  | "blog-hustle"
  | "blog-comment"
  | "profile-private"
  | "profile-public"
  | "birthday-saved"
  | "block-shared";

const ROUTES: [RegExp, string][] = [
  [/^\/$/, "/"],
  [/^\/(login|logout|recover|settings|admin|edit|friends|messages|invites|feedback|bulletins|privacy|terms|licenses)$/, ""],
  [/^\/bulletins\/delete$/, ""],
  [/^\/join\/[^/]+$/, "/join/:invite"],
  [/^\/u\/[^/]+$/, "/u/:name"],
  [/^\/u\/[^/]+\/comments(\/delete|\/approve)?$/, "/u/:name/comments"],
  [/^\/u\/[^/]+\/(block|unblock)$/, "/u/:name/$1"],
  [/^\/u\/[^/]+\/scores$/, "/u/:name/scores"],
  [/^\/u\/[^/]+\/photos$/, "/u/:name/photos"],
  [/^\/u\/[^/]+\/blog$/, "/u/:name/blog"],
  [/^\/blog$/, ""],
  [/^\/library$/, ""],
  [/^\/library\/\d+\/delete$/, "/library/:id/delete"],
  [/^\/api\/library(?:\/\d+(\/use|\/delete)?)?$/, "/api/library$1"],
  [/^\/blog\/\d+(\/[a-z/]+)?$/, "/blog/:id$1"],
  [/^\/photos\/upload$/, ""],
  [/^\/audio(?:\/upload)?$/, ""],
  [/^\/audio\/\d+\/delete$/, "/audio/:id/delete"],
  [/^\/photos\/\d+(\/[a-z/]+)?$/, "/photos/:id$1"],
  [/^\/albums$/, ""],
  [/^\/albums\/\d+\/(rename|delete)$/, "/albums/:id/$1"],
  [/^\/friends\/(add|of)\/[^/]+$/, "/friends/$1/:name"],
  [/^\/friends\/(respond|remove|top8)$/, ""],
  [/^\/messages\/[^/]+$/, "/messages/:name"],
  [/^\/settings\/[a-z-]+$/, ""],
  [/^\/admin\/[a-z/-]+$/, ""],
  [/^\/scores\/clear$/, ""],
  [/^\/spaces\/(submit|write|read|clear|leave)$/, ""],
  [/^\/invites\/revoke$/, ""],
  [/^\/api\/profile$/, ""],
  [/^\/api\/audio$/, ""],
  [/^\/api\/boxes(?:\/\d+\/delete)?$/, "/api/boxes"],
];

/** A route pattern with names and tokens taken out, or "other". Static files aren't counted. */
export function routeLabel(path: string): string | null {
  if (path.startsWith("/static/") || path === "/robots.txt" || path === "/favicon.ico" || path === "/api/editor-diagnostics") return null;
  for (const [re, label] of ROUTES) {
    const m = re.exec(path);
    if (m) return label === "" ? path : label.replace("$1", m[1] ?? "");
  }
  return "other";
}

export const statDay = (now: number) => new Date(now * 1000).toISOString().slice(0, 10);

export function statNames(method: string, path: string, status: number, events: readonly StatEvent[]): string[] {
  const route = routeLabel(path);
  if (!route) return [];
  const names = [`${method === "POST" ? "post" : "view"}:${route}`];
  if (status >= 400) names.push(`status:${status >= 500 ? "5xx" : status === 404 ? "404" : "4xx"} ${route}`);
  for (const e of events) names.push(`event:${e}`);
  return names;
}

export async function recordStats(db: D1Database, now: number, names: string[]): Promise<void> {
  if (!names.length) return;
  const day = statDay(now);
  const counts = new Map<string, number>();
  for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
  await db.batch(
    [...counts].map(([name, n]) =>
      db
        .prepare("INSERT INTO daily_stats (day, name, count) VALUES (?, ?, ?) ON CONFLICT (day, name) DO UPDATE SET count = count + excluded.count")
        .bind(day, name.slice(0, 120), n),
    ),
  );
}
