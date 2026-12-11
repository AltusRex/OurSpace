/**
 * The main OurSpace site Worker: pages, sign-in, invites and the admin page.
 * Profiles themselves are served by the content Worker (server/content) on another origin.
 *
 * Sitemap: /  /login  /recover  /join/:invite  /u/:name  /edit  /friends  /settings  /admin
 */
import { ConfigError, decrypt, deriveKeys, encrypt, sha256Hex, timingSafeEqual, utf8, type Keys } from "../shared/crypto.js";
import { nowSeconds, type D1Database } from "../shared/d1.js";
import { signFrame } from "../shared/frame.js";
import { html, type Html } from "../shared/html.js";
import { clearSessionCookie, clientIp, editorCsp, isSameOrigin, readForm, redirect, siteSecurityHeaders } from "../shared/http.js";
import { EMBED_PROVIDERS, layoutHasScript, profileSandbox } from "../../src/index.js";
import { loadProfileData, type ProfileOwner } from "../shared/profile-data.js";
import * as friends from "./friends.js";
import * as people from "./people.js";
import * as social from "./social.js";
import { MAX_LAYOUT_BYTES, saveProfile, loadBlocklist } from "./profile-api.js";
import { hustleCheck } from "../shared/hustle.js";
import { checkDetails, cleanDisplayName } from "./details.js";
import * as welcome from "./welcome.js";
import { DUMMY_RECORD, hashForStorage, normalizeUsername, parseClientKey, PASSWORD_SCHEME, USERNAME_RE, verifyPassword } from "../shared/passwords.js";
import { clearFailures, isLocked, pruneThrottle, LOGIN_PER_IP, LOGIN_PER_USER, recordFailure, RECOVER_PER_USER } from "../shared/throttle.js";
import { base32Decode, base32Encode, newTotpSecret, totpContext, verifyTotp } from "../shared/totp.js";
import { CLIENT_JS, SITE_CSS } from "./client.js";
import type { SiteEnv } from "./env.js";
import { loadSession, newSession, type SessionUser } from "./session.js";
import * as views from "./views.js";
import * as invites from "./invites.js";
import * as feedback from "./feedback.js";
import { collectEditorDiagnostic, editorDiagnosticsPage, recordServerDiagnostic } from "./editor-diagnostics.js";
import { audienceOf, HOURLY_KEEP_DAYS, recordStats, statDay, statHour, statNames, type StatEvent } from "./stats.js";
import { allowedFrameOrigins, canScript, loadSettings, saveSettings, SCRIPT_SETTINGS, MEDIA_SETTINGS, EMBED_SETTINGS } from "../shared/settings.js";
import * as scores from "./scores.js";
import * as spaces from "./spaces.js";
import * as safety from "./safety.js";
import * as bulletins from "./bulletins.js";
import * as photos from "./photos.js";
import * as audio from "./audio.js";
import { audioUrl } from "../shared/audio.js";
import * as savedBoxes from "./boxes.js";
import * as legal from "./legal.js";
import * as blog from "./blog.js";
import * as birthdays from "./birthdays.js";
import * as privacy from "./privacy.js";
import * as library from "./library.js";
import * as steal from "./steal.js";
import { asset, formError, json, page, requireAdmin, requireInviter, requireUser, safeNext, type Ctx } from "./context.js";
import { robotsTxt, sitemapXml } from "./seo.js";

const EMBED_ORIGINS = Object.values(EMBED_PROVIDERS).map((p) => p.origin);

export type { SiteEnv } from "./env.js";

const NO_JS = "Your browser needs JavaScript turned on to sign in here (it protects your password before sending it).";
const INVITE_INVALID = "This invite link doesn't work. It may have been used already or expired. Ask the person who sent it for a new one.";

export default {
  async fetch(req: Request, env: SiteEnv, exec?: { waitUntil(p: Promise<unknown>): void }): Promise<Response> {
    let res: Response;
    const events: StatEvent[] = [];
    const seen: { user: SessionUser | null } = { user: null };
    try {
      res = await route(req, env, events, exec, seen);
    } catch (err) {
      if (err instanceof ConfigError) {
        console.error(err.message);
        res = new Response("OurSpace isn't configured yet: the AUTH_SECRET secret is missing. See docs/DEPLOY.md.", { status: 500 });
      } else {
        console.error(err);
        res = new Response("Something went wrong on our end. Try again in a minute.", { status: 500 });
      }
      if (env.DB && new URL(req.url).pathname !== "/api/editor-diagnostics") {
        const diagnostic = recordServerDiagnostic(env.DB, nowSeconds(), new URL(req.url).pathname, err).catch(() => {});
        if (exec) exec.waitUntil(diagnostic);
        else await diagnostic;
      }
    }
    const headers = new Headers(res.headers);
    // Handlers may set a stricter or page-specific header (the editor's CSP); keep theirs.
    for (const [k, v] of Object.entries(siteSecurityHeaders(env.CONTENT_ORIGIN))) if (!headers.has(k)) headers.set(k, v);
    const names = statNames(req.method, new URL(req.url).pathname, res.status, events);
    if (names.length && env.DB) {
      const write = recordStats(env.DB, nowSeconds(), names, audienceOf(seen.user, req.headers.get("User-Agent"))).catch((err) => console.error("stats", err));
      if (exec) exec.waitUntil(write);
      else await write;
    }
    return new Response(req.method === "HEAD" ? null : res.body, { status: res.status, headers });
  },
};

