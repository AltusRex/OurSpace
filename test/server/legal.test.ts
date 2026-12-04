import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { renderLegalMarkdown } from "../../server/site/legal.js";
import { nowSeconds } from "../../server/shared/d1.js";
import { BOOT, call, join, login, makeEnv, type Env } from "./harness.js";

let env: Env;
beforeEach(() => {
  env = makeEnv();
});

describe("legal pages", () => {
  it("serves the Privacy Policy and Terms to anyone, rendered from docs/", async () => {
    for (const [path, title, phrase] of [
      ["/privacy", "Privacy Policy", "Delete my account"],
      ["/terms", "Terms of Service", "Hustling."],
    ] as const) {
      const res = await call(env, "GET", path);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain(`<title>${title} | OurSpace</title>`);
      expect(html).toContain(phrase);
      expect(html).toMatch(/<h2>[^<]+<\/h2>/);
      expect(html).not.toContain("**");
      expect(html).not.toContain("](");
    }
  });

  it("points links between the documents at the site's own pages", async () => {
    const html = await (await call(env, "GET", "/terms")).text();
    expect(html).toContain('<a href="/privacy">Privacy Policy</a>');
    expect(html).toContain('<a href="/licenses">third-party licenses</a>');
    expect(html).not.toMatch(/href="(?!\/|https:)/);
  });

  it("serves the third-party licenses as plain text", async () => {
    const res = await call(env, "GET", "/licenses");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/plain");
    const text = await res.text();
    for (const name of ["fengari", "css-tree", "sanitize-html", "qrcode-generator"]) expect(text).toContain(`## ${name}`);
  });

  it("links the documents from every page and asks for agreement at sign-up", async () => {
    const home = await (await call(env, "GET", "/")).text();
    expect(home).toContain('<a href="/terms">Terms</a>');
    expect(home).toContain('<a href="/privacy">Privacy</a>');
    const joinPage = await (await call(env, "GET", `/join/${BOOT}`)).text();
    expect(joinPage).toMatch(/By creating an account, you agree to the <a href="\/terms"[^>]*>Terms of Service<\/a> and the <a href="\/privacy"/);
  });

  it("escapes HTML and drops links that aren't https or one of our pages", () => {
    const { title, body } = renderLegalMarkdown(
      "# T <b>\n\nHi <script>alert(1)</script> [x](javascript:alert(1)) [y](http://plain.example) [z](https://ok.example/a?b=1&c=2) **bold**\n\n- one\n- two <img src=x onerror=alert(1)>\n",
    );
    const out = body.value;
    expect(title).toBe("T <b>");
    expect(out).not.toMatch(/<script|<img|<b>|javascript:|http:\/\//);
    expect(out).toContain("&#60;script&#62;");
    expect(out).toContain('<a href="https://ok.example/a?b=1&#38;c=2" rel="noopener noreferrer">z</a>');
    expect(out).toContain("<strong>bold</strong>");
    expect(out).toContain("<ul><li>one</li><li>two");
  });
});

describe("sign-in throttle", () => {
  it("deletes failure rows (which hold IP addresses) once they're a day old", async () => {
    await join(env, BOOT, "admin", "correct horse battery");
    const now = nowSeconds();
    env.DB.raw.exec(`INSERT INTO auth_throttle (key, fails, window_start, locked_until) VALUES
      ('ip:198.51.100.1', 3, ${now - 2 * 86400}, 0),
      ('ip:198.51.100.2', 3, ${now - 600}, 0)`);
    expect((await login(env, "admin", "correct horse battery")).status).toBe(303);
    const left = env.DB.raw.prepare("SELECT key FROM auth_throttle ORDER BY key").all() as { key: string }[];
    expect(left.map((r) => r.key)).toEqual(["ip:198.51.100.2"]);
  });
});

describe("licensing", () => {
  it("lists every runtime dependency in THIRD_PARTY_NOTICES.md", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { dependencies: Record<string, string>; license: string };
    const notices = readFileSync("THIRD_PARTY_NOTICES.md", "utf8");
    for (const dep of Object.keys(pkg.dependencies)) expect(notices).toContain(`## ${dep}\n`);
    expect(pkg.license).toBe("PolyForm-Shield-1.0.0");
    expect(readFileSync("LICENSE.md", "utf8")).toMatch(/^Required Notice: Copyright/);
  });
});
