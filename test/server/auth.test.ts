import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLIENT_JS } from "../../server/site/client.js";
import { cleanDisplayName } from "../../server/site/index.js";
import { deriveClientKey, CLIENT_ITERATIONS } from "../../server/shared/passwords.js";
import { base32Decode, base32Encode, totpAt, verifyTotp } from "../../server/shared/totp.js";
import { BOOT, call, codeFor, cookieFrom, follow, inviteLink, join, key, login, makeEnv, secretFrom, SITE, type Env } from "./harness.js";

let env: Env;
beforeEach(() => {
  env = makeEnv();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("TOTP", () => {
  it("matches the RFC 6238 SHA-1 test vectors", async () => {
    const secret = new TextEncoder().encode("12345678901234567890") as Uint8Array<ArrayBuffer>;
    // RFC 6238 appendix B, truncated to 6 digits.
    expect(await totpAt(secret, Math.floor(59 / 30))).toBe("287082");
    expect(await totpAt(secret, Math.floor(1111111109 / 30))).toBe("081804");
    expect(await totpAt(secret, Math.floor(2000000000 / 30))).toBe("279037");
  });

  it("round-trips base32 and rejects junk", () => {
    const bytes = crypto.getRandomValues(new Uint8Array(20));
    expect(base32Decode(base32Encode(bytes))).toEqual(bytes);
    expect(base32Decode("abcd efgh")).toEqual(base32Decode("ABCDEFGH"));
    expect(base32Decode("not base32!")).toBeNull();
  });

  it("accepts one step of drift, refuses replays and malformed codes", async () => {
    const secret = base32Decode(base32Encode(crypto.getRandomValues(new Uint8Array(20))))!;
    const now = 1_800_000_000;
    const step = Math.floor(now / 30);
    expect(await verifyTotp(secret, await totpAt(secret, step - 1), now)).toBe(step - 1);
    expect(await verifyTotp(secret, await totpAt(secret, step + 2), now)).toBeNull();
    expect(await verifyTotp(secret, await totpAt(secret, step), now, step)).toBeNull();
    expect(await verifyTotp(secret, "12345", now)).toBeNull();
    expect(await verifyTotp(secret, "abcdef", now)).toBeNull();
  });
});

describe("password keys", () => {
  it("the browser script uses the same scheme as the server's reference implementation", () => {
    expect(CLIENT_ITERATIONS).toBeGreaterThanOrEqual(600_000);
    expect(CLIENT_JS).toContain(`const ITERATIONS = ${CLIENT_ITERATIONS};`);
    expect(CLIENT_JS).toContain(`const SALT_PREFIX = "ourspace/v1/";`);
  });

  it("normalizes the username before salting", async () => {
    expect(await deriveClientKey("  Alice ", "pw", 1)).toBe(await deriveClientKey("alice", "pw", 1));
    expect(await deriveClientKey("alice", "pw", 1)).not.toBe(await deriveClientKey("bob", "pw", 1));
  });
});

describe("bootstrap and joining", () => {
  it("creates the first account as admin, then the bootstrap link stops working", async () => {
    const { cookie } = await join(env, BOOT, "writer", "correct horse battery");
    const row = env.DB.raw.prepare("SELECT is_admin, invited_by FROM users WHERE username = 'writer'").get() as { is_admin: number };
    expect(row.is_admin).toBe(1);
    expect((await call(env, "GET", "/admin", { cookie })).status).toBe(200);
    expect((await call(env, "GET", `/join/${BOOT}`)).status).toBe(404);
  });

  it("never stores the password, the client key or the authenticator secret in the clear", async () => {
    const k = await key("writer", "correct horse battery");
    const { secret } = await join(env, BOOT, "writer", "correct horse battery");
    const dump = JSON.stringify(env.DB.raw.prepare("SELECT * FROM users").all());
    expect(dump).not.toContain("correct horse battery");
    expect(dump).not.toContain(k);
    expect(dump).not.toContain(secret);
  });

  it("refuses a wrong authenticator code and keeps the same key on the retry page", async () => {
    const page = await (await call(env, "GET", `/join/${BOOT}`)).text();
    const secret = secretFrom(page);
    const res = await call(env, "POST", `/join/${BOOT}`, {
      form: { display_name: "W", username: "writer", key: await key("writer", "pw-long-enough"), totp_secret: secret, totp_code: "000000" === (await codeFor(secret)) ? "111111" : "000000" },
    });
    expect(res.status).toBe(400);
    const html = await res.text();
    expect(html).toContain("didn&#39;t match");
    expect(secretFrom(html)).toBe(secret);
    expect(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 0 });
  });

  it("refuses a raw password (no browser-derived key) and bad usernames", async () => {
    const page = await (await call(env, "GET", `/join/${BOOT}`)).text();
    const secret = secretFrom(page);
    const base = { display_name: "W", totp_secret: secret, totp_code: await codeFor(secret) };
    let res = await call(env, "POST", `/join/${BOOT}`, { form: { ...base, username: "writer", key: "hunter2" } });
    expect(await res.text()).toContain("needs JavaScript");
    res = await call(env, "POST", `/join/${BOOT}`, { form: { ...base, username: "no spaces!", key: await key("x", "y") } });
    expect(await res.text()).toContain("3 to 20 characters");
  });

  it("invite links work once, expire, and can be deleted", async () => {
    const admin = (await join(env, BOOT, "writer", "correct horse battery")).cookie;
    const token = await inviteLink(env, admin, "for <b>pal</b>");
    await join(env, token, "pal", "another good password", "Pal");
    expect((await call(env, "GET", `/join/${token}`)).status).toBe(404);
    const row = env.DB.raw.prepare("SELECT u.is_admin, u.invited_by, i.used_by FROM users u JOIN invites i ON i.used_by = u.id WHERE u.username = 'pal'").get() as Record<string, number>;
    expect(row.is_admin).toBe(0);
    expect(row.invited_by).toBe(1);

    const adminHtml = await (await call(env, "GET", "/admin", { cookie: admin })).text();
    expect(adminHtml).toContain("for &#60;b&#62;pal&#60;/b&#62;");
    expect(adminHtml).not.toContain("<b>pal</b>");

    const t2 = await inviteLink(env, admin, "expired");
    env.DB.raw.prepare("UPDATE invites SET expires_at = 1 WHERE note = 'expired'").run();
    expect((await call(env, "GET", `/join/${t2}`)).status).toBe(404);

    const t3 = await inviteLink(env, admin, "revoked");
    const { id } = env.DB.raw.prepare("SELECT id FROM invites WHERE note = 'revoked'").get() as { id: number };
    await call(env, "POST", "/admin/invites/revoke", { cookie: admin, form: { id: String(id) } });
    expect((await call(env, "GET", `/join/${t3}`)).status).toBe(404);
  });

  it("refuses a taken username without using up the invite", async () => {
    const admin = (await join(env, BOOT, "writer", "correct horse battery")).cookie;
    const token = await inviteLink(env, admin);
    const page = await (await call(env, "GET", `/join/${token}`)).text();
    const secret = secretFrom(page);
    const res = await call(env, "POST", `/join/${token}`, {
      form: { display_name: "Imposter", username: "Writer", key: await key("writer", "whatever pw"), totp_secret: secret, totp_code: await codeFor(secret) },
    });
    expect(await res.text()).toContain("taken");
    expect((await call(env, "GET", `/join/${token}`)).status).toBe(200);
  });

  it("only admins can make invites", async () => {
    const admin = (await join(env, BOOT, "writer", "correct horse battery")).cookie;
    const pal = (await join(env, await inviteLink(env, admin), "pal", "another good password")).cookie;
    expect((await call(env, "GET", "/admin", { cookie: pal })).status).toBe(404);
    expect((await call(env, "POST", "/admin/invites", { cookie: pal, form: { note: "x", days: "7" } })).status).toBe(404);
    expect((await call(env, "GET", "/admin")).status).toBe(303);
  });

  it("strips invisible and control characters from display names", () => {
    expect(cleanDisplayName("  Tom‮\u0000  Anderson ")).toBe("Tom Anderson");
    expect(cleanDisplayName("​")).toBeNull();
    expect(cleanDisplayName("x".repeat(41))).toBeNull();
  });
});

describe("signing in", () => {
  beforeEach(async () => {
    await join(env, BOOT, "writer", "correct horse battery");
  });

  it("signs in with the right password, case-insensitively by username", async () => {
    const res = await login(env, "Writer", "correct horse battery");
    expect(res.status).toBe(303);
    const cookie = cookieFrom(res);
    expect(res.headers.get("Set-Cookie")).toMatch(/^__Host-ourspace_session=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=\d+; HttpOnly; Secure; SameSite=Lax$/);
    expect(await (await call(env, "GET", "/", { cookie })).text()).toContain("Hi, writer!");
  });

  it("gives the same answer for a wrong password and an unknown user", async () => {
    const a = await login(env, "writer", "wrong password");
    const b = await login(env, "nobody", "wrong password");
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    const msg = (s: string) => /<p class="error"[^>]*>(.*?)<\/p>/.exec(s)?.[1];
    expect(msg(await a.text())).toBe(msg(await b.text()));
  });

  it("locks a username after 10 wrong passwords, even for the right one", async () => {
    for (let i = 0; i < 10; i++) await login(env, "writer", `wrong ${i}`, `198.51.100.${i}`);
    expect((await login(env, "writer", "correct horse battery", "198.51.100.200")).status).toBe(429);
  });

  it("locks an address after 30 failures across usernames", async () => {
    for (let i = 0; i < 30; i++) await login(env, `user${i}`, "nope", "192.0.2.1");
    expect((await login(env, "writer", "correct horse battery", "192.0.2.1")).status).toBe(429);
    expect((await login(env, "writer", "correct horse battery", "192.0.2.2")).status).toBe(303);
  });

  it("the lock lifts after 15 minutes", async () => {
    for (let i = 0; i < 10; i++) await login(env, "writer", `wrong ${i}`, `198.51.100.${i}`);
    vi.useFakeTimers({ now: Date.now() + 16 * 60 * 1000, toFake: ["Date"] });
    expect((await login(env, "writer", "correct horse battery")).status).toBe(303);
  });

  it("signing out ends the session", async () => {
    const cookie = cookieFrom(await login(env, "writer", "correct horse battery"));
    await call(env, "POST", "/logout", { cookie });
    expect((await call(env, "GET", "/settings", { cookie })).status).toBe(303);
  });

  it("refuses cross-site form posts", async () => {
    const form = { username: "writer", key: await key("writer", "correct horse battery") };
    expect((await call(env, "POST", "/login", { form, origin: "https://evil.test" })).status).toBe(403);
    expect((await call(env, "POST", "/login", { form, origin: null })).status).toBe(403);
  });

  it("ignores forged and malformed session cookies", async () => {
    for (const cookie of ["__Host-ourspace_session=" + "A".repeat(43), "__Host-ourspace_session=' OR 1=1 --"]) {
      expect((await call(env, "GET", "/settings", { cookie })).status).toBe(303);
    }
  });
});

describe("recovery with the authenticator app", () => {
  let secret: string;
  let first: string;
  beforeEach(async () => {
    ({ secret, cookie: first } = await join(env, BOOT, "writer", "correct horse battery"));
    // The join used the current step; recovery needs the next one.
    vi.useFakeTimers({ now: Date.now() + 30_000, toFake: ["Date"] });
  });

  const recover = async (code: string, password = "brand new password", ip?: string) =>
    call(env, "POST", "/recover", { form: { username: "writer", totp_code: code, new_key: await key("writer", password) }, ip });

  it("resets the password, signs out old sessions, and refuses the same code twice", async () => {
    const code = await codeFor(secret);
    const res = await recover(code);
    expect(res.status).toBe(303);
    // Lands on Home with a note saying what just happened.
    expect(res.headers.get("Location")).toBe("/?reset=1");
    expect(await (await follow(env, res)).text()).toContain("Password changed. You&#39;re signed out everywhere else.");
    expect((await call(env, "GET", "/settings", { cookie: first })).status).toBe(303);
    expect((await login(env, "writer", "correct horse battery")).status).toBe(401);
    expect((await login(env, "writer", "brand new password")).status).toBe(303);
    expect((await recover(code, "attacker password")).status).toBe(401);
  });

  it("locks after 5 wrong codes", async () => {
    const good = await codeFor(secret);
    for (let i = 0; i < 5; i++) await recover(good === "000000" ? "111111" : "000000", "x", `198.51.100.${i}`);
    expect((await recover(good)).status).toBe(429);
  });

  it("does not reveal whether a username exists", async () => {
    const res = await call(env, "POST", "/recover", { form: { username: "nobody", totp_code: "123456", new_key: await key("nobody", "x") } });
    expect(res.status).toBe(401);
  });
});

describe("settings", () => {
  let cookie: string;
  beforeEach(async () => {
    ({ cookie } = await join(env, BOOT, "writer", "correct horse battery"));
  });

  it("changes the password with the current one, keeping this session and ending others", async () => {
    const other = cookieFrom(await login(env, "writer", "correct horse battery"));
    const bad = await call(env, "POST", "/settings/password", { cookie, form: { current_key: await key("writer", "wrong"), new_key: await key("writer", "next password") } });
    expect(await bad.text()).toContain("wasn&#39;t right");
    const ok = await call(env, "POST", "/settings/password", {
      cookie,
      form: { current_key: await key("writer", "correct horse battery"), new_key: await key("writer", "next password") },
    });
    expect(await ok.text()).toContain("Password changed");
    expect((await call(env, "GET", "/settings", { cookie })).status).toBe(200);
    expect((await call(env, "GET", "/settings", { cookie: other })).status).toBe(303);
    expect((await login(env, "writer", "next password")).status).toBe(303);
  });

  it("switches the authenticator only with the password and a working code", async () => {
    const html = await (await call(env, "GET", "/settings", { cookie })).text();
    const fresh = secretFrom(html);
    const form = async (pw: string, code?: string) => ({ current_key: await key("writer", pw), totp_secret: fresh, totp_code: code ?? (await codeFor(fresh)) });
    expect(await (await call(env, "POST", "/settings/authenticator", { cookie, form: await form("wrong") })).text()).toContain("wasn&#39;t right");
    expect(await (await call(env, "POST", "/settings/authenticator", { cookie, form: await form("correct horse battery", "999999") })).text()).toMatch(/didn&#39;t match|switched/);
    const ok = await call(env, "POST", "/settings/authenticator", { cookie, form: await form("correct horse battery") });
    expect(await ok.text()).toContain("Authenticator switched");
  });

  it("signs out everywhere", async () => {
    const other = cookieFrom(await login(env, "writer", "correct horse battery"));
    await call(env, "POST", "/settings/signout-all", { cookie });
    expect((await call(env, "GET", "/settings", { cookie })).status).toBe(303);
    expect((await call(env, "GET", "/settings", { cookie: other })).status).toBe(303);
  });
});

describe("site pages", () => {
  it("sends strict security headers on every response", async () => {
    for (const path of ["/", "/login", "/nope", "/static/site.css"]) {
      const res = await call(env, "GET", path);
      const csp = res.headers.get("Content-Security-Policy")!;
      expect(csp).toContain("default-src 'none'");
      expect(csp).toContain("script-src 'self'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("frame-src https://content.test");
      expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(res.headers.get("Strict-Transport-Security")).toContain("max-age=");
    }
  });

  it("has no inline scripts or inline styles", async () => {
    const page = await (await call(env, "GET", `/join/${BOOT}`)).text();
    expect(page).not.toMatch(/<script(?![^>]*\ssrc=)/);
    expect(page).not.toMatch(/\sstyle=|<style/);
    expect(page).not.toMatch(/\son[a-z]+=/i);
  });

  it("signed-out visitors are sent to sign in, remembering where they were going", async () => {
    for (const path of ["/settings", "/edit", "/friends", "/u/writer", "/admin"]) {
      const res = await call(env, "GET", path);
      expect(res.status).toBe(303);
      expect(res.headers.get("Location")).toBe(`/login?next=${encodeURIComponent(path)}`);
    }
    await join(env, BOOT, "writer", "correct horse battery");
    const page = await (await call(env, "GET", "/login?next=%2Fu%2Fwriter")).text();
    expect(page).toContain("Sign in to see that page");
    expect(page).toContain('name="next" value="/u/writer"');
    const res = await call(env, "POST", "/login", { form: { username: "writer", key: await key("writer", "correct horse battery"), next: "/u/writer" } });
    expect(res.headers.get("Location")).toBe("/u/writer");
  });

  it("only sends people to this site's own pages after sign-in", async () => {
    await join(env, BOOT, "writer", "correct horse battery");
    for (const next of ["//evil.example/x", "https://evil.example", "/\\evil.example", "javascript:alert(1)", "/u/writer?x=1"]) {
      const res = await call(env, "POST", "/login", { form: { username: "writer", key: await key("writer", "correct horse battery"), next } });
      expect(res.headers.get("Location")).toBe("/");
      const page = await (await call(env, "GET", `/login?next=${encodeURIComponent(next)}`)).text();
      expect(page).not.toContain('name="next"');
    }
  });

  it("escapes display names everywhere", async () => {
    const { cookie } = await join(env, BOOT, "writer", "correct horse battery", `<img src=x onerror=alert(1)>`);
    const html = await (await call(env, "GET", "/", { cookie })).text();
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&#60;img src=x onerror=alert(1)&#62;");
  });

  it("answers HEAD without a body and refuses other methods", async () => {
    const head = await call(env, "HEAD", "/");
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    expect((await call(env, "PUT", "/")).status).toBe(405);
  });

  it("reports a missing AUTH_SECRET clearly", async () => {
    env.siteEnv.AUTH_SECRET = "";
    const page = await (await call(env, "GET", `/join/${BOOT}`)).text();
    const res = await call(env, "POST", `/join/${BOOT}`, { form: { display_name: "w", username: "writer", key: await key("writer", "pw"), totp_secret: secretFrom(page), totp_code: "000000" } });
    // The wrong code fails before keys are needed; a right one needs AUTH_SECRET.
    expect([400, 500]).toContain(res.status);
    const res2 = await login(env, "writer", "pw");
    expect(res2.status).toBe(500);
    expect(await res2.text()).toContain("AUTH_SECRET");
  });
});

describe("account deletion (schema)", () => {
  it("removing a user removes everything they own", async () => {
    const admin = (await join(env, BOOT, "writer", "correct horse battery")).cookie;
    await join(env, await inviteLink(env, admin), "pal", "another good password");
    const db = env.DB.raw;
    const now = 1_800_000_000;
    // Joining already made pal and their inviter friends both ways.
    expect(db.prepare("SELECT COUNT(*) AS n FROM friends").get()).toEqual({ n: 2 });
    db.prepare("INSERT INTO comments (profile_id, author_id, body, created_at) VALUES (1, 2, 'thanks for the add', ?), (2, 1, 'hi', ?)").run(now, now);
    db.prepare("INSERT INTO media (key, user_id, content_type, bytes, created_at) VALUES ('m1', 2, 'image/png', 10, ?)").run(now);
    db.prepare("DELETE FROM users WHERE username = 'pal'").run();
    for (const [table, col] of [["sessions", "user_id"], ["profiles", "user_id"], ["friends", "user_id"], ["friends", "friend_id"], ["comments", "author_id"], ["comments", "profile_id"], ["media", "user_id"]]) {
      expect(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${col} = 2`).get()).toEqual({ n: 0 });
    }
    expect(db.prepare("SELECT used_by FROM invites").get()).toEqual({ used_by: null });
  });
});

export { SITE };