async function route(req: Request, env: SiteEnv, events: StatEvent[], exec?: { waitUntil(p: Promise<unknown>): void }, seen?: { user: SessionUser | null }): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  const method = req.method === "HEAD" ? "GET" : req.method;
  // Share previews need absolute links in the page head (the preview image).
  views.setSiteOrigin(url.origin);

  if (method === "GET" && path === "/static/site.css") return asset(SITE_CSS, "text/css; charset=utf-8");
  if (method === "GET" && path === "/static/auth.js") return asset(CLIENT_JS, "text/javascript; charset=utf-8");
  if (method === "GET" && /^\/static\/(editor\.(js|css)|photos\.js)$/.test(path)) {
    if (!env.ASSETS) return new Response("Not built. Run npm run build:editor.", { status: 404 });
    // The editor bundle is rebuilt on every deploy under the same name, so browsers must check
    // for a new copy each time (a cheap 304 when nothing changed) instead of keeping it an hour.
    const res = await env.ASSETS.fetch(new Request(new URL(path, url.origin), { headers: req.headers }));
    const headers = new Headers(res.headers);
    headers.set("Cache-Control", "no-cache");
    return new Response(res.body, { status: res.status, headers });
  }
  if (method === "GET" && path === "/goodbye") return page(views.messagePage(null, "Account deleted", "Your account and everything in it are gone. Thanks for being part of OurSpace."));
  if (method === "GET" && path === "/licenses") return asset(legal.noticesText, "text/plain; charset=utf-8");
  if (method === "GET" && path === "/robots.txt") return asset(robotsTxt(url.origin), "text/plain; charset=utf-8");
  if (method === "GET" && path === "/sitemap.xml") return asset(sitemapXml(url.origin), "application/xml; charset=utf-8");
  if (method === "GET" && (path === "/favicon.svg" || path === "/static/og.jpg")) {
    if (!env.ASSETS) return new Response("Not found", { status: 404 });
    const res = await env.ASSETS.fetch(new Request(new URL(path, url.origin), { headers: req.headers }));
    const headers = new Headers(res.headers);
    headers.set("Cache-Control", "public, max-age=86400");
    return new Response(res.body, { status: res.status, headers });
  }

  if (method !== "GET" && method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD, POST" } });
  if (method === "POST" && !isSameOrigin(req)) return new Response("Cross-site form posts are not allowed.", { status: 403 });

  const now = nowSeconds();
  const db = env.DB;
  let keys: Promise<Keys> | undefined;
  const ctx: Ctx = { req, env, db, url, now, user: await loadSession(db, req, now), keys: () => (keys ??= deriveKeys(env.AUTH_SECRET)), track: (e) => void events.push(e), waitUntil: exec ? p => exec.waitUntil(p) : undefined };
  if (seen) seen.user = ctx.user;

  const join = /^\/join\/([A-Za-z0-9_-]{16,128})$/.exec(path);
  const profile = /^\/u\/([A-Za-z0-9_]{3,20})$/.exec(path);
  const addFriend = /^\/friends\/add\/([A-Za-z0-9_]{3,20})$/.exec(path);
  const friendsOf = /^\/friends\/of\/([A-Za-z0-9_]{3,20})$/.exec(path);
  const convo = /^\/messages\/([A-Za-z0-9_]{3,20})$/.exec(path);
  const comments = /^\/u\/([A-Za-z0-9_]{3,20})\/comments(\/delete|\/approve)?$/.exec(path);
  const userPhotos = /^\/u\/([A-Za-z0-9_]{3,20})\/photos$/.exec(path);
  const photoPath = /^\/photos\/(\d{1,12})(\/edit|\/delete|\/picture|\/crop|\/comments|\/comments\/delete)?$/.exec(path);
  const albumPath = /^\/albums\/(\d{1,12})\/(rename|delete)$/.exec(path);
  const blockPath = /^\/u\/([A-Za-z0-9_]{3,20})\/(block|unblock)$/.exec(path);
  const scorePost = /^\/u\/([a-z0-9_]{3,20})\/scores$/.exec(path);
  const boxDelete = /^\/api\/boxes\/(\d{1,12})\/delete$/.exec(path);
  const audioDelete = /^\/audio\/(\d{1,12})\/delete$/.exec(path);
  const userBlog = /^\/u\/([A-Za-z0-9_]{3,20})\/blog$/.exec(path);
  const stealPath = /^\/u\/([A-Za-z0-9_]{3,20})\/steal(?:\/([a-z][a-z0-9-]{0,31}))?$/.exec(path);
  const sourcePath = /^\/u\/([A-Za-z0-9_]{3,20})\/source$/.exec(path);
  const libraryApi = /^\/api\/library\/(\d{1,12})(\/use|\/delete)?$/.exec(path);
  const libraryDelete = /^\/library\/(\d{1,12})\/delete$/.exec(path);
  const myBoxDelete = /^\/library\/mine\/(\d{1,12})\/delete$/.exec(path);
  const blogPath = /^\/blog\/(\d{1,12})(\/edit|\/delete|\/comments|\/comments\/delete)?$/.exec(path);

  if (method === "GET") {
    if (path === "/") return homeView(ctx);
    if (path === "/login") return ctx.user ? redirect(safeNext(url.searchParams.get("next"))) : page(views.loginPage({ next: safeNext(url.searchParams.get("next")) }));
    if (path === "/recover") return page(views.recoverPage());
    if (path === "/privacy") return page(views.legalPage(ctx.user, legal.privacy));
    if (path === "/terms") return page(views.legalPage(ctx.user, legal.terms));
    if (join) return joinGet(ctx, join[1]);
    if (path === "/settings") return requireUser(ctx, async (u) => page(await settingsHtml(ctx, u, base32Encode(newTotpSecret()))));
    if (path === "/settings/profile") return requireUser(ctx, (u) => profileSettings(ctx, u));
    if (path === "/spaces/read") return ctx.user ? spaces.read(ctx, ctx.user) : json({ error: "Sign in first." }, 401);
    if (path === "/audio") return requireUser(ctx, (u) => audio.audioPage(ctx, u));
    if (path === "/bulletins") return requireUser(ctx, (u) => bulletins.boardPage(ctx, u));
    if (userPhotos) return requireUser(ctx, (u) => photos.userPhotosPage(ctx, u, userPhotos[1]));
    if (path === "/blog") return requireUser(ctx, (u) => redirect(`/u/${u.username}/blog`));
    if (path === "/library") return requireUser(ctx, (u) => library.libraryPage(ctx, u));
    if (stealPath) return requireUser(ctx, (u) => (stealPath[2] ? steal.confirmPage(ctx, u, stealPath[1], stealPath[2]) : steal.sourcePage(ctx, u, stealPath[1])));
    if (sourcePath) return requireUser(ctx, (u) => steal.sourcePage(ctx, u, sourcePath[1]));
    if (path === "/api/library") return ctx.user ? library.listApi(ctx, ctx.user) : json({ error: "Sign in first." }, 401);
    if (libraryApi && !libraryApi[2]) return ctx.user ? library.getApi(ctx, ctx.user, Number(libraryApi[1])) : json({ error: "Sign in first." }, 401);
    if (userBlog) return requireUser(ctx, (u) => blog.blogPage(ctx, u, userBlog[1].toLowerCase()));
    if (blogPath && !blogPath[2]) return requireUser(ctx, (u) => blog.postPage(ctx, u, Number(blogPath[1])));
    if (blogPath && blogPath[2] === "/edit") return requireUser(ctx, (u) => blog.editPage(ctx, u, Number(blogPath[1])));
    if (photoPath && !photoPath[2]) return requireUser(ctx, (u) => photos.photoPage(ctx, u, Number(photoPath[1])));
    if (path === "/admin") return requireAdmin(ctx, (u) => adminView(ctx, u));
    if (path === "/admin/diagnostics") return requireAdmin(ctx, (u) => editorDiagnosticsPage(ctx, u));
    if (path === "/admin/trace") return requireAdmin(ctx, (u) => photos.tracePage(ctx, u));
    if (profile) return requireUser(ctx, (u) => profileView(ctx, u, profile[1]));
    if (comments && !comments[2]) return requireUser(ctx, (u) => commentsView(ctx, u, comments[1].toLowerCase()));
    if (path === "/welcome") return requireUser(ctx, (u) => welcome.welcomeGet(ctx, u));
    if (path === "/edit") return requireUser(ctx, (u) => editorView(ctx, u));
    if (path === "/api/profile") return ctx.user ? profileGet(ctx, ctx.user) : json({ error: "Sign in first." }, 401);
    if (path === "/api/photos") return ctx.user ? photos.listApi(ctx, ctx.user) : json({ error: "Sign in first." }, 401);
    if (path === "/api/audio") return ctx.user ? json((await audio.ownTracks(ctx.db, ctx.user.id)).map(t => ({ ref: `media:audio-${t.id}`, url: audioUrl(env.CONTENT_ORIGIN, t.object_key), title: t.title }))) : json({ error: "Sign in first." }, 401);
    if (path === "/api/boxes") return ctx.user ? savedBoxes.list(ctx, ctx.user) : json({ error: "Sign in first." }, 401);
    if (path === "/friends") return requireUser(ctx, (u) => friends.friendsPage(ctx, u));
    if (path === "/people") return requireUser(ctx, (u) => people.peoplePage(ctx, u));
    if (addFriend) return requireUser(ctx, (u) => friends.addFriendPage(ctx, u, addFriend[1]));
    if (friendsOf) return requireUser(ctx, (u) => friends.friendsOfPage(ctx, u, friendsOf[1]));
    if (path === "/messages") return requireUser(ctx, (u) => social.inboxPage(ctx, u));
    if (convo) return requireUser(ctx, (u) => social.conversationPage(ctx, u, convo[1]));
    if (path === "/invites") return requireInviter(ctx, (u) => invites.invitesPage(ctx, u));
    if (path === "/feedback") return requireUser(ctx, (u) => feedback.feedbackPage(ctx, u, feedback.fromReferer(ctx), { sent: url.searchParams.has("sent") }));
  } else {
    if (path === "/login") return loginPost(ctx);
    if (path === "/logout") return logoutPost(ctx);
    if (path === "/recover") return recoverPost(ctx);
    if (join) return joinPost(ctx, join[1]);
    if (path === "/settings/password") return requireUser(ctx, (u) => changePassword(ctx, u));
    if (path === "/settings/profile") return requireUser(ctx, (u) => updateProfileSettings(ctx, u));
    if (path === "/audio/upload") return requireUser(ctx, (u) => audio.uploadAudio(ctx, u));
    if (audioDelete) return requireUser(ctx, (u) => audio.deleteAudio(ctx, u, Number(audioDelete[1])));
    if (path === "/settings/authenticator") return requireUser(ctx, (u) => changeAuthenticator(ctx, u));
    if (path === "/settings/autoplay") return requireUser(ctx, (u) => changeAutoplay(ctx, u));
    if (path === "/settings/accessibility") return requireUser(ctx, (u) => changeAccessibility(ctx, u));
    if (path === "/settings/signout-all") return requireUser(ctx, (u) => signOutEverywhere(ctx, u));
    if (path === "/api/profile") return ctx.user ? profilePost(ctx, ctx.user) : json({ error: "Sign in first." }, 401);
    if (path === "/api/editor-diagnostics") return ctx.user ? collectEditorDiagnostic(ctx) : json({ ok: false }, 401);
    if (path === "/api/boxes") return ctx.user ? savedBoxes.save(ctx, ctx.user) : json({ error: "Sign in first." }, 401);
    if (boxDelete) return ctx.user ? savedBoxes.remove(ctx, ctx.user, boxDelete[1]) : json({ error: "Sign in first." }, 401);
    if (addFriend) return requireUser(ctx, (u) => friends.addFriend(ctx, u, addFriend[1]));
    if (convo) return requireUser(ctx, (u) => social.sendMessage(ctx, u, convo[1]));
    if (comments)
      return requireUser(ctx, (u) =>
        comments[2] === "/delete" ? social.deleteComment(ctx, u, comments[1]) : comments[2] === "/approve" ? safety.approveComment(ctx, u, comments[1]) : commentPost(ctx, u, comments[1]),
      );
    if (blockPath) return requireUser(ctx, (u) => (blockPath[2] === "block" ? safety.blockPost(ctx, u, blockPath[1]) : safety.unblockPost(ctx, u, blockPath[1])));
    if (path === "/settings/comments") return requireUser(ctx, (u) => safety.commentSettingsPost(ctx, u));
    if (path === "/settings/privacy") return requireUser(ctx, (u) => privacy.privacySettingsPost(ctx, u));
    if (path === "/settings/steal") return requireUser(ctx, (u) => steal.settingsPost(ctx, u));
    if (stealPath?.[2]) return requireUser(ctx, (u) => steal.stealPost(ctx, u, stealPath[1], stealPath[2]!));
    if (path === "/blog") return requireUser(ctx, (u) => blog.createPost(ctx, u));
    if (path === "/api/library") return ctx.user ? library.publishApi(ctx, ctx.user) : json({ error: "Sign in first." }, 401);
    if (libraryApi && libraryApi[2]) return ctx.user ? (libraryApi[2] === "/use" ? library.useApi : library.removeApi)(ctx, ctx.user, Number(libraryApi[1])) : json({ error: "Sign in first." }, 401);
    if (myBoxDelete) return requireUser(ctx, (u) => savedBoxes.removePost(ctx, u, myBoxDelete[1]));
    if (libraryDelete) return requireUser(ctx, (u) => library.deletePost(ctx, u, Number(libraryDelete[1])));
    if (blogPath && blogPath[2]) {
      const id = Number(blogPath[1]);
      const action = { "/edit": blog.editPost, "/delete": blog.deletePost, "/comments": blog.commentPost, "/comments/delete": blog.commentDeletePost }[blogPath[2]]!;
      return requireUser(ctx, (u) => action(ctx, u, id));
    }
    if (path === "/settings/delete") return requireUser(ctx, (u) => deleteAccount(ctx, u));
    if (path === "/bulletins") return requireUser(ctx, (u) => bulletins.postBulletin(ctx, u));
    if (path === "/photos/upload") return requireUser(ctx, (u) => photos.uploadPost(ctx, u));
    if (path === "/photos/bulk") return requireUser(ctx, (u) => photos.bulkPost(ctx, u));
    if (path === "/api/photos/upload") return ctx.user ? photos.uploadApi(ctx, ctx.user) : json({ error: "Sign in first." }, 401);
    if (photoPath?.[2] === "/crop") return ctx.user ? photos.cropPost(ctx, ctx.user, Number(photoPath[1])) : json({ error: "Sign in first." }, 401);
    if (path === "/albums") return requireUser(ctx, (u) => photos.albumCreatePost(ctx, u));
    if (albumPath) return requireUser(ctx, (u) => (albumPath[2] === "rename" ? photos.albumRenamePost : photos.albumDeletePost)(ctx, u, Number(albumPath[1])));
    if (photoPath && photoPath[2]) {
      const id = Number(photoPath[1]);
      const action = {
        "/edit": photos.editPost,
        "/delete": photos.deletePost,
        "/picture": photos.picturePost,
        "/comments": photos.commentPost,
        "/comments/delete": photos.commentDeletePost,
      }[photoPath[2]]!;
      return requireUser(ctx, (u) => action(ctx, u, id));
    }
    if (path === "/bulletins/delete") return requireUser(ctx, (u) => bulletins.deleteBulletin(ctx, u));
    if (path === "/friends/respond") return requireUser(ctx, (u) => friends.respond(ctx, u));
    if (path === "/friends/remove") return requireUser(ctx, (u) => friends.cancelOrRemove(ctx, u));
    if (path === "/friends/top8") return requireUser(ctx, (u) => friends.saveTop8(ctx, u));
    if (path === "/admin/trace") return requireAdmin(ctx, (u) => photos.tracePage(ctx, u));
    if (path === "/admin/invites") return requireAdmin(ctx, (u) => createInvite(ctx, u));
    if (path === "/admin/invites/revoke") return requireAdmin(ctx, (u) => revokeInvite(ctx, u));
    if (path === "/admin/inviter") return requireAdmin(ctx, () => invites.setInviter(ctx));
    if (path === "/admin/settings") return requireAdmin(ctx, (u) => saveAdminSettings(ctx, u));
    if (path === "/admin/media-settings") return requireAdmin(ctx, (u) => saveAdminSettings(ctx, u, "media"));
    if (path === "/admin/embed-settings") return requireAdmin(ctx, (u) => saveAdminSettings(ctx, u, "embeds"));
    if (scorePost) return ctx.user ? scores.submit(ctx, ctx.user, scorePost[1]) : json({ error: "Sign in first." }, 401);
    if (path === "/scores/clear") return requireUser(ctx, (u) => scores.clear(ctx, u));
    if (path === "/spaces/submit") return ctx.user ? spaces.submit(ctx, ctx.user) : json({ error: "Sign in first." }, 401);
    if (path === "/spaces/clear") return requireUser(ctx, (u) => spaces.clear(ctx, u));
    if (path === "/spaces/write") return ctx.user ? spaces.write(ctx, ctx.user) : json({ error: "Sign in first." }, 401);
    if (path === "/spaces/leave") return requireUser(ctx, (u) => spaces.leave(ctx, u));
    if (path === "/welcome") return requireUser(ctx, (u) => welcome.welcomePost(ctx, u));
    if (path === "/welcome/later") return requireUser(ctx, async () => welcome.laterPost());
    if (path === "/invites") return requireInviter(ctx, (u) => invites.createPost(ctx, u));
    if (path === "/invites/revoke") return requireInviter(ctx, (u) => invites.revokePost(ctx, u));
    if (path === "/feedback") return requireUser(ctx, (u) => feedback.feedbackPost(ctx, u));
  }
  return page(views.messagePage(ctx.user, "Not found", "There's nothing at this address."), 404);
}


