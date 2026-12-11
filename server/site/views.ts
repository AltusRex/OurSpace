/** Page templates for the main site. Every interpolation is escaped by `html`. */
import { html, trusted, type Html } from "../shared/html.js";
import { MIN_PASSWORD_LENGTH } from "../shared/passwords.js";
import { otpauthUri } from "../shared/totp.js";
import { qrSvg } from "./qr.js";
import type { SessionUser } from "./session.js";
import { inviteTable, newLinkPanel } from "./invites.js";
import { SCRIPT_SETTINGS, MEDIA_SETTINGS, EMBED_SETTINGS } from "../shared/settings.js";
import type { AudioUsage } from "./audio.js";
import { CLIENT_JS, SITE_CSS } from "./client.js";
import { activityPanel, dailyTable, type DailyStatRow, type HourlyStatRow } from "./activity.js";
import { SITE_DESCRIPTION } from "./seo.js";
export type { DailyStatRow, HourlyStatRow } from "./activity.js";

/** Changes whenever the site's own CSS or script changes, so browsers never keep an old copy. */
export const ASSET_VERSION = contentHash(SITE_CSS + CLIENT_JS);

function contentHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

/** The site's own address, for the absolute image link in share previews. Set once per request. */
let siteOrigin = "";
export function setSiteOrigin(origin: string): void {
  siteOrigin = origin.replace(/\/+$/, "");
}

/** Link preview cards (Slack, Discord, iMessage, X) read these Open Graph tags. */
function socialMeta(fullTitle: string, description: string): Html {
  const image = `${siteOrigin}/static/og.jpg`;
  return html`<meta property="og:site_name" content="OurSpace">
<meta property="og:type" content="website">
<meta property="og:title" content="${fullTitle}">
<meta property="og:description" content="${description}">
<meta property="og:image" content="${image}">
<meta property="og:image:alt" content="The OurSpace logo on a navy background">
<meta name="twitter:card" content="summary_large_image">`;
}

