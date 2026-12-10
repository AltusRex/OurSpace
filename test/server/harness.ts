/** Drives the two Workers in-process, the way a browser would. */
import site, { type SiteEnv } from "../../server/site/index.js";
import content, { type ContentDeps, type ContentEnv } from "../../server/content/index.js";
import { deriveClientKey } from "../../server/shared/passwords.js";
import { base32Decode, stepAt, totpAt } from "../../server/shared/totp.js";
import { createTestD1 } from "./d1.js";
import { createTestR2 } from "./r2.js";

export const SITE = "https://site.test";
export const CONTENT = "https://content.test";
export const BOOT = "bootstrap-invite-for-tests-0123456789";

export function makeEnv() {
  const DB = createTestD1();
  const PHOTOS = createTestR2();
  const siteEnv: SiteEnv = { DB, AUTH_SECRET: "test-secret-".padEnd(48, "x"), CONTENT_ORIGIN: CONTENT, BOOTSTRAP_INVITE: BOOT, PHOTOS };
  const contentEnv: ContentEnv = { DB, AUTH_SECRET: siteEnv.AUTH_SECRET, SITE_ORIGIN: SITE, PHOTOS };
  return { DB, PHOTOS, siteEnv, contentEnv };
}

export type Env = ReturnType<typeof makeEnv>;

export interface CallOpts {
  form?: Record<string, string>;
  cookie?: string;
  origin?: string | null;
  ip?: string;
}

export async function call(env: Env, method: string, path: string, opts: CallOpts = {}): Promise<Response> {
  const headers = new Headers();
  if (opts.cookie) headers.set("Cookie", opts.cookie);
  if (method === "POST" && opts.origin !== null) headers.set("Origin", opts.origin ?? SITE);
  headers.set("CF-Connecting-IP", opts.ip ?? "203.0.113.7");
  let body: string | undefined;
  if (opts.form) {
    headers.set("Content-Type", "application/x-www-form-urlencoded");
    body = new URLSearchParams(opts.form).toString();
  }
  return site.fetch(new Request(SITE + path, { method, headers, body }), env.siteEnv);
}

export const fetchContent = (env: Env, url: string, init?: RequestInit, deps?: ContentDeps) =>
  content.fetch(new Request(url, init), env.contentEnv, undefined, deps ?? { fetch: async () => new Response("no network in tests", { status: 599 }) });

export async function saveLayout(env: Env, cookie: string, layout: unknown) {
  const res = await site.fetch(
    new Request(SITE + "/api/profile", { method: "POST", headers: { Cookie: cookie, Origin: SITE, "Content-Type": "application/json" }, body: JSON.stringify({ layout }) }),
    env.siteEnv,
  );
  return { status: res.status, body: (await res.json()) as { ok: boolean; error?: string; diagnostics?: { message: string; source: string }[] } };
}

/** Fast key for tests. The server only checks that a key is 32 bytes, so iterations don't matter here. */
export const key = (username: string, password: string) => deriveClientKey(username, password, 1);

export function cookieFrom(res: Response): string {
  const set = res.headers.get("Set-Cookie") ?? "";
  return set.split(";")[0];
}

export function secretFrom(html: string): string {
  const m = /name="totp_secret" value="([A-Z2-7]+)"/.exec(html);
  if (!m) throw new Error("no totp secret on page");
  return m[1];
}

export async function codeFor(secretB32: string, offsetSteps = 0): Promise<string> {
  return totpAt(base32Decode(secretB32)!, stepAt(Date.now() / 1000) + offsetSteps);
}

/** Runs the whole join flow. Returns the session cookie and the authenticator secret. */
export async function join(env: Env, token: string, username: string, password: string, displayName = username) {
  const page = await (await call(env, "GET", `/join/${token}`)).text();
  const secret = secretFrom(page);
  const res = await call(env, "POST", `/join/${token}`, {
    form: { display_name: displayName, username, key: await key(username, password), totp_secret: secret, totp_code: await codeFor(secret) },
  });
  if (res.status !== 303) {
    const html = await res.text();
    throw new Error(`join failed: ${res.status} ${/class="error"[^>]*>([^<]*)</.exec(html)?.[1] ?? html.slice(0, 200)}`);
  }
  return { cookie: cookieFrom(res), secret };
}

/**
 * Joining makes your inviter your first friend. Tests about friend requests start from a clean
 * slate with this.
 */
export function clearFriendships(env: Env): void {
  env.DB.raw.exec("DELETE FROM friends");
}

export async function login(env: Env, username: string, password: string, ip?: string) {
  return call(env, "POST", "/login", { form: { username, key: await key(username, password) }, ip });
}

/**
 * Follows a form post's redirect the way a browser would, sending the session cookie plus any
 * cookie the post set. Returns the page that the redirect lands on (or the post's own response).
 */
export async function follow(env: Env, res: Response, cookie?: string): Promise<Response> {
  if (res.status !== 303) return res;
  const extra = cookieFrom(res);
  const location = res.headers.get("Location") ?? "/";
  return call(env, "GET", location.replace(/#.*$/, ""), { cookie: [cookie, extra].filter(Boolean).join("; ") });
}

export async function inviteLink(env: Env, adminCookie: string, note = "friend"): Promise<string> {
  const res = await call(env, "POST", "/admin/invites", { cookie: adminCookie, form: { note, days: "7" } });
  const html = await (await follow(env, res, adminCookie)).text();
  const m = /\/join\/([A-Za-z0-9_-]+)<\/code>/.exec(html);
  if (!m) throw new Error("no invite link on page");
  return m[1];
}

/**
 * Gives every member without a saved design an empty one. The editor sends members who have
 * never saved a design to "Make it yours" first, so tests about the editor page start here.
 */
export function designAll(env: Env): void {
  env.DB.raw.exec(`UPDATE profiles SET layout_json = '{"version":1,"containers":[]}' WHERE layout_json IS NULL`);
}