/* ---------------------------------------------------------------- home */

async function homeView(ctx: Ctx): Promise<Response> {
  const u = ctx.user;
  if (!u) return page(views.homePage(null));
  const [members, board, fresh, bdays, checklist] = await Promise.all([social.newMembersPanel(ctx, u), bulletins.loadBoard(ctx, u, 5), bulletins.newBulletinCount(ctx, u), birthdays.upcomingBirthdays(ctx, u), welcome.makeItYoursPanel(ctx, u)]);
  const counts = await social.newForYouCounts(ctx, u, fresh);
  const boardPanel = html`<section class="panel"><h1>Bulletin board</h1><div class="body">${
    board.length ? bulletins.bulletinList(u, board, ctx.now) : html`<p class="muted">No bulletins from your friends right now.</p>`
  }<p><a href="/bulletins">See all bulletins or post one</a></p></div></section>`;
  const notice = ctx.url.searchParams.get("reset") ? "Password changed. You're signed out everywhere else." : undefined;
  return page(views.homePage(u, html`${checklist}${social.newForYouPanel(u, counts)}${birthdays.birthdaysPanel(bdays)}${boardPanel}${members}`, notice));
}

/** The editor. A member who has never saved a design goes through "Make it yours" first. */
async function editorView(ctx: Ctx, u: SessionUser): Promise<Response> {
  if (!ctx.url.searchParams.has("block")) {
    const designed = await ctx.db.prepare("SELECT 1 AS x FROM profiles WHERE user_id = ? AND layout_json IS NOT NULL").bind(u.id).first();
    if (!designed) return redirect("/welcome");
  }
  const origin = new URL(ctx.env.CONTENT_ORIGIN).origin;
  return page(views.editorPage(u, origin, await welcome.starterProfile(ctx, u)), 200, { "Content-Security-Policy": editorCsp(origin, EMBED_ORIGINS) });
}