export function page(title: string, user: SessionUser | null, content: Html, opts: { script?: boolean; bodyClass?: string; photos?: boolean; barExtra?: Html; description?: string } = {}): Html {
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<meta name="google-site-verification" content="wl-iIl7Hq4Wtv96YsFbJz5M044P2AMxaKaJHXuG0dNA">
<meta name="description" content="${opts.description ?? SITE_DESCRIPTION}">
<meta name="theme-color" content="#003366">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<title>${title} | OurSpace</title>
${socialMeta(`${title} | OurSpace`, opts.description ?? SITE_DESCRIPTION)}
<link rel="stylesheet" href="/static/site.css?v=${ASSET_VERSION}">
<script src="/static/auth.js?v=${ASSET_VERSION}" defer></script>
${opts.photos ? html`<script src="/static/photos.js?v=${ASSET_VERSION}" defer></script>` : ""}
</head>
<body${opts.bodyClass ? html` class="${opts.bodyClass}"` : ""}>
<header class="bar"><nav class="bar-inner" aria-label="Main">
<a class="logo" href="/">Our<span>Space</span></a>${opts.barExtra ?? ""}
${user ? navLinks(user) : html`<a class="nav" href="/login">Sign in</a>`}
</nav></header>
<main>
${content}
</main>
<footer class="site-foot"><a href="/terms">Terms</a> · <a href="/privacy">Privacy</a> · <a href="/licenses">Licenses</a> · <a href="https://github.com/AltusRex/OurSpace" rel="noopener noreferrer">Source</a></footer>
</body>
</html>`;
}

/** The main menu, the same on every signed-in page (the editor too): five everyday links, then
 * Create (everything you make) and You (account, help, sign out). The two menus are <details>, so
 * they open without script; the site script only closes them on a click elsewhere or Esc. */
export function navLinks(user: SessionUser): Html {
  const pending = user.pending_comments ?? 0;
  const waiting = user.unread + user.requests + pending;
  const count = (n: number) => (n ? html` <span class="count">${n}</span>` : "");
  return html`<button type="button" class="nav menu-toggle" aria-expanded="false" aria-controls="nav-links" hidden>Menu${waiting ? html`<span class="count">${waiting}</span>` : ""}</button>
<div class="nav-links" id="nav-links"><a class="nav" href="/people">People</a>
<a class="nav" href="/bulletins">Bulletins</a>
<a class="nav" href="/messages">Messages${count(user.unread)}</a>
<a class="nav" href="/friends">Friends${count(user.requests)}</a>
<details class="nav-menu"><summary class="nav">Create</summary><div class="menu-panel" role="group" aria-label="Create">
<a href="/edit">Design my profile</a>
<a href="/settings/profile">Profile details</a>
<a href="/u/${user.username}/photos">Photos</a>
<a href="/audio">Music</a>
<a href="/u/${user.username}/blog">Blog</a>
<a href="/library">Box library</a>
</div></details>
<details class="nav-menu nav-you"><summary class="nav">${user.display_name}${pending ? html`<span class="dot" title="Comments waiting for you"></span>` : ""}</summary><div class="menu-panel" role="group" aria-label="You">
<a href="/u/${user.username}">My profile</a>
<a href="/u/${user.username}/comments">Comments${pending ? html` <span class="count">${pending} waiting</span>` : ""}</a>
<a href="/settings">Settings</a>
${user.can_invite || user.is_admin ? html`<a href="/invites">Invite friends</a>` : ""}
<a href="/feedback">Send feedback</a>
${user.is_admin ? html`<a href="/admin">Admin</a>` : ""}
<span class="menu-fine"><a href="/terms">Terms</a> · <a href="/privacy">Privacy</a> · <a href="/licenses">Licenses</a></span>
<form method="post" action="/logout"><button type="submit">Sign out</button></form>
</div></details></div>`;
}

const panel = (title: string, body: Html, cls = "") =>
  html`<section class="panel ${cls}"><h1>${title}</h1><div class="body">${body}</div></section>`;

const errorLine = (error?: string) => (error ? html`<p class="error" role="alert">${error}</p>` : "");

export function homePage(user: SessionUser | null, extra?: Html, notice?: string): Html {
  if (!user) {
    return page(
      "Welcome",
      null,
      panel(
        "Welcome to OurSpace",
        html`<p>A place for friends, weird profile layouts and comments that say "thanks for the add".
No ads, no algorithms, no hustle.</p>
<p>OurSpace is invite-only while we test it. If someone sent you a link, open it to make your account.</p>
<p><a class="button" href="/login">Sign in</a></p>`,
      ),
    );
  }
  return page("Home", user, html`${panel(`Hi, ${user.display_name}!`, html`${notice ? html`<p class="ok" role="status">${notice}</p>` : ""}<p>Here's what your friends have been up to.</p>
<p class="home-links"><a class="button small" href="/u/${user.username}">My profile</a> <a class="button small secondary" href="/edit">Design my profile</a> <a class="button small secondary" href="/bulletins">Post a bulletin</a></p>`)}${extra ?? ""}`);
}

export function loginPage(opts: { username?: string; error?: string; next?: string } = {}): Html {
  const next = opts.next && opts.next !== "/" ? opts.next : "";
  return page(
    "Sign in",
    null,
    panel(
      "Sign in",
      html`${errorLine(opts.error)}${next && !opts.error ? html`<p>Sign in to see that page. You'll go straight there.</p>` : ""}
<form method="post" action="/login" data-derive>${next ? html`<input type="hidden" name="next" value="${next}">` : ""}
<label for="username">Username</label>
<input type="text" id="username" name="username" value="${opts.username ?? ""}" autocomplete="username" autocapitalize="none" spellcheck="false" required>
<label for="password">Password</label>
<input type="password" id="password" data-key="key" autocomplete="current-password" required>
<button type="submit">Sign in</button>
<p class="form-status" role="status"></p>
</form>
<p class="muted">Forgot your password? <a href="/recover">Reset it with your authenticator app</a>.</p>`,
      "narrow",
    ),
    { script: true },
  );
}

/** The scan-or-type authenticator block, plus the code field that proves it worked. */
function authenticatorFields(secretB32: string, account: string): Html {
  const uri = otpauthUri(secretB32, account);
  return html`<p>If you ever forget your password, an authenticator app (like Google Authenticator or Microsoft Authenticator) is how you get back in. There's no email reset.</p>
<p class="auth-phone">Got the app? Tap this:<br><a class="button" href="${uri}">Add OurSpace to my authenticator app</a><br><span class="hint">Nothing opened? Copy the key below into the app instead.</span></p>
<p class="auth-desk">Scan this with the app on your phone:</p>
${trusted(qrSvg(uri, "QR code for your authenticator app"))}
<details class="totp-key"><summary>Or type this key into the app</summary><code class="secret" id="totp-key" data-value="${secretB32}">${secretB32.replace(/(.{4})/g, "$1 ").trim()}</code> <button type="button" class="small" data-copy="totp-key" hidden>Copy key</button></details>
<input type="hidden" name="totp_secret" value="${secretB32}">
<label for="totp_code">Now type the 6-digit code the app shows</label>
<input type="text" id="totp_code" name="totp_code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" maxlength="7" required>`;
}

export interface JoinValues {
  display_name?: string;
  username?: string;
}

export function joinPage(token: string, secretB32: string, values: JoinValues, error?: string, firstAdmin = false, invitedBy: string | null = null): Html {
  return page(
    "Join",
    null,
    panel(
      firstAdmin ? "Create the first (admin) account" : invitedBy ? `${invitedBy} invited you!` : "You're invited!",
      html`${errorLine(error)}${invitedBy ? html`<p>Pick a name and password and you're in. ${invitedBy} will be your first friend.</p>` : ""}
<form method="post" action="/join/${token}" data-derive>
<label for="display_name">Display name <span class="hint">(you can change it later)</span></label>
<input type="text" id="display_name" name="display_name" value="${values.display_name ?? ""}" maxlength="40" required>
<label for="username">Username <span class="hint">(3 to 20 letters, numbers or _; can't change later)</span></label>
<input type="text" id="username" name="username" value="${values.username ?? ""}" pattern="[A-Za-z0-9_]{3,20}" autocomplete="username" autocapitalize="none" spellcheck="false" required>
<label for="pw-new">Password <span class="hint">(${MIN_PASSWORD_LENGTH}+ characters)</span></label>
<input type="password" id="pw-new" data-key="key" data-min="${MIN_PASSWORD_LENGTH}" autocomplete="new-password" required>
<label for="pw-confirm">Password again</label>
<input type="password" id="pw-confirm" data-confirm="pw-new" autocomplete="new-password" required>
<h2>In case you forget your password</h2>
${authenticatorFields(secretB32, "member")}
<p class="fine">By creating an account, you agree to the <a href="/terms" target="_blank">Terms of Service</a> and the <a href="/privacy" target="_blank">Privacy Policy</a>. You must be 13 or older.</p>
<button type="submit">Create my account</button>
<p class="form-status" role="status"></p>
</form>`,
      "narrow",
    ),
    { script: true },
  );
}

export function recoverPage(opts: { username?: string; error?: string } = {}): Html {
  return page(
    "Reset password",
    null,
    panel(
      "Reset your password",
      html`${errorLine(opts.error)}
<p>Use the authenticator app you set up when you joined. Resetting signs you out everywhere else.</p>
<form method="post" action="/recover" data-derive>
<label for="username">Username</label>
<input type="text" id="username" name="username" value="${opts.username ?? ""}" autocomplete="username" autocapitalize="none" spellcheck="false" required>
<label for="totp_code">6-digit code from your authenticator app</label>
<input type="text" id="totp_code" name="totp_code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" maxlength="7" required>
<label for="pw-new">New password <span class="hint">(${MIN_PASSWORD_LENGTH}+ characters)</span></label>
<input type="password" id="pw-new" data-key="new_key" data-min="${MIN_PASSWORD_LENGTH}" autocomplete="new-password" required>
<label for="pw-confirm">New password again</label>
<input type="password" id="pw-confirm" data-confirm="pw-new" autocomplete="new-password" required>
<button type="submit">Reset password</button>
<p class="form-status" role="status"></p>
</form>`,
      "narrow",
    ),
    { script: true },
  );
}

export interface SettingsMessages {
  ok?: string;
  error?: string;
}

export interface SettingsParts {
  privacy: Html;
  steal: Html;
  comments: Html;
  blocked: Html;
  deleteAll: Html;
  spaces: Html;
}

/** Settings in five short sections, with a menu at the top. */
export function settingsPage(user: SessionUser, newSecretB32: string, msg: SettingsMessages = {}, parts: SettingsParts): Html {
  const section = (id: string, title: string, body: Html) => html`<div class="settings-section" id="${id}"><h2 class="settings-head">${title}</h2>${body}</div>`;
  return page(
    "Settings",
    user,
    html`${msg.ok ? html`<p class="ok" role="status">${msg.ok}</p>` : ""}${errorLine(msg.error)}
<nav class="settings-menu" aria-label="Settings sections"><a href="#privacy-safety">Privacy and safety</a> <a href="#display">Sound and display</a> <a href="#sign-in">Sign-in and recovery</a> <a href="#your-data">Your data</a></nav>
<p class="hint settings-hint">Looking for your name, mood or photos? They're under <b>Create</b>: <a href="/settings/profile">Profile details</a> · <a href="/u/${user.username}/photos">Photos</a> · <a href="/audio">Music</a>.</p>
${section("privacy-safety", "Privacy and safety", html`${parts.privacy}${parts.comments}${parts.blocked}${parts.steal}`)}
${section("display", "Sound and display", html`${panel(
  "Autoplay",
  html`<form method="post" action="/settings/autoplay" class="autosave">
<label class="check"><input type="checkbox" name="allow_autoplay"${user.allow_autoplay ? html` checked` : ""}> Let profiles play music and videos when I visit</label>
<p class="hint">Songs set to play on load will start by themselves. Your browser can still block sound (phones usually do); then just press play.</p>
<button type="submit">Save</button>
</form>`,
  "narrow",
)}${panel(
  "Accessibility",
  html`<form method="post" action="/settings/accessibility" class="autosave">
<label class="check"><input type="checkbox" name="straighten_boxes"${user.straighten_boxes ? html` checked` : ""}> Straighten tilted boxes</label>
<p class="hint">Shows every box straight, even on profiles that tilt them. Easier to read.</p>
<button type="submit">Save</button>
</form>`,
  "narrow",
)}`)}
${section("sign-in", "Sign-in and recovery", html`${panel(
  "Change password",
  html`<form method="post" action="/settings/password" data-derive data-username="${user.username}">
<input type="text" name="username_hint" value="${user.username}" autocomplete="username" hidden>
<label for="pw-current">Current password</label>
<input type="password" id="pw-current" data-key="current_key" autocomplete="current-password" required>
<label for="pw-new">New password <span class="hint">(${MIN_PASSWORD_LENGTH}+ characters)</span></label>
<input type="password" id="pw-new" data-key="new_key" data-min="${MIN_PASSWORD_LENGTH}" autocomplete="new-password" required>
<label for="pw-confirm">New password again</label>
<input type="password" id="pw-confirm" data-confirm="pw-new" autocomplete="new-password" required>
<button type="submit">Change password</button>
<p class="form-status" role="status"></p>
</form>`,
  "narrow",
)}${panel(
  "Authenticator app",
  html`<details><summary>Move recovery to a new phone or app</summary>
<form method="post" action="/settings/authenticator" data-derive data-username="${user.username}">
${authenticatorFields(newSecretB32, user.username)}
<label for="pw-current-2">Current password</label>
<input type="password" id="pw-current-2" data-key="current_key" autocomplete="current-password" required>
<button type="submit">Switch authenticator</button>
<p class="form-status" role="status"></p>
</form></details>`,
  "narrow",
)}${panel(
  "Sessions",
  html`<p>Signed in on a computer you don't use any more? This signs you out on every device, including this one.</p>
<form method="post" action="/settings/signout-all"><button class="secondary" type="submit">Sign out everywhere</button></form>`,
  "narrow",
)}`)}
${section("your-data", "Your data", html`${parts.spaces}${parts.deleteAll}`)}`,
    { script: true },
  );
}

export function profileSettingsPage(user: SessionUser, fields: { displayName: string; headline: string; mood: string }, birthday: Html, error?: string, saved = false, picture?: Html): Html {
  return page("Profile details", user, html`${picture ? panel("Profile picture", picture, "narrow") : ""}${panel("Your details", html`
    
    ${errorLine(error)}${saved && !error ? html`<p class="ok" role="status">Your profile details are saved.</p>` : ""}
    <p>Your username <b>${user.username}</b> can't change. Your display name can.</p>
    <form method="post" action="/settings/profile">
      <label for="display-name">Display name</label><input id="display-name" name="display_name" value="${fields.displayName}" maxlength="40" required>
      <label for="headline">Headline <span class="hint">(optional, 160 characters)</span></label><input id="headline" name="headline" value="${fields.headline}" maxlength="160">
      <label for="mood">Mood <span class="hint">(optional, 60 characters)</span></label><input id="mood" name="mood" value="${fields.mood}" maxlength="60">
      ${birthday}
      <p class="hint">These show at the top of your profile. Your design stays the same.</p>
      <button type="submit">Save details</button>
    </form><p><a href="/u/${user.username}">View your profile</a></p>`, "narrow")}`, { photos: !!picture });
}

export interface InviteRow {
  id: number;
  note: string;
  created_at: number;
  expires_at: number;
  used_at: number | null;
  used_by_name: string | null;
  created_by_name: string | null;
}
export interface UserRow {
  username: string;
  display_name: string;
  is_admin: number;
  can_invite: number;
  created_at: number;
  invited_by_name: string | null;
}

const day = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);

export function adminPage(
  user: SessionUser,
  invites: InviteRow[],
  users: UserRow[],
  stats: DailyStatRow[],
  settings: Record<string, number>,
  now: number,
  audio: AudioUsage,
  audioStorageAvailable: boolean,
  newLink?: string,
  error?: string,
  hourly: HourlyStatRow[] = [],
): Html {
  const mib = (bytes: number) => (bytes / (1024 * 1024)).toFixed(2);
  const audioPct = audio.bytes / (settings.audio_budget_mib * 1024 * 1024) * 100;
  return page(
    "Admin",
    user,
    html`${errorLine(error)}
<nav class="settings-menu" aria-label="Admin sections"><a href="#invites">Invites</a> <a href="#members">Members</a> <a href="#settings">Profile scripts</a> <a href="#media-settings">Media limits</a> <a href="#embed-settings">Embed sites</a> <a href="#activity">Activity</a> <a href="#tools">Tools</a></nav>
${newLink ? newLinkPanel(newLink) : ""}
<div id="invites">${panel(
  "Invite someone",
  html`<form method="post" action="/admin/invites">
<label for="note">Who is it for? <span class="hint">(only admins and you see this)</span></label>
<input type="text" id="note" name="note" maxlength="80">
<label for="days">Expires after (days)</label>
<input type="number" id="days" name="days" value="7" min="1" max="30">
<button type="submit">Create invite link</button>
</form>`,
  "narrow",
)}
${panel("Invites", inviteTable(invites, now, "/admin/invites/revoke", true))}</div>
<section class="panel" id="members"><h1>Members (${users.length})</h1><div class="body">
<p class="muted">Inviters can make up to 3 open invite links at a time (10 every 30 days) from their Invite page. Turning it off deletes their unused links.</p>
<table><thead><tr><th>Username</th><th>Name</th><th>Invited by</th><th>Joined</th><th>Can invite</th></tr></thead><tbody>${users.map(
  (u) => html`<tr><td><a href="/u/${u.username}">${u.username}</a></td><td>${u.display_name}</td><td>${u.invited_by_name ?? ""}</td><td>${day(u.created_at)}</td><td>${
    u.is_admin
      ? "Admin"
      : html`<form method="post" action="/admin/inviter"><input type="hidden" name="username" value="${u.username}"><input type="hidden" name="on" value="${u.can_invite ? "0" : "1"}"><button class="secondary small" type="submit">${u.can_invite ? "Inviter: turn off" : "Make inviter"}</button></form>`
  }</td></tr>`,
)}</tbody></table></div></section>
<section class="panel" id="settings"><h1>Profile scripts</h1><div class="body">
<p class="muted">Limits for Lua profile scripts and games. Changes apply to the next page view; every value is kept within a safe range.</p>
<form method="post" action="/admin/settings" class="settings-form">${SCRIPT_SETTINGS.map((s) =>
  s.kind === "boolean"
    ? html`<label class="check"><input type="checkbox" name="${s.key}" value="1"${settings[s.key] ? html` checked` : ""}> ${s.label}</label><p class="hint">${s.hint}</p>`
    : html`<label for="set-${s.key}">${s.label}</label><input type="number" id="set-${s.key}" name="${s.key}" value="${settings[s.key]}" min="${s.min}" max="${s.max}"><p class="hint">${s.hint}</p>`,
)}<button type="submit">Save settings</button></form></div></section>
<section class="panel" id="media-settings"><h1>Media limits</h1><div class="body">
<p><b>Audio storage:</b> ${mib(audio.bytes)} / ${settings.audio_budget_mib} MiB reserved (${audioPct.toFixed(1)}%). ${audio.tracks - audio.pending} ready tracks (${mib(audio.readyBytes)} MiB); ${audio.pending} pending reservations.</p>
<progress aria-label="Audio budget reserved" value="${Math.min(100, Math.max(0, audioPct))}" max="100"></progress>
${audioPct >= 100 ? html`<p class="error" role="status">The configured audio budget is full or exceeded. New uploads will be blocked; existing tracks are not deleted.</p>` : ""}
<p class="hint">${audioStorageAvailable ? "R2 is available." : "R2 is not available; uploads are unavailable regardless of the settings below."} Counts reflect D1 reservations, not measured total R2 storage or photo usage. MP3 only. Lower limits never remove existing tracks.</p>
<form method="post" action="/admin/media-settings" class="settings-form">${MEDIA_SETTINGS.map(s => s.kind === "boolean"
  ? html`<label class="check"><input type="checkbox" name="${s.key}" value="1"${settings[s.key] ? html` checked` : ""}> ${s.label}</label><p class="hint">${s.hint}</p>`
  : html`<label for="set-${s.key}">${s.label}</label><input type="number" id="set-${s.key}" name="${s.key}" value="${settings[s.key]}" min="${s.min}" max="${s.max}" required><p class="hint">${s.hint}</p>`)}<button type="submit">Save media settings</button></form></div></section>
<section class="panel" id="embed-settings"><h1>Embed sites</h1><div class="body">
<p class="muted">Turn a site off to hide its players on every profile at once. Saved embeds are kept, so turning the site back on brings them back.</p>
<form method="post" action="/admin/embed-settings" class="settings-form">${EMBED_SETTINGS.map((s) => html`<label class="check"><input type="checkbox" name="${s.key}" value="1"${settings[s.key] ? html` checked` : ""}> ${s.label}</label><p class="hint">${s.hint}</p>`)}<button type="submit">Save embed sites</button></form></div></section>
<section class="panel" id="activity"><h1>Activity</h1><div class="body">${activityPanel(hourly, now)}</div></section>
${panel(
  "Last 7 days, by counter",
  stats.length
    ? html`<p class="muted">Daily counters only, no per-person tracking. The weekly report on GitHub flags anything unusual.</p>
${dailyTable(stats, now)}`
    : html`<p class="muted">Nothing counted yet.</p>`,
)}
<section class="panel" id="tools"><h1>Tools</h1><div class="body"><ul class="tool-list">
<li><a href="/admin/trace">Photo trace</a>: find who first uploaded a picture, from a link, a picture address, a fingerprint or the file.</li>
<li><a href="/admin/diagnostics">Editor diagnostics</a>: editor errors and UX signals from members' sessions.</li>
</ul></div></section>`,
  );
}

export function profilePage(
  user: SessionUser,
  owner: { username: string; display_name: string; picture?: string | null; birthdayToday?: boolean },
  frameSrc: string,
  sandbox: string,
  friend: Html,
  scripted = false,
  stealable = false,
  source = false,
  block: Html = html``,
  iBlocked = false,
  welcome = false,
): Html {
  const mine = user.username === owner.username;
  // One slim line in the site bar: who this is (with their pages in a small menu) and the main action.
  const line = html`<div class="bar-profile">${owner.picture ? html`<img class="avatar" src="${owner.picture}" alt="">` : ""}<details class="nav-menu profile-menu"><summary class="nav"><h1>${owner.display_name}</h1></summary><div class="menu-panel" role="group" aria-label="${owner.display_name}">
<span class="menu-fine">ourspace/${owner.username}</span>
<a href="/friends/of/${owner.username}">Friends</a>
<a href="/u/${owner.username}/photos">Photos</a>
<a href="/u/${owner.username}/blog">Blog</a>
<a href="/u/${owner.username}/comments">Comments</a>
${source ? html`<a href="/u/${owner.username}/source" title="${stealable ? "See how this page is made, and steal boxes for your own" : "See what visitors see in View source"}">View source</a>` : ""}
${mine ? html`<a class="phone-only" href="/edit">Design my profile</a><a href="/settings/profile">Profile details</a>` : html`<a class="phone-only" href="/messages/${owner.username}">Send Message</a>${block}`}
</div></details>${owner.birthdayToday ? html`<span class="birthday-today" title="Birthday today!">🎂</span>` : ""}
${mine ? html`<a class="button small bar-action" href="/edit">Design my profile</a>` : iBlocked ? block : html`${friend}<a class="button small bar-action" href="/messages/${owner.username}">Send Message</a>`}</div>`;
  return page(
    owner.display_name,
    user,
    html`<iframe class="profile-frame" src="${frameSrc}" title="${owner.display_name}'s profile"
  sandbox="${sandbox}"${scripted ? html` data-scores="/u/${owner.username}/scores" data-via="${owner.username}"` : ""}
  allow="encrypted-media; picture-in-picture; fullscreen; autoplay"
  referrerpolicy="no-referrer" loading="eager"></iframe>${welcome
    ? html`<div class="welcome-toast" role="status"><b>Your profile is live!</b> <a class="button small" href="/edit">Design it more</a> <a class="button small secondary" href="/">Go to Home</a> <a href="/u/${owner.username}" class="close" aria-label="Close">×</a></div>`
    : ""}`,
    { script: scripted, bodyClass: "profile-view", barExtra: line },
  );
}

/** Comments live on their own page: the profile frame can't hold a form. */
export function commentsPage(user: SessionUser, owner: { username: string; display_name: string }, panel: Html): Html {
  return page(
    `${owner.display_name}'s comments`,
    user,
    html`<p><a href="/u/${owner.username}">&larr; Back to ${owner.display_name}'s profile</a></p>
${panel}`,
  );
}

