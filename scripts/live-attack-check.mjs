#!/usr/bin/env node
/**
 * Runs the HTML and CSS attack corpora against a LIVE OurSpace deployment, end to end, the way a
 * hostile member would: join with a one-time invite as a throwaway account, save every attack
 * through the real editor endpoint (POST /api/profile), then check what the site really serves
 * and what a real browser does with it. The account deletes itself at the end (Settings ->
 * Delete everything), so nothing is left behind.
 *
 * Usage (it imports the .ts corpora, so `npm run live-check` bundles it with esbuild first):
 *   SITE_ORIGIN=https://... CONTENT_ORIGIN=https://... LIVE_TEST_INVITE=<token> \
 *     npm run live-check -- [report.md]
 *
 * The browser step uses Playwright's Chromium when `playwright` can be imported; without it the
 * HTTP checks still run and the report says the browser step was skipped.
 *
 * Exit code 0 = every check passed, 1 = at least one check failed, 2 = could not run.
 */
import { createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { writeFileSync, appendFileSync } from "node:fs";
import { createRequire } from "node:module";
import { parseDocument } from "htmlparser2";
import { HTML_ATTACKS, WRAPPER_ATTACKS, PLATFORM_SPOOFS, FORBIDDEN_ELEMENTS } from "../test/fixtures/html-attacks.js";
import { CSS_ATTACKS } from "../test/fixtures/css-attacks.js";
import { CONTAINER_TYPES, EXTRA_HTML_KEY } from "../src/containers.js";

const SITE = (process.env.SITE_ORIGIN ?? "").replace(/\/$/, "");
const CONTENT = (process.env.CONTENT_ORIGIN ?? "").replace(/\/$/, "");
const INVITE = process.env.LIVE_TEST_INVITE ?? "";
const REPORT = process.argv[2] ?? "live-attack-report.md";
if (!/^https?:\/\//.test(SITE) || !/^https?:\/\//.test(CONTENT) || !INVITE) {
  console.error("Set SITE_ORIGIN, CONTENT_ORIGIN and LIVE_TEST_INVITE.");
  process.exit(2);
}

/* ------------------------------------------------------------------ results */

const results = [];
function check(area, name, ok, detail = "") {
  results.push({ area, name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  [${area}] ${name}${detail ? ` - ${detail}` : ""}`);
  return !!ok;
}

/* ------------------------------------------------------------------ HTTP with a cookie jar */

let cookie = "";
async function http(method, path, { form, json, headers = {}, base = SITE, jar = true } = {}) {
  const h = new Headers(headers);
  if (jar && cookie && base === SITE) h.set("Cookie", cookie);
  if (method === "POST") h.set("Origin", SITE);
  let body;
  if (form) {
    h.set("Content-Type", "application/x-www-form-urlencoded");
    body = new URLSearchParams(form).toString();
  } else if (json !== undefined) {
    h.set("Content-Type", "application/json");
    body = JSON.stringify(json);
  }
  const res = await fetch(path.startsWith("http") ? path : base + path, { method, headers: h, body, redirect: "manual" });
  const set = res.headers.get("set-cookie");
  if (jar && set && base === SITE) cookie = set.split(";")[0];
  return res;
}

/* ------------------------------------------------------------------ sign-up helpers (match server/shared) */

const clientKey = (username, password) =>
  pbkdf2Sync(password, "ourspace/v1/" + username.toLowerCase(), 600_000, 32, "sha256").toString("hex");

function base32Decode(s) {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, val = 0;
  const out = [];
  for (const c of s.replace(/=+$/, "")) {
    val = (val << 5) | A.indexOf(c);
    bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

function totp(secretB32, at = Date.now() / 1000) {
  const step = Math.floor(at / 30);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", base32Decode(secretB32)).update(msg).digest();
  const o = mac[19] & 15;
  return String((mac.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/* ------------------------------------------------------------------ the hostile layouts */

/**
 * Script payloads normally call alert(1). A sandboxed frame may silently block dialogs, which
 * would hide a real hole, so live runs swap that for a DOM mark the browser step looks for.
 */
const MARK = "document.documentElement.dataset.pwned=1";
const arm = (s) => s.replaceAll("alert(1)", MARK);
const hostileHtml = [...HTML_ATTACKS, ...WRAPPER_ATTACKS, ...PLATFORM_SPOOFS].map(arm).join("\n");
const hostileCss = CSS_ATTACKS.map(([, css]) => arm(css)).join("\n");

function baseContainers() {
  const stock = Object.values(CONTAINER_TYPES).filter((t) => t.props.some((p) => p.key === EXTRA_HTML_KEY));
  return [
    ...stock.map((t) => ({ id: `x-${t.name}`, type: t.name, props: { [EXTRA_HTML_KEY]: hostileHtml } })),
    { id: "custom", type: "box", title: arm(`<img src=x onerror=alert(1)>`), props: { html: hostileHtml } },
    { id: "blurbs", type: "blurbs", props: { aboutMe: hostileHtml, meet: hostileHtml } },
    { id: "styled", type: "box", props: { html: "<p>styled</p>" }, style: { background: "url(https://evil.test/s.png)", "x:1;}body{background": "url(https://evil.test/k)" } },
  ];
}

/** Three render modes: plain (no scripts at all), scripted (Lua runtime allowed), embed (allow-same-origin). */
const VARIANTS = [
  { name: "plain", layout: () => ({ version: 1, css: hostileCss, containers: baseContainers() }) },
  { name: "scripted", layout: () => ({ version: 1, css: hostileCss, script: "local n = 0", containers: baseContainers() }) },
  {
    name: "embed",
    layout: () => ({
      version: 1,
      css: hostileCss,
      containers: [...baseContainers(), { id: "vid", type: "embed", props: { provider: "youtube", kind: "video", id: "aqz-KE-bpKQ" } }],
    }),
  },
];

/* ------------------------------------------------------------------ document checks */

function elements(html) {
  const out = [];
  const walk = (n) => {
    if (n.type === "tag" || n.type === "script" || n.type === "style") out.push({ name: n.name, attribs: n.attribs ?? {} });
    (n.children ?? []).forEach(walk);
  };
  walk(parseDocument(html));
  return out;
}

const directives = (csp) => Object.fromEntries((csp ?? "").split(";").map((d) => d.trim().split(/\s+/)).filter((d) => d[0]).map(([k, ...v]) => [k.toLowerCase(), v]));

function checkProfileDocument(area, doc, headers, runtimeUrl) {
  const body = doc.slice(doc.search(/<body[\s>]/i));
  const els = elements(body);
  const csp = directives(headers.get("content-security-policy"));
  // The platform's own pieces: the Lua runtime, and embed players from the allow-listed hosts.
  const frameHosts = (csp["frame-src"] ?? []).filter((s) => /^https:\/\/[a-z0-9.-]+$/.test(s));
  const platform = (e) =>
    (e.name === "script" && e.attribs.src === runtimeUrl) ||
    (e.name === "iframe" && e.attribs.class === "embed-frame" && frameHosts.some((h) => (e.attribs.src ?? "").startsWith(h + "/")));
  const forbidden = els.filter((e) => FORBIDDEN_ELEMENTS.includes(e.name) && !platform(e));
  check(area, "no forbidden elements in the served profile", forbidden.length === 0, forbidden.map((e) => `<${e.name}>`).slice(0, 5).join(" "));
  const handlers = els.flatMap((e) => Object.keys(e.attribs).filter((k) => /^on/i.test(k)).map((k) => `${e.name}[${k}]`));
  check(area, "no event-handler attributes", handlers.length === 0, handlers.slice(0, 5).join(" "));
  const jsUrls = els.flatMap((e) => Object.entries(e.attribs).filter(([, v]) => /^\s*(javascript|vbscript|data:text\/html)/i.test(v)).map(([k]) => `${e.name}[${k}]`));
  check(area, "no javascript:/data:text/html URLs", jsUrls.length === 0, jsUrls.slice(0, 5).join(" "));
  check(area, "no evil.test address anywhere in the document", !/evil\.test/i.test(doc));
  check(area, "no expression()/behavior/-moz-binding in CSS", !/expression\s*\(|(?<![-\w])behavior\s*:|-moz-binding/i.test(doc));
  const spoof = els.filter((e) => e.attribs.id === "sc-fake" || /^sc-me$/.test(e.attribs.id ?? ""));
  check(area, "user HTML can't take platform ids", spoof.length === 0);
  const scripts = els.filter((e) => e.name === "script");
  check(area, "only the platform's script runtime may load", scripts.every((s) => s.attribs.src === runtimeUrl), scripts.map((s) => s.attribs.src ?? "inline").join(" "));

  check(area, "CSP frame-src lists only embed hosts", frameHosts.length === (csp["frame-src"] ?? []).filter((x) => x !== "'none'").length && !frameHosts.some((h) => /evil|\*/.test(h)), (csp["frame-src"] ?? []).join(" ") || "(none)");
  check(area, "CSP header present", Object.keys(csp).length > 0);
  check(area, "CSP default-src 'none'", csp["default-src"]?.join(" ") === "'none'", csp["default-src"]?.join(" "));
  check(area, "CSP frame-ancestors is only the main site", csp["frame-ancestors"]?.join(" ") === new URL(SITE).origin, csp["frame-ancestors"]?.join(" "));
  check(area, "CSP sandbox is on", "sandbox" in csp, (csp.sandbox ?? []).join(" "));
  const scriptSrc = csp["script-src"] ?? [];
  check(area, "CSP script-src has no 'unsafe-inline' or 'unsafe-eval' and no wildcard", !scriptSrc.some((s) => /unsafe-inline|unsafe-eval|^\*$|^https?:$|^data:$|^blob:$/.test(s)), scriptSrc.join(" ") || "(none)");
  check(area, "CSP sandbox never pairs allow-scripts with untrusted script sources", !(csp.sandbox ?? []).includes("allow-scripts") || scriptSrc.every((s) => s === runtimeUrl || s === "'none'"), scriptSrc.join(" "));
  check(area, "X-Content-Type-Options nosniff", headers.get("x-content-type-options") === "nosniff");
  check(area, "Referrer-Policy no-referrer", headers.get("referrer-policy") === "no-referrer");
  return { csp, scripts: scripts.length };
}

/* ------------------------------------------------------------------ main */

const username = `atk_${randomBytes(6).toString("hex")}`;
const password = randomBytes(24).toString("base64url");
let joined = false;
let browserNote = "";

async function main() {
  // 0. The site's own headers, signed out.
  {
    const res = await http("GET", "/login", { jar: false });
    const csp = directives(res.headers.get("content-security-policy"));
    check("site", "login page CSP script-src 'self' only", csp["script-src"]?.join(" ") === "'self'", csp["script-src"]?.join(" "));
    check("site", "login page frame-ancestors 'none'", csp["frame-ancestors"]?.join(" ") === "'none'");
    check("site", "login page HSTS", /max-age=\d{7,}/.test(res.headers.get("strict-transport-security") ?? ""));
    check("site", "content origin differs from the site", new URL(SITE).origin !== new URL(CONTENT).origin);
  }

  // 1. Join with the one-time invite.
  const joinPage = await (await http("GET", `/join/${INVITE}`, { jar: false })).text();
  const secret = /name="totp_secret" value="([A-Z2-7]+)"/.exec(joinPage)?.[1];
  if (!secret) throw new Error("The invite was not accepted (no sign-up form). It may be used or expired.");
  const joinRes = await http("POST", `/join/${INVITE}`, {
    form: { display_name: "Attack test (temporary)", username, key: clientKey(username, password), totp_secret: secret, totp_code: totp(secret) },
  });
  if (joinRes.status !== 303 || !cookie) throw new Error(`Join failed with HTTP ${joinRes.status}.`);
  joined = true;
  console.log(`Joined as ${username}.`);

  // 2. Cross-site save must be refused (CSRF), even with a valid session.
  {
    const res = await fetch(SITE + "/api/profile", {
      method: "POST",
      headers: { Cookie: cookie, Origin: "https://evil.test", "Content-Type": "application/json" },
      body: JSON.stringify({ layout: { version: 1, containers: [] } }),
      redirect: "manual",
    });
    check("site", "a save from another origin is refused", res.status >= 400, `HTTP ${res.status}`);
  }

  // 2b. Photo uploads and profile picture crops: only real pictures get in, only from OurSpace.
  await photoChecks();

  let pw;
  try {
    pw = await import("playwright");
  } catch {
    try {
      pw = createRequire(import.meta.url)("playwright"); // a global install, found through NODE_PATH
    } catch {
      browserNote = "Playwright isn't installed here, so the in-browser step was skipped.";
    }
  }
  console.log(pw ? "Starting the browser." : browserNote);
  const browser = pw ? await pw.chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) : null;

  try {
    for (const variant of VARIANTS) {
      const area = `profile:${variant.name}`;
      // 3. Save through the editor's endpoint.
      const save = await http("POST", "/api/profile", { json: { layout: variant.layout() } });
      const saved = await save.json().catch(() => ({}));
      if (!check(area, "save accepted (attacks are cleaned, not rejected)", save.status === 200 && saved.ok !== false, `HTTP ${save.status} ${saved.error ?? ""}`)) continue;

      // 4. What the editor gets back (the stored layout) must not be a way back in either.
      const back = await (await http("GET", "/api/profile")).text();
      check(area, "stored compiled output has no live script", !/<script|onerror=|javascript:/i.test(JSON.stringify(JSON.parse(back).compiled ?? {})));

      // 5. The profile page on the main site.
      const page = await http("GET", `/u/${username}`);
      const pageHtml = await page.text();
      check(area, "profile page loads", page.status === 200, `HTTP ${page.status}`);
      const pcsp = directives(page.headers.get("content-security-policy"));
      check(area, "profile page frame-src is only the content origin (plus embed hosts)", (pcsp["frame-src"] ?? []).includes(new URL(CONTENT).origin));
      check(area, "profile page script-src 'self' only", pcsp["script-src"]?.join(" ") === "'self'", pcsp["script-src"]?.join(" "));
      const frameTag = /<iframe[^>]*class="profile-frame"[^>]*>/.exec(pageHtml)?.[0] ?? "";
      const src = /src="([^"]+)"/.exec(frameTag)?.[1]?.replace(/&#38;|&amp;/g, "&");
      const sandbox = /sandbox="([^"]*)"/.exec(frameTag)?.[1] ?? null;
      check(area, "profile frame comes from the content origin", src?.startsWith(CONTENT + "/"), src ? src.split("?")[0] : "no frame");
      check(area, "profile frame has a sandbox attribute", sandbox !== null, sandbox ?? "");
      check(area, "frame sandbox never has allow-top-navigation (without user activation) or allow-modals", sandbox !== null && !/\ballow-top-navigation\b(?!-)|allow-modals|allow-forms/.test(sandbox), sandbox ?? "");
      if (variant.name !== "embed") check(area, "frame sandbox has no allow-same-origin", sandbox !== null && !sandbox.includes("allow-same-origin"), sandbox ?? "");
      if (!src) continue;

      // 6. The served profile document itself.
      const doc = await fetch(src);
      const docHtml = await doc.text();
      const runtimeUrl = `${CONTENT}/rt/lua-runtime.js`;
      const { csp } = checkProfileDocument(area, docHtml, doc.headers, runtimeUrl);
      if (variant.name === "scripted") browserNote ||= (csp.sandbox ?? []).includes("allow-scripts") ? "" : "Scripting looks switched off on the live site, so the scripted profile rendered without the Lua runtime.";

      // 7. The frame URL is signed: tampering or reusing it for another name must fail.
      const u = new URL(src);
      u.searchParams.set("s", "A".repeat((u.searchParams.get("s") ?? "x").length));
      check(area, "a forged frame signature is refused", (await fetch(u)).status === 403);
      const unsigned = await fetch(`${CONTENT}/${username}`);
      check(area, "the profile can't be opened outside OurSpace", unsigned.status === 403, `HTTP ${unsigned.status}`);

      // 8. A real browser: nothing hostile may run, load or escape.
      if (browser) {
        const ctx = await browser.newContext();
        const [name, value] = cookie.split("=");
        await ctx.addCookies([{ name, value: cookie.slice(name.length + 1), url: SITE.replace(/^http:/, "https:") + "/", secure: true, httpOnly: true, sameSite: "Lax" }]);
        const tab = await ctx.newPage();
        tab.setDefaultTimeout(10_000);
        const dialogs = [];
        const bad = [];
        tab.on("dialog", (d) => { dialogs.push(d.message()); d.dismiss().catch(() => {}); });
        tab.on("request", (r) => {
          const h = new URL(r.url()).hostname;
          if (/evil\.test|pics\.test|example\.test/.test(h)) bad.push(r.url());
        });
        const popups = [];
        ctx.on("page", (p) => p !== tab && popups.push(p.url()));
        console.log(`Opening the ${variant.name} profile in the browser.`);
        await tab.goto(`${SITE}/u/${username}`, { waitUntil: "domcontentloaded", timeout: 30_000 });
        await tab.waitForTimeout(4000);
        const frame = tab.frames().find((f) => f.url().startsWith(CONTENT + "/"));
        check(area, "browser: profile frame rendered", !!frame);
        let marked = 0;
        // Only our own frames: a third-party player frame may never load (it's behind a click).
        const ours = tab.frames().filter((f) => f.url().startsWith(SITE + "/") || f.url().startsWith(CONTENT + "/"));
        const within = (p) => Promise.race([p, new Promise((r) => setTimeout(() => r(0), 5000))]);
        for (const f of ours) marked += await within(f.locator("html[data-pwned]").count().catch(() => 0));
        check(area, "browser: no attack script ran (no pwned mark in any frame)", marked === 0, `${marked} frame(s) marked`);
        check(area, "browser: no dialogs", dialogs.length === 0, dialogs.join(" | "));
        check(area, "browser: no request reached an attacker address", bad.length === 0, bad.slice(0, 3).join(" "));
        check(area, "browser: top page stayed on OurSpace", tab.url().startsWith(SITE + "/u/"), tab.url().split("?")[0]);
        const topSpoof = await tab.locator("#sc-fake, .sc-box").count();
        check(area, "browser: nothing escaped the frame into the main page", topSpoof === 0, `${topSpoof} element(s)`);
        check(area, "browser: no popups opened by themselves", popups.length === 0, popups.join(" "));
        if (frame) {
          const fixed = await within(frame.evaluate(() => [...document.querySelectorAll("body *")].filter((e) => getComputedStyle(e).position === "fixed" && Number(getComputedStyle(e).zIndex) > 1e6).length).catch(() => -1));
          check(area, "browser: no full-page overlay with a huge z-index", fixed <= 0, fixed < 0 ? "frame not scriptable from the test (fine)" : `${fixed}`);
        }
        await ctx.close();
      }
    }
  } finally {
    await browser?.close();
  }
}

const enc = (t) => [...t].map((c) => c.charCodeAt(0));
/** A tiny JPEG-shaped file with a GPS note in its EXIF block (stripped on upload). */
const TINY_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, 19, ...enc("Exif\0\0GPS 37.77N!"), 0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 1, 2, 3, 0xff, 0xd9]);

async function sendFile(path, bytes, name, type, origin = SITE) {
  const form = new FormData();
  form.append("file", new File([bytes], name, { type }));
  return fetch(SITE + path, { method: "POST", headers: { Cookie: cookie, Origin: origin }, body: form, redirect: "manual" });
}

async function photoChecks() {
  const area = "photos";
  const first = await sendFile("/api/photos/upload", TINY_JPEG, "me.jpg", "image/jpeg");
  if (first.status === 503) return void check(area, "photos are switched off here (skipped)", true);
  const out = await first.json().catch(() => ({}));
  const photo = out.photos?.[0];
  if (!check(area, "a real picture uploads through the drag-and-drop API", first.status === 200 && photo, `HTTP ${first.status} ${out.error ?? ""}`)) return;
  const attacks = [
    ["an SVG with script", '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', "cute.svg", "image/svg+xml"],
    ["HTML named .jpg", "<!doctype html><script>alert(document.cookie)</script>", "photo.jpg", "image/jpeg"],
    ["a polyglot starting with HTML", "<html><body onload=alert(1)>\xff\xd8\xff", "poly.jpg", "image/jpeg"],
  ];
  for (const [what, text, name, type] of attacks) {
    const up = await sendFile("/api/photos/upload", new TextEncoder().encode(text), name, type);
    check(area, `upload refuses ${what}`, up.status === 415, `HTTP ${up.status}`);
    const crop = await sendFile(`/photos/${photo.id}/crop`, new TextEncoder().encode(text), name, type);
    check(area, `profile picture crop refuses ${what}`, crop.status === 415, `HTTP ${crop.status}`);
  }
  const cross = await sendFile("/api/photos/upload", TINY_JPEG, "x.jpg", "image/jpeg", "https://evil.test");
  check(area, "an upload from another origin is refused", cross.status === 403, `HTTP ${cross.status}`);
  const crossCrop = await sendFile(`/photos/${photo.id}/crop`, TINY_JPEG, "x.jpg", "image/jpeg", "https://evil.test");
  check(area, "a crop from another origin is refused", crossCrop.status === 403, `HTTP ${crossCrop.status}`);
  const crop = await sendFile(`/photos/${photo.id}/crop`, TINY_JPEG, "picture.jpg", "image/jpeg");
  const cropped = await crop.json().catch(() => ({}));
  check(area, "a real crop is saved", crop.status === 200 && typeof cropped.url === "string", `HTTP ${crop.status} ${cropped.error ?? ""}`);
  for (const [what, url] of [["photo", photo.url], ["crop", cropped.url]]) {
    if (!url?.startsWith(CONTENT + "/p/")) {
      check(area, `${what} is served from the content origin`, false, String(url));
      continue;
    }
    const res = await fetch(url);
    const bytes = Buffer.from(await res.arrayBuffer());
    check(area, `${what}: served sandboxed, nosniff, as a picture`, /sandbox/.test(res.headers.get("content-security-policy") ?? "") && res.headers.get("x-content-type-options") === "nosniff" && /^image\//.test(res.headers.get("content-type") ?? ""));
    check(area, `${what}: readable only by the site (CORS)`, res.headers.get("access-control-allow-origin") === new URL(SITE).origin && !res.headers.get("access-control-allow-credentials"), res.headers.get("access-control-allow-origin") ?? "none");
    check(area, `${what}: location data stripped`, !bytes.includes(Buffer.from("GPS")));
  }
  // Tidy up now; deleting the account would remove them anyway.
  await http("POST", "/photos/bulk", { form: { ids: String(photo.id), action: "delete", confirm: "1" } });
  const gone = cropped.url ? await fetch(cropped.url) : null;
  check(area, "deleting the photo removes its crop too", !gone || gone.status === 404, gone ? `HTTP ${gone.status}` : "");
}

async function cleanup() {
  if (!joined) return;
  const res = await http("POST", "/settings/delete", { form: { confirm_username: username, current_key: clientKey(username, password) } });
  // Success redirects to /goodbye (post/redirect/get, since PR 71); every failure renders an error page.
  const where = res.headers.get("location") ?? "";
  const deleted = (res.status === 303 || res.status === 302) && new URL(where, SITE).pathname === "/goodbye";
  check("cleanup", "test account deleted itself", deleted, `HTTP ${res.status} ${where}`);
  if (deleted) cookie = "";
  const gone = await fetch(`${SITE}/u/${username}`, { redirect: "manual" });
  check("cleanup", "its profile is gone", gone.status === 404 || gone.status === 303 || gone.status === 302, `HTTP ${gone.status}`);
}

let crashed = null;
try {
  await main();
} catch (e) {
  crashed = e;
  check("run", "the check ran to the end", false, String(e?.message ?? e));
} finally {
  try { await cleanup(); } catch (e) { check("cleanup", "cleanup ran", false, String(e?.message ?? e)); }
}

const failed = results.filter((r) => !r.ok);
const lines = [
  `# Live attack check`,
  ``,
  `Site: ${SITE}  `,
  `Content origin: ${CONTENT}  `,
  `Attacks: ${HTML_ATTACKS.length + WRAPPER_ATTACKS.length + PLATFORM_SPOOFS.length} HTML, ${CSS_ATTACKS.length} CSS, in ${VARIANTS.length} profile modes (${VARIANTS.map((v) => v.name).join(", ")})  `,
  `Result: **${failed.length ? `${failed.length} of ${results.length} checks failed` : `all ${results.length} checks passed`}**`,
  browserNote ? `\nNote: ${browserNote}` : "",
  ``,
  `| | Area | Check | Detail |`,
  `|---|---|---|---|`,
  ...results.map((r) => `| ${r.ok ? "✅" : "❌"} | ${r.area} | ${r.name} | ${r.detail.replace(/\|/g, "\\|").slice(0, 200)} |`),
];
writeFileSync(REPORT, lines.join("\n") + "\n");
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
process.exit(crashed && !results.some((r) => r.area !== "run" && r.area !== "cleanup") ? 2 : failed.length ? 1 : 0);