/* ---------------------------------------------------------------- sign in */

async function loginPost(ctx: Ctx): Promise<Response> {
  const form = await readForm(ctx.req);
  if (!form) return formError(views.loginPage({ error: "That form didn't come through. Try again." }));
  const username = normalizeUsername(form.get("username") ?? "");
  const next = safeNext(form.get("next"));
  const key = parseClientKey(form.get("key"));
  if (!key) return formError(views.loginPage({ username, next, error: NO_JS }));

  const userKey = `login:${username}`;
  const ipKey = `ip:${clientIp(ctx.req)}`;
  if (await isLocked(ctx.db, [userKey, ipKey], ctx.now)) {
    return formError(views.loginPage({ username, next, error: "Too many wrong tries. Wait 15 minutes and try again." }), 429);
  }
  const row = USERNAME_RE.test(username)
    ? await ctx.db.prepare("SELECT id, pw_salt, pw_hash FROM users WHERE username = ?").bind(username).first<{ id: number; pw_salt: string; pw_hash: string }>()
    : null;
  const { pepper } = await ctx.keys();
  const ok = await verifyPassword(pepper, key, (row ?? DUMMY_RECORD).pw_salt, (row ?? DUMMY_RECORD).pw_hash);
  if (!row || !ok) {
    await recordFailure(ctx.db, userKey, LOGIN_PER_USER, ctx.now);
    await recordFailure(ctx.db, ipKey, LOGIN_PER_IP, ctx.now);
    ctx.track("login-failed");
    return formError(views.loginPage({ username, next, error: "Wrong username or password." }), 401);
  }
  await clearFailures(ctx.db, userKey);
  await pruneThrottle(ctx.db, ctx.now);
  const session = await newSession(ctx.db, row.id, ctx.now);
  await ctx.db.batch(session.statements);
  ctx.track("login");
  return redirect(next, { "Set-Cookie": session.cookie });
}

async function logoutPost(ctx: Ctx): Promise<Response> {
  if (ctx.user) await ctx.db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(ctx.user.token_hash).run();
  return redirect("/", { "Set-Cookie": clearSessionCookie() });
}

/* ---------------------------------------------------------------- invites and joining */

type InviteGrant = { kind: "bootstrap" } | { kind: "invite"; id: number; invitedBy: string | null };

async function findInvite(ctx: Ctx, token: string): Promise<InviteGrant | null> {
  const boot = ctx.env.BOOTSTRAP_INVITE;
  if (boot && boot.length >= 24 && timingSafeEqual(utf8(token), utf8(boot))) {
    const any = await ctx.db.prepare("SELECT 1 AS x FROM users LIMIT 1").first();
    return any ? null : { kind: "bootstrap" };
  }
  const row = await ctx.db
    .prepare("SELECT i.id, u.display_name FROM invites i LEFT JOIN users u ON u.id = i.created_by WHERE i.token_hash = ? AND i.used_at IS NULL AND i.expires_at > ?")
    .bind(await sha256Hex(token), ctx.now)
    .first<{ id: number; display_name: string | null }>();
  return row ? { kind: "invite", id: row.id, invitedBy: row.display_name } : null;
}

async function joinGet(ctx: Ctx, token: string): Promise<Response> {
  const grant = await findInvite(ctx, token);
  if (!grant) return page(views.messagePage(ctx.user, "Invite not valid", INVITE_INVALID), 404);
  return page(views.joinPage(token, base32Encode(newTotpSecret()), {}, undefined, grant.kind === "bootstrap", grant.kind === "invite" ? grant.invitedBy : null));
}

export { cleanDisplayName };