/** The live editor. Same layout and element ids as playground/template.html; the app is server/site/editor/app.ts. */
export function editorPage(user: SessionUser, contentOrigin = "", starter = false): Html {
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Edit your profile | OurSpace</title>
<link rel="stylesheet" href="/static/editor.css?v=${ASSET_VERSION}">
<script src="/static/editor.js?v=${ASSET_VERSION}" defer></script>
</head>
<body class="editor-page" data-content-origin="${contentOrigin}">
<nav class="site-bar" aria-label="Main"><a href="/"><b>OurSpace</b></a>${navLinks(user)}</nav>
<header class="band">
  <div class="head">
    <div>
      <h1>Edit your <b>profile</b></h1>
      <p>Drag things around and make it yours. Nothing goes live until you press Save.</p>
    </div>
    <div class="controls">

      <button type="button" id="undo" class="edit-only" disabled title="Undo (Ctrl+Z)">Undo</button>
      <button type="button" id="redo" class="edit-only" disabled title="Redo (Ctrl+Y)">Redo</button>
      <button type="button" id="live" aria-pressed="false" title="Hide the editor and see your profile as visitors will (Esc to go back)">Preview</button>
      <button type="button" id="save" class="primary" title="Publish (Ctrl+S)">Save profile</button>
      <a id="start-over" class="start-over edit-only" href="/welcome" title="Answer a few questions and pick a new look">Start from scratch</a>

      <span id="save-state" class="save-state" role="status">Loading your profile…</span>



      <details class="layout-tools edit-only"><summary>Files</summary><div class="layout-tools-inner">
      <button type="button" id="download" class="edit-only" title="Download a copy of this layout as a file">Download a copy</button> <button type="button" id="load" class="edit-only">Open a layout file</button> <input type="file" id="load-file" accept=".json,application/json" hidden>
      <span id="version" class="version"></span></div></details>
    </div>
  </div>
</header>
<main class="band">
${starter ? html`<p class="setup-nudge">New here? <a href="/welcome">Answer a few questions</a> and we'll fill in your profile for you.</p>` : ""}
  <div class="phone-tabs" role="group" aria-label="Show on this screen"><button type="button" id="phone-edit" aria-pressed="true">Edit</button><button type="button" id="phone-preview" aria-pressed="false">Preview</button></div>
  <div class="work">
    <section class="editor" aria-label="Editor">
      <div class="mode-switch" role="group" aria-label="Editing mode">
        <button type="button" id="tab-design" aria-pressed="true" aria-controls="pane-design">Design</button>
        <button type="button" id="mode-code" aria-pressed="false">Code</button>
      </div>
      <div id="code-tools" hidden>
        <label class="design-picker code-picker">Inspect source for <select id="code-target"><option value="">Whole profile</option></select></label>
        <div class="tabs" role="tablist" aria-label="Code tools">
        <button role="tab" id="tab-css" aria-controls="pane-css" aria-selected="true">CSS</button>
        <button role="tab" id="tab-html" aria-controls="pane-html" aria-selected="false">HTML</button>
        <button role="tab" id="tab-script" aria-controls="pane-script" aria-selected="false">Script</button>
        <button role="tab" id="tab-boxes" aria-controls="pane-boxes" aria-selected="false">Boxes</button>
        <button role="tab" id="tab-msg" aria-controls="pane-msg" aria-selected="false">Checks <span class="badge" id="msg-count" hidden>0</span></button>
        <button role="tab" id="tab-out" aria-controls="pane-out" aria-selected="false">Output</button>
        </div>
      </div>
      <div id="pane-design" role="region" aria-labelledby="tab-design"><div id="design-panel" class="design-panel"><p class="insp-note">Loading visual editor…</p></div></div>
        <div id="pane-css" role="tabpanel" aria-labelledby="tab-css" hidden><p class="panel-note">The Design tab and this CSS stay in sync. A rule like <code>#about { color: purple; }</code> shows up in that box's style controls.</p><div class="script-bar"><span id="css-target-hint"></span><button type="button" id="css-jump">Find rule</button><button type="button" id="css-add-rule">Add rule</button><label for="css-breakpoint">Breakpoint</label><select id="css-breakpoint"><option value="640">Phone (640px)</option><option value="900">Tablet (900px)</option><option value="1200">Laptop (1200px)</option></select><button type="button" id="css-responsive">Add responsive rule</button></div><textarea id="css" spellcheck="false" aria-label="Your CSS"></textarea></div>
        <div id="pane-html" role="tabpanel" aria-labelledby="tab-html" hidden>
          <p class="panel-note">Edit a box's HTML. Scripts and forms aren't allowed here (use the Script tab for scripts).</p>
          <label for="html-field">HTML field</label><select id="html-field"></select><label for="html-node">Element</label><select id="html-node"><option value="">Whole field</option></select><div class="script-bar" id="html-tools"></div>
          <textarea id="html-source" spellcheck="false" aria-label="HTML source"></textarea>
          <p id="html-hint" class="panel-note" role="status"></p>
          <p class="panel-note">Headings, lists, tables, images and links all work. Anything removed shows up under Checks.</p>
        </div>
      <div id="pane-script" role="tabpanel" aria-labelledby="tab-script" hidden>
        <div class="script-bar">
          <select id="script-starter" aria-label="Add a starter script"><option value="">Add a starter script…</option></select>
          <button type="button" id="script-run" title="Run your script in the preview, the way visitors will see it">▶ Run in preview</button>
        </div>
        <textarea id="script" spellcheck="false" aria-label="Your Lua script" placeholder="-- Your Lua script goes here. Pick a starter above to see how it works."></textarea>
        <p id="script-status" class="panel-note" role="status"></p>
        <details class="script-help panel-note"><summary>What scripts can do</summary>
          <p>Scripts are written in <a href="https://www.lua.org/pil/contents.html" target="_blank" rel="noopener">Lua</a> and can only touch your own boxes, found by their Name (in the Design tab). Any box can have its own script (pick it under "Script for", or use "Add a script to this box" in the Design tab), and all of them run side by side. In a box's script, <code>self</code> is that box.</p>
          <ul>
            <li><code>local b = box("name")</code> then <code>b:move_to(x, y, { time = 0.5, ease = "bounce" })</code>, <code>b:move_by(dx, dy)</code>, <code>b:spin(deg, time)</code>, <code>b:scale(n, time)</code>, <code>b:fade(to, time)</code>, <code>b:show()</code>, <code>b:hide()</code></li>
            <li><code>b:set_text("hi")</code>, <code>b:set_image(2)</code> (shows the 2nd picture in the box), <code>b:set_style("color", "hotpink")</code>, <code>b:bounds()</code></li>
            <li><code>b:on("click" | "hover" | "leave", function(b) ... end)</code>, <code>on_key(function(key) ... end)</code>, <code>mouse()</code>, <code>page_size()</code>, <code>all_boxes()</code> (every box on the profile, top to bottom)</li>
            <li><code>after(seconds, fn)</code>, <code>every(seconds, fn)</code>, <code>cancel(id)</code>, <code>random(a, b)</code>, <code>now()</code>, <code>print(...)</code></li>
            <li><code>scores.submit(n)</code> sends a score to your High scores box; <code>scores.on_update(fn)</code>, <code>scores.top()</code></li>
            <li>Shared with friends: put <code>--@space name board</code> (or <code>store</code>, or <code>counter</code>) at the top of a script to host a shared space. A friend puts <code>--@join yourname/name</code> at the top of theirs; only friends' profiles can join. Then <code>local s = space()</code>. Boards: <code>s:submit(n)</code>, <code>s:top()</code>. Stores: <code>s:set(key, value)</code> (each visitor writes only their own entries; <code>nil</code> removes one), <code>s:get(key)</code>, <code>s:mine(key)</code>, <code>s:entries()</code>. Counters: <code>s:add(n)</code>, <code>s:value()</code>. All: <code>s:on_change(fn)</code>. Set a High scores box's "Shared board" to show a board. Visitors press Join before anything of theirs is saved on a board or store.</li>
            <li>Start a script with <code>--@interactable</code> to make visitors press Play first. On a box's script, the Play button covers that box; add a box name, like <code>--@interactable game</code>, to put it on another box.</li>
            <li>Like a box you made? "Save to My boxes" in the Design tab keeps it, script and all, to add again later.</li>
          </ul>
          <p>Scripts can't reach the internet, other pages or anyone's account, and one that runs too long is paused.</p>
        </details>
        <form method="post" action="/scores/clear" class="panel-note"><button type="submit" class="secondary">Clear my high scores</button></form>
        <form method="post" action="/spaces/clear" class="panel-note"><label>Clear a shared space you host: <input name="name" required pattern="[a-z][a-z0-9-]{0,31}" maxlength="32" placeholder="starboard" aria-label="Board name"></label> <button type="submit" class="secondary">Clear it</button></form>
      </div>
      <div id="pane-boxes" role="tabpanel" aria-labelledby="tab-boxes" hidden>
        <p class="panel-note">The boxes on your profile: type, placement, settings and styles.</p>
        <textarea id="boxes" spellcheck="false" aria-label="Boxes"></textarea>
      </div>
      <div id="pane-msg" role="tabpanel" aria-labelledby="tab-msg" hidden>
        <p class="panel-note">What was removed or changed, and why.</p>
        <ol id="messages"></ol>
      </div>
      <div id="pane-out" role="tabpanel" aria-labelledby="tab-out" hidden>
        <p class="panel-note">The CSS visitors actually get: scoped to <code>.sc-root</code>, files served by OurSpace itself.</p>
        <pre id="output"></pre>
      </div>
    </section>
    <section class="stage" aria-label="Preview">
      <div class="stage-bar">
        <b>Preview</b>
        <button type="button" id="edit-design" class="edit-only">Box settings</button>
        <button type="button" id="open-checks" class="edit-only">Checks <span id="stage-check-count" class="badge" hidden></span></button>
        <span id="design-mode-hint" class="edit-only" aria-live="polite">Click a box to edit.</span>
        <div class="views" role="group" aria-label="Preview size">
          <button type="button" data-view="fit" aria-pressed="true" title="Shrink the whole profile to fit">Fit</button>
          <button type="button" data-view="actual" aria-pressed="false" title="Actual size">100%</button>
          <button type="button" data-view="phone" aria-pressed="false" title="How it looks on a phone">Phone</button>
        </div>
        <label><input type="checkbox" id="autoplay"> Visitor allows autoplay</label>
        <p id="status">Loading…</p>
      </div>
      <div class="frame-outer" id="frame-outer">
        <div class="frame-wrap" id="frame-wrap">
          <iframe id="preview" sandbox="allow-same-origin" scrolling="no" title="Profile preview"></iframe>
          <div id="overlay" class="overlay" aria-hidden="true"></div>
        </div>
        <!-- The script preview runs scripts, so it gets its own opaque-origin frame (no allow-same-origin). -->
        <iframe id="script-preview" sandbox="allow-scripts" title="Profile preview with your script running" hidden></iframe>
      </div>
    </section>
  </div>
  <div class="notes">
    <p><b>Shortcuts:</b> <code>glitter</code>, <code>rounded</code>, <code>text-glow</code>, <code>box-glow</code>, <code>blink</code>, <code>rainbow-text</code>, <code>scroll-box</code>. Box types work as selectors (<code>top8</code>, <code>blurbs</code>, <code>music-player</code>) and box ids as <code>#song</code>.</p>
    <p><b>Songs and pictures:</b> upload them in <a href="/u/${user.username}/photos" target="_blank" rel="noopener">Photos</a> and <a href="/audio" target="_blank" rel="noopener">Music</a>, then pick them in a Picture or Music player box. A direct link to a file (.mp3, .png, .gif) works too.</p>
    <p><b>Videos and songs</b> from YouTube, Spotify, SoundCloud and more load when a visitor presses play.</p>
    <p><b>Links</b> to your other socials are fine. Shop and donation links get removed when you save.</p>
  </div>
</main>
<dialog id="check-dialog" aria-labelledby="check-title">
  <h2 id="check-title">Layout check</h2>
  <p id="check-headline"></p>
  <ul id="check-lines"></ul>
  <div class="dialog-actions">
    <button type="button" id="check-cancel">Close</button>
    <button type="button" id="check-open" class="primary">Open it</button>
  </div>
</dialog>
</body>
</html>`;
}

export function comingSoonPage(user: SessionUser, title: string, what: string): Html {
  return page(title, user, panel(title, html`<p>${what}</p><p class="muted">Coming in a later testbed stage.</p>`, "narrow"));
}

export function messagePage(user: SessionUser | null, title: string, message: string): Html {
  return page(title, user, panel(title, html`<p>${message}</p><p><a href="/">Back to the front page</a></p>`, "narrow"));
}

/** /privacy and /terms: one of the documents in docs/, rendered by legal.ts. */
export function legalPage(user: SessionUser | null, doc: { title: string; body: Html }): Html {
  return page(doc.title, user, panel(doc.title, html`<div class="legal">${doc.body}</div>`));
}
