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
  | "block-shared"
  | "box-stolen"
  | "box-joined"
  | "steal-on"
  | "steal-off"
  | "welcome-done";

const ROUTES: [RegExp, string][] = [
  [/^\/$/, "/"],
  [/^\/(login|logout|recover|settings|admin|edit|friends|messages|invites|feedback|bulletins|privacy|terms|licenses|welcome|goodbye|people)$/, ""],
  [/^\/bulletins\/delete$/, ""],
  [/^\/welcome\/later$/, ""],
  [/^\/join\/[^/]+$/, "/join/:invite"],
  [/^\/u\/[^/]+$/, "/u/:name"],
  [/^\/u\/[^/]+\/comments(\/delete|\/approve)?$/, "/u/:name/comments"],
  [/^\/u\/[^/]+\/(block|unblock)$/, "/u/:name/$1"],
  [/^\/u\/[^/]+\/scores$/, "/u/:name/scores"],
  [/^\/u\/[^/]+\/photos$/, "/u/:name/photos"],
  [/^\/u\/[^/]+\/blog$/, "/u/:name/blog"],
  [/^\/u\/[^/]+\/steal(\/[^/]+)?$/, "/u/:name/steal"],
  [/^\/u\/[^/]+\/source$/, "/u/:name/source"],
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
  if (path.startsWith("/static/") || path === "/robots.txt" || path === "/sitemap.xml" || path === "/favicon.svg" || path === "/favicon.ico" || path === "/api/editor-diagnostics") return null;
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

/** Who made a request, coarsely, for the hourly counters. Nothing that identifies a person. */
export type Audience = "member" | "admin" | "test" | "guest" | "bot";
export const AUDIENCES: readonly Audience[] = ["member", "admin", "test", "guest", "bot"];

/** Throwaway accounts made by automated checks (scripts/live-attack-check.mjs uses atk_<hex>). */
export const isTestAccount = (username: string) => /^atk_[0-9a-f]+$/.test(username);

// Signed-out clients that say they're a script, a crawler or a headless browser. Anything else
// signed out counts as a guest; a bot that pretends to be a browser lands there too.
const BOT_UA = /bot\b|crawl|spider|slurp|curl\/|wget|python|node-fetch|undici|axios|go-http|okhttp|java\/|libwww|httpclient|headless|playwright|puppeteer|phantom|lighthouse|uptime|monitor|scan|github-actions|^\s*$/i;

export function audienceOf(user: { username: string; is_admin: number } | null, userAgent: string | null): Audience {
  if (user) return isTestAccount(user.username) ? "test" : user.is_admin ? "admin" : "member";
  return BOT_UA.test(userAgent ?? "") ? "bot" : "guest";
}

export const statHour = (now: number) => new Date(now * 1000).toISOString().slice(0, 13);

/** The hourly counter kinds a request's stat names add up to. */
export function hourlyKinds(names: readonly string[]): Map<string, number> {
  const kinds = new Map<string, number>();
  const add = (k: string) => kinds.set(k, (kinds.get(k) ?? 0) + 1);
  for (const n of names) {
    if (n.startsWith("view:")) add("view");
    else if (n.startsWith("post:")) add("post");
    else if (n.startsWith("status:")) add("error");
    else if (n.startsWith("event:")) add("event");
  }
  return kinds;
}

const UPSERT_DAILY = "INSERT INTO daily_stats (day, name, count) VALUES (?, ?, ?) ON CONFLICT (day, name) DO UPDATE SET count = count + excluded.count";
const UPSERT_HOURLY = "INSERT INTO hourly_stats (hour, who, kind, count) VALUES (?, ?, ?, ?) ON CONFLICT (hour, who, kind) DO UPDATE SET count = count + excluded.count";

export async function recordStats(db: D1Database, now: number, names: string[], who?: Audience): Promise<void> {
  if (!names.length) return;
  const day = statDay(now);
  const counts = new Map<string, number>();
  for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
  const statements = [...counts].map(([name, n]) => db.prepare(UPSERT_DAILY).bind(day, name.slice(0, 120), n));
  if (who) {
    const hour = statHour(now);
    for (const [kind, n] of hourlyKinds(names)) statements.push(db.prepare(UPSERT_HOURLY).bind(hour, who, kind, n));
  }
  await db.batch(statements);
}

/** How long hourly counters are kept. */
export const HOURLY_KEEP_DAYS = 60;