async function joinPost(ctx: Ctx, token: string): Promise<Response> {
  const grant = await findInvite(ctx, token);
  if (!grant) return page(views.messagePage(ctx.user, "Invite not valid", INVITE_INVALID), 404);
  const form = await readForm(ctx.req);
  if (!form) return page(views.messagePage(null, "Try again", "That form didn't come through."), 400);

  const secretB32 = (form.get("totp_secret") ?? "").replace(/\s/g, "").toUpperCase();
  const secret = base32Decode(secretB32);
  const values = { display_name: form.get("display_name") ?? "", username: form.get("username") ?? "" };
  const firstAdmin = grant.kind === "bootstrap";
  const fail = (error: string) =>
    formError(views.joinPage(token, secret && secret.length === 20 ? secretB32 : base32Encode(newTotpSecret()), values, error, firstAdmin, grant.kind === "invite" ? grant.invitedBy : null));

  const displayName = cleanDisplayName(values.display_name);
  const username = normalizeUsername(values.username);
  const key = parseClientKey(form.get("key"));
  if (!displayName) return fail("Pick a display name of 1 to 40 characters.");
  if (!USERNAME_RE.test(username)) return fail("Usernames are 3 to 20 characters: letters, numbers and _.");
  if (!key) return fail(NO_JS);
  if (!secret || secret.length !== 20) return fail("The authenticator key got lost. Scan the new code below.");
  const step = await verifyTotp(secret, form.get("totp_code") ?? "", ctx.now);
  if (step === null) return fail("That code didn't match. Check the app shows OurSpace, and that your phone's clock is right.");
  const taken = await ctx.db.prepare("SELECT 1 AS x FROM users WHERE username = ?").bind(username).first();
  if (taken) return fail("That username is taken. Try another.");

  const keys = await ctx.keys();
  const { salt, hash } = await hashForStorage(keys.pepper, key);
  const sealed = await encrypt(keys.totp, secret, totpContext(username));
  const cols = "username, display_name, pw_scheme, pw_salt, pw_hash, totp_secret, totp_last_step, is_admin, invited_by, created_at";
  const vals = [username, displayName, PASSWORD_SCHEME, salt, hash, sealed, step];
  const db = ctx.db;
  const insertUser =
    grant.kind === "bootstrap"
      ? db.prepare(`INSERT INTO users (${cols}) SELECT ?, ?, ?, ?, ?, ?, ?, 1, NULL, ? WHERE NOT EXISTS (SELECT 1 FROM users)`).bind(...vals, ctx.now)
      : db
          .prepare(`INSERT INTO users (${cols}) SELECT ?, ?, ?, ?, ?, ?, ?, 0, created_by, ? FROM invites WHERE id = ? AND used_at IS NULL AND expires_at > ?`)
          .bind(...vals, ctx.now, grant.id, ctx.now);
  const statements = [insertUser];
  if (grant.kind === "invite") {
    statements.push(
      db
        .prepare("UPDATE invites SET used_at = ?, used_by = (SELECT id FROM users WHERE username = ?) WHERE id = ? AND used_at IS NULL AND expires_at > ?")
        .bind(ctx.now, username, grant.id, ctx.now),
    );
  }
  if (grant.kind === "invite") {
    // Whoever invited you is your first friend (and #1 in your Top 8), so nobody starts at zero.
    statements.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO friends (user_id, friend_id, status, top_rank, created_at)
           SELECT id, invited_by, 'accepted', 1, ? FROM users WHERE username = ? AND invited_by IS NOT NULL`,
        )
        .bind(ctx.now, username),
      db
        .prepare(
          `INSERT OR IGNORE INTO friends (user_id, friend_id, status, created_at)
           SELECT invited_by, id, 'accepted', ? FROM users WHERE username = ? AND invited_by IS NOT NULL`,
        )
        .bind(ctx.now, username),
    );
  }
  statements.push(
    db
      .prepare("INSERT INTO profiles (user_id, updated_at) SELECT id, ? FROM users WHERE username = ? AND NOT EXISTS (SELECT 1 FROM profiles p WHERE p.user_id = users.id)")
      .bind(ctx.now, username),
  );
  let results;
  try {
    results = await db.batch(statements);
  } catch (err) {
    if (String(err).includes("UNIQUE")) return fail("That username is taken. Try another.");
    throw err;
  }
  if (results[0].meta.changes !== 1) return page(views.messagePage(null, "Invite not valid", INVITE_INVALID), 409);

  const user = await db.prepare("SELECT id FROM users WHERE username = ?").bind(username).first<{ id: number }>();
  const session = await newSession(db, user!.id, ctx.now);
  await db.batch(session.statements);
  ctx.track("signup");
  // Straight into "Make it yours", so nobody lands on an empty profile.
  return redirect("/welcome", { "Set-Cookie": session.cookie });
}

/* ---------------------------------------------------------------- recovery */

async function recoverPost(ctx: Ctx): Promise<Response> {
  const form = await readForm(ctx.req);
  if (!form) return formError(views.recoverPage({ error: "That form didn't come through. Try again." }));
  const username = normalizeUsername(form.get("username") ?? "");
  const newKey = parseClientKey(form.get("new_key"));
  if (!newKey) return formError(views.recoverPage({ username, error: NO_JS }));

  const userKey = `recover:${username}`;
  const ipKey = `ip:${clientIp(ctx.req)}`;
  if (await isLocked(ctx.db, [userKey, ipKey], ctx.now)) {
    return formError(views.recoverPage({ username, error: "Too many wrong codes. Wait an hour and try again." }), 429);
  }
  const keys = await ctx.keys();
  const row = USERNAME_RE.test(username)
    ? await ctx.db
        .prepare("SELECT id, totp_secret, totp_last_step FROM users WHERE username = ?")
        .bind(username)
        .first<{ id: number; totp_secret: string | null; totp_last_step: number }>()
    : null;
  const secret = row?.totp_secret ? await decrypt(keys.totp, row.totp_secret, totpContext(username)) : null;
  const step = secret ? await verifyTotp(secret, form.get("totp_code") ?? "", ctx.now, row!.totp_last_step) : null;
  if (!row || step === null) {
    await recordFailure(ctx.db, userKey, RECOVER_PER_USER, ctx.now);
    await recordFailure(ctx.db, ipKey, LOGIN_PER_IP, ctx.now);
    return formError(views.recoverPage({ username, error: "That username and code don't match. Codes change every 30 seconds, and each works once." }), 401);
  }
  const { salt, hash } = await hashForStorage(keys.pepper, newKey);
  const session = await newSession(ctx.db, row.id, ctx.now);
  const results = await ctx.db.batch([
    // The step guard makes this a no-op if the same code was just used by a parallel request.
    ctx.db.prepare("UPDATE users SET pw_salt = ?, pw_hash = ?, pw_scheme = ?, totp_last_step = ? WHERE id = ? AND totp_last_step < ?").bind(salt, hash, PASSWORD_SCHEME, step, row.id, step),
    ctx.db
      .prepare("DELETE FROM sessions WHERE user_id = ? AND EXISTS (SELECT 1 FROM users WHERE id = ? AND pw_hash = ? AND totp_last_step = ?)")
      .bind(row.id, row.id, hash, step),
  ]);
  if (results[0].meta.changes !== 1) return formError(views.recoverPage({ username, error: "That code was already used. Wait for the next one." }), 409);
  await ctx.db.batch(session.statements);
  await clearFailures(ctx.db, userKey);
  await clearFailures(ctx.db, `login:${username}`);
  ctx.track("login");
  return redirect("/?reset=1", { "Set-Cookie": session.cookie });
}

/* ---------------------------------------------------------------- settings */

async function checkCurrentPassword(ctx: Ctx, u: SessionUser, form: URLSearchParams): Promise<string | null> {
  const key = parseClientKey(form.get("current_key"));
  if (!key) return NO_JS;
  const userKey = `login:${u.username}`;
  if (await isLocked(ctx.db, [userKey], ctx.now)) return "Too many wrong tries. Wait 15 minutes and try again.";
  const row = await ctx.db.prepare("SELECT pw_salt, pw_hash FROM users WHERE id = ?").bind(u.id).first<{ pw_salt: string; pw_hash: string }>();
  if (row && (await verifyPassword((await ctx.keys()).pepper, key, row.pw_salt, row.pw_hash))) return null;
  await recordFailure(ctx.db, userKey, LOGIN_PER_USER, ctx.now);
  return "Your current password wasn't right.";
}

async function changePassword(ctx: Ctx, u: SessionUser): Promise<Response> {
  const form = await readForm(ctx.req);
  const newSecret = base32Encode(newTotpSecret());
  if (!form) return formError(await settingsHtml(ctx, u, newSecret, { error: "That form didn't come through. Try again." }));
  const problem = await checkCurrentPassword(ctx, u, form);
  if (problem) return formError(await settingsHtml(ctx, u, newSecret, { error: problem }));
  const newKey = parseClientKey(form.get("new_key"));
  if (!newKey) return formError(await settingsHtml(ctx, u, newSecret, { error: NO_JS }));
  const { salt, hash } = await hashForStorage((await ctx.keys()).pepper, newKey);
  await ctx.db.batch([
    ctx.db.prepare("UPDATE users SET pw_salt = ?, pw_hash = ?, pw_scheme = ? WHERE id = ?").bind(salt, hash, PASSWORD_SCHEME, u.id),
    ctx.db.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?").bind(u.id, u.token_hash),
  ]);
  return page(await settingsHtml(ctx, u, newSecret, { ok: "Password changed. Other devices were signed out." }));
}

async function changeAuthenticator(ctx: Ctx, u: SessionUser): Promise<Response> {
  const form = await readForm(ctx.req);
  if (!form) return formError(await settingsHtml(ctx, u, base32Encode(newTotpSecret()), { error: "That form didn't come through. Try again." }));
  const secretB32 = (form.get("totp_secret") ?? "").replace(/\s/g, "").toUpperCase();
  const secret = base32Decode(secretB32);
  const retry = secret && secret.length === 20 ? secretB32 : base32Encode(newTotpSecret());
  const problem = await checkCurrentPassword(ctx, u, form);
  if (problem) return formError(await settingsHtml(ctx, u, retry, { error: problem }));
  if (!secret || secret.length !== 20) return formError(await settingsHtml(ctx, u, retry, { error: "The authenticator key got lost. Scan the new code." }));
  const step = await verifyTotp(secret, form.get("totp_code") ?? "", ctx.now);
  if (step === null) return formError(await settingsHtml(ctx, u, retry, { error: "That code didn't match the new key. Scan it again and use the newest code." }));
  const sealed = await encrypt((await ctx.keys()).totp, secret, totpContext(u.username));
  await ctx.db.prepare("UPDATE users SET totp_secret = ?, totp_last_step = ? WHERE id = ?").bind(sealed, step, u.id).run();
  return page(await settingsHtml(ctx, u, base32Encode(newTotpSecret()), { ok: "Authenticator switched. Codes from the old one no longer work." }));
}

async function changeAutoplay(ctx: Ctx, u: SessionUser): Promise<Response> {
  const form = await readForm(ctx.req);
  if (!form) return formError(await settingsHtml(ctx, u, base32Encode(newTotpSecret()), { error: "That form didn't come through. Try again." }));
  const on = form.get("allow_autoplay") === "on" ? 1 : 0;
  await ctx.db.prepare("UPDATE users SET allow_autoplay = ? WHERE id = ?").bind(on, u.id).run();
  const updated = { ...u, allow_autoplay: on };
  return page(await settingsHtml(ctx, updated, base32Encode(newTotpSecret()), { ok: on ? "Autoplay is on. Profiles can start their music when you visit." : "Autoplay is off. Nothing plays until you press play." }));
}

async function changeAccessibility(ctx: Ctx, u: SessionUser): Promise<Response> {
  const form = await readForm(ctx.req);
  if (!form) return formError(await settingsHtml(ctx, u, base32Encode(newTotpSecret()), { error: "That form didn't come through. Try again." }));
  const on = form.get("straighten_boxes") === "on" ? 1 : 0;
  await ctx.db.prepare("UPDATE users SET straighten_boxes = ? WHERE id = ?").bind(on, u.id).run();
  const updated = { ...u, straighten_boxes: on };
  return page(await settingsHtml(ctx, updated, base32Encode(newTotpSecret()), { ok: on ? "Tilted boxes now show straight on every profile." : "Profiles show their boxes tilted the way their owners set them." }));
}

async function settingsHtml(ctx: Ctx, u: SessionUser, newSecretB32: string, msg: views.SettingsMessages = {}): Promise<Html> {
  const prefs = await safety.loadPrivacy(ctx.db, u.id);
  const joined = spaces.joinedPanel(await spaces.joinedSpaces(ctx.db, u.id));
  return views.settingsPage(u, newSecretB32, msg, { ...safety.settingsPanels(u, prefs, ctx.url.searchParams.get("saved")), spaces: joined });
}

type ProfileDraft = { displayName: string; headline: string; mood: string; birthMonth: string; birthDay: string };

async function profileSettings(ctx: Ctx, u: SessionUser, draft?: ProfileDraft, error?: string, status = 200): Promise<Response> {
  let fields = draft;
  if (!fields) {
    const [profile, bday] = await Promise.all([
      ctx.db.prepare("SELECT headline, mood FROM profiles WHERE user_id = ?").bind(u.id).first<{ headline: string; mood: string }>(),
      birthdays.loadBirthday(ctx.db, u.id),
    ]);
    fields = { displayName: u.display_name, headline: profile?.headline ?? "", mood: profile?.mood ?? "", birthMonth: bday ? String(bday.month) : "", birthDay: bday ? String(bday.day) : "" };
  }
  return page(views.profileSettingsPage(u, fields, birthdays.birthdayFields({ month: fields.birthMonth, day: fields.birthDay }), error, ctx.url.searchParams.has("saved"), await photos.settingsPicture(ctx, u)), status);
}

async function updateProfileSettings(ctx: Ctx, u: SessionUser): Promise<Response> {
  const form = await readForm(ctx.req);
  if (!form) return profileSettings(ctx, u, undefined, "That form didn't come through. Try again.", 400);
  const draft = { displayName: form.get("display_name") ?? "", headline: form.get("headline") ?? "", mood: form.get("mood") ?? "", birthMonth: form.get("birth_month") ?? "", birthDay: form.get("birth_day") ?? "" };
  const fail = (error: string) => profileSettings(ctx, u, draft, error, 400);
  const checked = await checkDetails(ctx.db, draft);
  if (!checked.ok) return fail(checked.error);
  const { name, headline, mood } = checked;
  const bday = birthdays.parseBirthday(draft.birthMonth, draft.birthDay);
  if (bday === "invalid") return fail("Pick both a month and a day for your birthday, or leave both blank.");
  await ctx.db.batch([
    ctx.db.prepare("UPDATE users SET display_name = ?, birth_month = ?, birth_day = ? WHERE id = ?").bind(name, bday?.month ?? null, bday?.day ?? null, u.id),
    ctx.db.prepare("INSERT INTO profiles (user_id, headline, mood, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET headline = excluded.headline, mood = excluded.mood").bind(u.id, headline, mood, ctx.now),
  ]);
  ctx.track("profile-details-saved");
  return redirect("/settings/profile?saved=1");
}

/** Instant delete-everything: one row delete, and every table that holds personal data cascades. */
async function deleteAccount(ctx: Ctx, u: SessionUser): Promise<Response> {
  const form = await readForm(ctx.req);
  const fail = async (error: string, status = 400) => formError(await settingsHtml(ctx, u, base32Encode(newTotpSecret()), { error }), status);
  if (!form) return fail("That form didn't come through. Try again.");
  if ((form.get("confirm_username") ?? "").trim().toLowerCase() !== u.username) return fail("Type your username exactly to confirm. Nothing was deleted.");
  const problem = await checkCurrentPassword(ctx, u, form);
  if (problem) return fail(`${problem} Nothing was deleted.`);
  if (u.is_admin) {
    const admins = await ctx.db.prepare("SELECT COUNT(*) AS n FROM users WHERE is_admin = 1").first<{ n: number }>();
    if ((admins?.n ?? 0) <= 1) return fail("You're the only admin, so the testbed would have nobody to run it. Make someone else an admin first. Nothing was deleted.", 409);
  }
  // Photo files live in R2, outside the database's cascade: remove them first.
  await photos.deleteAllPhotoFiles(ctx.db, ctx.env.PHOTOS, u.id);
  await audio.deleteAllAudio(ctx.db, ctx.env.PHOTOS, u.id);
  await ctx.db.prepare("DELETE FROM users WHERE id = ?").bind(u.id).run();
  ctx.track("account-deleted");
  return redirect("/goodbye", { "Set-Cookie": clearSessionCookie() });
}

async function signOutEverywhere(ctx: Ctx, u: SessionUser): Promise<Response> {
  await ctx.db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(u.id).run();
  return redirect("/login", { "Set-Cookie": clearSessionCookie() });
}

/* ---------------------------------------------------------------- admin */

async function adminView(ctx: Ctx, u: SessionUser, newLink?: string, error?: string, status = 200): Promise<Response> {
  const fresh = newLink || error ? { headers: {} } : invites.takeNewInvite(ctx);
  newLink ??= fresh.link;
  // Hourly counters are only read here, so this is a cheap place to keep the table small.
  await ctx.db.prepare("DELETE FROM hourly_stats WHERE hour < ?").bind(statHour(ctx.now - HOURLY_KEEP_DAYS * 86400)).run();
  const [inviteRows, users, stats, settings, audioUsage, hourly] = await Promise.all([
    ctx.db
      .prepare(
        `SELECT i.id, i.note, i.created_at, i.expires_at, i.used_at, u.username AS used_by_name, c.username AS created_by_name
         FROM invites i LEFT JOIN users u ON u.id = i.used_by LEFT JOIN users c ON c.id = i.created_by ORDER BY i.created_at DESC LIMIT 200`,
      )
      .all<views.InviteRow>(),
    ctx.db
      .prepare(
        `SELECT u.username, u.display_name, u.is_admin, u.can_invite, u.created_at, i.username AS invited_by_name
         FROM users u LEFT JOIN users i ON i.id = u.invited_by ORDER BY u.created_at LIMIT 500`,
      )
      .all<views.UserRow>(),
    ctx.db
      .prepare("SELECT day, name, count FROM daily_stats WHERE day >= ?")
      .bind(statDay(ctx.now - 6 * 86400))
      .all<views.DailyStatRow>(),
    loadSettings(ctx.db),
    audio.audioUsage(ctx.db),
    // 15 days back covers 14 whole local days at any UTC offset.
    ctx.db.prepare("SELECT hour, who, kind, count FROM hourly_stats WHERE hour >= ?").bind(statHour(ctx.now - 15 * 86400)).all<views.HourlyStatRow>(),
  ]);
  return page(
    views.adminPage(u, inviteRows.results, users.results, stats.results, settings.raw, ctx.now, audioUsage, !!ctx.env.PHOTOS, newLink, error, hourly.results),
    status,
    fresh.headers,
  );
}

async function saveAdminSettings(ctx: Ctx, u: SessionUser, group: "script" | "media" | "embeds" = "script"): Promise<Response> {
  const form = await readForm(ctx.req);
  if (!form) return adminView(ctx, u, undefined, "That form didn't come through.", 400);
  const values: Record<string, unknown> = {};
  const specs = group === "media" ? MEDIA_SETTINGS : group === "embeds" ? EMBED_SETTINGS : SCRIPT_SETTINGS;
  for (const spec of specs) values[spec.key] = spec.kind === "boolean" ? (form.get(spec.key) === "1" ? 1 : 0) : form.get(spec.key) ?? spec.default;
  await saveSettings(ctx.db, values, ctx.now);
  return redirect(group === "media" ? "/admin#media-settings" : group === "embeds" ? "/admin#embed-settings" : "/admin#settings");
}

async function createInvite(ctx: Ctx, u: SessionUser): Promise<Response> {
  const form = await readForm(ctx.req);
  if (!form) return adminView(ctx, u, undefined, "That form didn't come through.", 400);
  const { note, days } = invites.readInviteForm(form, 30);
  return invites.redirectWithInvite("/admin#invites", await invites.makeInvite(ctx, u, note, days));
}

async function revokeInvite(ctx: Ctx, u: SessionUser): Promise<Response> {
  const form = await readForm(ctx.req);
  const id = Number(form?.get("id"));
  if (Number.isInteger(id)) await ctx.db.prepare("DELETE FROM invites WHERE id = ? AND used_at IS NULL").bind(id).run();
  return redirect("/admin");
}

/* ---------------------------------------------------------------- profiles */

async function profileView(ctx: Ctx, u: SessionUser, rawName: string): Promise<Response> {
  const name = rawName.toLowerCase();
  if (name !== rawName) return redirect(`/u/${name}`);
  const owner = await ctx.db
    .prepare("SELECT u.id, u.username, u.display_name, p.compiled_json FROM users u LEFT JOIN profiles p ON p.user_id = u.id WHERE u.username = ?")
    .bind(name)
    .first<{ id: number; username: string; display_name: string; compiled_json: string | null }>();
  if (!owner) return page(views.messagePage(u, "Not found", "Nobody here goes by that name."), 404);
  const blocked = await safety.blockState(ctx.db, u.id, owner.id);
  // Same wording as a missing profile, so a block isn't announced.
  if (blocked === "blocked-me") return page(views.messagePage(u, "Not found", "Nobody here goes by that name."), 404);
  const picture = photos.pictureUrl(ctx, await photos.pictureKey(ctx.db, owner.id));
  if ((await privacy.access(ctx.db, u.id, owner.id)) === "private") return privacy.privatePage(ctx, u, owner, picture);
  const { e, s } = await signFrame((await ctx.keys()).frame, owner.username, ctx.now);
  // `a=1` and `r=0` pass the visitor's own "Allow autoplay" and "Straighten tilted boxes" settings.
  // `t=1` asks the frame for "Steal this!" links: for visitors, when the owner allows stealing.
  const allowsSteal = await steal.allowsSteal(ctx, owner.id);
  const stealable = owner.id !== u.id && allowsSteal;
  const src = `${new URL(ctx.env.CONTENT_ORIGIN).origin}/${owner.username}?e=${e}&s=${s}${u.allow_autoplay ? "&a=1" : ""}${u.straighten_boxes ? "&r=0" : ""}${stealable ? "&t=1" : ""}`;
  let frameOrigins: string[] = [];
  let hasScript = false;
  try {
    const compiled = owner.compiled_json ? (JSON.parse(owner.compiled_json) as { frameOrigins?: string[]; script?: string; boxScripts?: unknown[] }) : {};
    frameOrigins = compiled.frameOrigins ?? [];
    hasScript = (typeof compiled.script === "string" && compiled.script.length > 0) || (Array.isArray(compiled.boxScripts) && compiled.boxScripts.length > 0);
  } catch {}
  const settings = await loadSettings(ctx.db);
  frameOrigins = allowedFrameOrigins(frameOrigins, settings.embedsOff);
  const scripted = hasScript && settings.scriptingEnabled;
  const rel = await friends.relation(ctx.db, u.id, owner.id);
  // The friend button stays in view; Block moves into the profile's menu in the bar.
  const bar = blocked === "i-blocked" ? html`` : friends.friendButton(rel, owner);
  const blockHtml = rel === "self" ? html`` : safety.blockButton(blocked, owner);
  // Friends (and the owner) see a birthday note in the bar on the day itself.
  const bday = rel === "self" || rel === "friends" ? await birthdays.loadBirthday(ctx.db, owner.id) : null;
  const birthdayToday = !!bday && birthdays.daysUntil(bday, ctx.now) === 0;
  return page(views.profilePage(u, { ...owner, picture, birthdayToday }, src, profileSandbox({ frameOrigins }, scripted), bar, scripted, stealable, allowsSteal || owner.id === u.id, blockHtml, blocked === "i-blocked", owner.id === u.id && ctx.url.searchParams.has("welcome")));
}

async function commentsView(ctx: Ctx, u: SessionUser, name: string, commentError?: { error: string; draft: string }): Promise<Response> {
  const owner = await friends.findUser(ctx.db, name);
  if (!owner) return page(views.messagePage(u, "Not found", "Nobody here goes by that name."), 404);
  const seen = await privacy.access(ctx.db, u.id, owner.id);
  if (seen === "blocked") return page(views.messagePage(u, "Not found", "Nobody here goes by that name."), 404);
  if (seen === "private") return privacy.privatePage(ctx, u, owner, photos.pictureUrl(ctx, await photos.pictureKey(ctx.db, owner.id)));
  const list = await social.loadComments(ctx.db, owner.id, u.id);
  if (owner.id === u.id && !commentError) await social.markCommentsSeen(ctx, u);
  return page(views.commentsPage(u, owner, social.commentsPanel(u, owner, list, commentError?.error, commentError?.draft, (k) => photos.pictureUrl(ctx, k))), commentError ? 400 : 200);
}

async function commentPost(ctx: Ctx, u: SessionUser, name: string): Promise<Response> {
  const owner = await friends.findUser(ctx.db, name);
  if (!owner) return page(views.messagePage(u, "Not found", "Nobody here goes by that name."), 404);
  if ((await privacy.access(ctx.db, u.id, owner.id)) === "private") return privacy.privatePage(ctx, u, owner);
  const result = await social.postComment(ctx, u, owner);
  if (!result.ok) return commentsView(ctx, u, owner.username, result);
  return redirect(`/u/${owner.username}/comments`);
}

/* ---------------------------------------------------------------- profile editing API */

async function profileGet(ctx: Ctx, u: SessionUser): Promise<Response> {
  const row = await ctx.db
    .prepare("SELECT u.id, u.username, u.display_name, COALESCE(p.headline, '') AS headline, COALESCE(p.mood, '') AS mood, p.layout_json, p.updated_at FROM users u LEFT JOIN profiles p ON p.user_id = u.id WHERE u.id = ?")
    .bind(u.id)
    .first<ProfileOwner & { layout_json: string | null; updated_at: number | null }>();
  if (!row) return json({ error: "Not found" }, 404);
  const [data, own, tracks, settings] = await Promise.all([
    loadProfileData(ctx.db, row, ctx.url.origin, ctx.env.CONTENT_ORIGIN),
    ctx.db.prepare("SELECT id, object_key, caption FROM photos WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 300").bind(u.id).all<{ id: number; object_key: string; caption: string }>(),
    audio.ownTracks(ctx.db, u.id),
    loadSettings(ctx.db),
  ]);
  // Told up front, so a member doesn't find out about the friends rule only when Save fails.
  const scripting = (await canScript(ctx.db, u, settings))
    ? { allowed: true }
    : { allowed: false, needFriends: settings.scriptUnlockFriends, friends: (await ctx.db.prepare("SELECT COUNT(*) AS n FROM friends WHERE user_id = ? AND status = 'accepted'").bind(u.id).first<{ n: number }>())?.n ?? 0 };
  // The member's own photos, for the editor's picture picker (`media:photo-<id>`).
  const photoList = own.results.map((p) => ({ ref: `media:photo-${p.id}`, url: photos.pictureUrl(ctx, p.object_key), caption: p.caption }));
  return json({ username: row.username, layout: row.layout_json ? JSON.parse(row.layout_json) : null, updatedAt: row.updated_at, data, photos: photoList, audio: tracks.map(t => ({ ref: `media:audio-${t.id}`, url: audioUrl(ctx.env.CONTENT_ORIGIN, t.object_key), title: t.title })), scripting });
}

async function profilePost(ctx: Ctx, u: SessionUser): Promise<Response> {
  const type = ctx.req.headers.get("Content-Type") ?? "";
  if (!type.toLowerCase().startsWith("application/json")) return json({ ok: false, error: "Expected JSON." }, 415);
  const text = await ctx.req.text();
  if (text.length > MAX_LAYOUT_BYTES + 1024) return json({ ok: false, error: "This layout is bigger than 256 KB. Trim some CSS or boxes." }, 413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ ok: false, error: "That wasn't valid JSON." }, 400);
  }
  const settings = await loadSettings(ctx.db);
  const sent = (body as { layout?: { layout?: unknown } } | null)?.layout;
  const hasScript = layoutHasScript(sent) || layoutHasScript(sent?.layout);
  if (hasScript && !(await canScript(ctx.db, u, settings))) {
    return json({ ok: false, error: `Profile scripts unlock once you have ${settings.scriptUnlockFriends} friends. Remove the script to save the rest of your layout.` }, 403);
  }
  const result = await saveProfile(
    { db: ctx.db, keys: await ctx.keys(), contentOrigin: ctx.env.CONTENT_ORIGIN, fetch: ctx.env.FETCH ?? ((url, init) => fetch(url, init)), now: ctx.now },
    u.id,
    body,
    { maxScriptBytes: settings.scriptLimits.maxBytes, maxScripts: settings.scriptLimits.maxScripts, embedsOff: settings.embedsOff },
  );
  ctx.track(result.ok ? "profile-saved" : "profile-rejected");
  if (!result.ok) return json({ ok: false, error: result.error }, result.status);
  // Shared boards follow the scripts' --@space and --@join lines.
  const boardNotes = await spaces.syncSpaces(ctx.db, u, result.compiled, settings.spaces, ctx.now);
  return json({ ok: true, diagnostics: [...result.compiled.diagnostics, ...boardNotes] });
}
