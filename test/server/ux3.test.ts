/** UX audit pass 2: Home, the authenticator setup on phones, and form posts that redirect. */
import { beforeEach, describe, expect, it } from "vitest";
import { BOOT, call, inviteLink, join, makeEnv, type Env } from "./harness.js";

let env: Env;
let writer: string;
beforeEach(async () => {
  env = makeEnv();
  writer = (await join(env, BOOT, "writer", "correct horse battery", "Writer")).cookie;
});

describe("home", () => {
  it("has a one-click way back to your own profile", async () => {
    const page = await (await call(env, "GET", "/", { cookie: writer })).text();
    expect(page).toContain('<a class="button small" href="/u/writer">My profile</a>');
  });

  it("shows no reset note unless the page came from a reset", async () => {
    expect(await (await call(env, "GET", "/", { cookie: writer })).text()).not.toContain("Password changed");
  });
});

describe("authenticator setup", () => {
  it("marks the key section so phones can open it, and keeps the QR code for computers", async () => {
    const page = await (await call(env, "GET", `/join/${await inviteLink(env, writer)}`)).text();
    expect(page).toContain('<details class="totp-key">');
    expect(page).toContain('<p class="auth-desk">');
    expect(page).toContain('class="qr"');
    expect(page).toContain('class="auth-phone"');
  });
});

describe("account deleted page", () => {
  it("is a plain page anyone can load", async () => {
    const res = await call(env, "GET", "/goodbye");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Account deleted");
  });
});
