/** Drives the two Workers in-process, the way a browser would. */
import site, { type SiteEnv } from "../../server/site/index.js";
import content, { type ContentEnv } from "../../server/content/index.js";
import { deriveClientKey } from "../../server/shared/passwords.js";
import { base32Decode, stepAt, totpAt } from "../../server/shared/totp.js";
import { createTestD1 } from "./d1.js";

export const SITE = "https://site.test";
export const CONTENT = "https://content.test";
export const BOOT = "bootstrap-invite-for-tests-0123456789";

export function makeEnv() {
  const DB = createTestD1();
  const siteEnv: SiteEnv = { DB, AUTH_SECRET: "test-secret-".padEnd(48, "x"), CONTENT_ORIGIN: CONTENT, BOOTSTRAP_INVITE: BOOT };
  const contentEnv: ContentEnv = { DB, AUTH_SECRET: siteEnv.AUTH_SECRET, SITE_ORIGIN: SITE };
  return { DB, siteEnv, contentEnv };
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

export const fetchContent = (env: Env, url: string) => content.fetch(new Request(url), env.contentEnv);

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
  if (res.status !== 303) throw new Error(`join failed: ${res.status} ${await res.text()}`);
  return { cookie: cookieFrom(res), secret };
}

export async function login(env: Env, username: string, password: string, ip?: string) {
  return call(env, "POST", "/login", { form: { username, key: await key(username, password) }, ip });
}

export async function inviteLink(env: Env, adminCookie: string, note = "friend"): Promise<string> {
  const html = await (await call(env, "POST", "/admin/invites", { cookie: adminCookie, form: { note, days: "7" } })).text();
  const m = /\/join\/([A-Za-z0-9_-]+)<\/code>/.exec(html);
  if (!m) throw new Error("no invite link on page");
  return m[1];
}
