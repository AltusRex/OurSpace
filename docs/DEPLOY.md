# Running the OurSpace testbed

The testbed is two Cloudflare Workers and one D1 database, all on the free plan:

| Piece | Name | What it does |
| --- | --- | --- |
| Site Worker | `ourspace` | Pages, sign-in, invites, admin (`server/site`) |
| Content Worker | `ourspace-content` | Serves profile documents on a separate origin (`server/content`) |
| D1 database | `ourspace` | Everything else (`migrations/`) |
| R2 bucket | `ourspace-photos` | Members' uploaded photos (created by the deploy) |

Every push to `main` runs `.github/workflows/deploy.yml`, which applies new migrations and
deploys both Workers. It skips itself until the setup below is done.

## One-time setup

You need a free Cloudflare account. All of this is clicks in two dashboards.

1. **Find your workers.dev subdomain.** In the Cloudflare dashboard, open
   *Compute (Workers) > Workers & Pages*. The subdomain is shown on the right (for example
   `writer.workers.dev`). Your two addresses will be:
   - site: `https://ourspace.<subdomain>.workers.dev`
   - content: `https://ourspace-content.<subdomain>.workers.dev`
2. **Create the database.** *Storage & Databases > D1 SQL Database > Create*, name it
   `ourspace`. Copy its **Database ID**.
3. **Create an API token.** *My Profile > API Tokens > Create Token*, start from the
   **Edit Cloudflare Workers** template, then add the permission *Account > D1 > Edit*.
   Copy the token. Also copy your **Account ID** (on the Workers & Pages page).
4. **Make two random secrets** on your PC (Node is already installed):
   ```
   node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
   ```
   Run it twice. The first output is `AUTH_SECRET`, the second is `BOOTSTRAP_INVITE`.
   **Never change `AUTH_SECRET` once people have accounts**: stored passwords and
   authenticator keys depend on it, so changing it locks everyone out.
5. **Add them to GitHub.** In the repo, *Settings > Secrets and variables > Actions*:
   - **Secrets** tab: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `AUTH_SECRET`,
     `BOOTSTRAP_INVITE`
   - **Variables** tab: `D1_DATABASE_ID`, `SITE_ORIGIN` (the site address from step 1),
     `CONTENT_ORIGIN` (the content address from step 1)
6. **Deploy.** *Actions > Deploy > Run workflow* (or merge anything to `main`).
7. **Make your admin account.** Open `<SITE_ORIGIN>/join/<BOOTSTRAP_INVITE>`. That link only
   works while there are no accounts, so it's dead as soon as you've used it. You can delete
   the `BOOTSTRAP_INVITE` secret afterwards.
8. **Invite people** from `/admin`. Each link works once and expires after the days you pick.

## Turning on photos (R2)

Photo uploads need Cloudflare R2. The free allowance is 10 GB of storage, which is plenty for
the testbed, but Cloudflare asks for a payment method before it turns R2 on. Until then the site
works and the photo pages say photos aren't switched on yet.

1. In the Cloudflare dashboard, open *Storage & Databases > R2 Object Storage* and follow the
   prompts to enable R2 (the free plan is enough).
2. Edit the API token from step 3 above (*My Profile > API Tokens*) and add the permission
   *Account > Workers R2 Storage > Edit*.
3. Re-run *Actions > Deploy*. The "Photo bucket" step creates `ourspace-photos` and both Workers
   get it. If that step shows a warning, the message says what's missing.

Uploaded pictures have their location and camera details removed before they're stored
(`server/shared/images.ts`), and get a fingerprint instead (`server/shared/fingerprint.ts`): an
encrypted tag naming the account that first uploaded the picture to OurSpace. Each photo gets its
own tag, so two photos can't be matched to the same account by comparing them. A re-uploaded
file keeps its original fingerprint. Admins read it at `/admin/trace`; it's derived from
`AUTH_SECRET`, one more reason never to change that secret. The trace page takes a photo link, a
picture address, a fingerprint or the picture file itself, and lists every copy still on the site. Deleting an account deletes its
photo files from R2 too.

## Running it on your own computer

```
npm run dev:db        # create the local database (once, and after new migrations)
npm run dev:site      # http://localhost:8787
npm run dev:content   # http://localhost:8788, in a second terminal
```

Local secrets go in `server/site/.dev.vars` and `server/content/.dev.vars` (both ignored by
git), with the same `AUTH_SECRET` in both:

```
AUTH_SECRET=<any 32+ random characters>
BOOTSTRAP_INVITE=<any 24+ random characters>   # site only
```

Then open `http://localhost:8787/join/<BOOTSTRAP_INVITE>`.

## How sign-in works (and why)

- **Invite-only sign-up**, username and password. Recovery is through an authenticator app
  (scanned at sign-up); there is no email.
- **The browser hashes the password** (PBKDF2-SHA256, 600,000 rounds) before sending it. The
  free plan allows 10 ms of CPU per request, and Workers cap PBKDF2 at 100,000 rounds, so a
  strong server-side hash doesn't fit. The server stores an HMAC of the browser's result with a
  secret pepper derived from `AUTH_SECRET`. A stolen database alone can't be cracked; with the
  pepper too, each guess still costs 600,000 rounds. Measured server CPU: about 0.5 ms per
  sign-in, about 4 ms for a page with a QR code.
- **Sessions** are random 256-bit tokens in a `__Host-` cookie (HttpOnly, Secure,
  SameSite=Lax). Only their SHA-256 is stored. Every form post must come from the site's own
  origin.
- **Lockouts:** 10 wrong passwords per username or 30 per address in 15 minutes locks for 15
  minutes; 5 wrong recovery codes locks recovery for an hour. Each authenticator code works once.
- **Authenticator keys** are encrypted in the database (AES-GCM, bound to the username).
- **Profiles** are only served to members: the site signs each profile frame's address for an
  hour, and the content Worker refuses unsigned requests.
- **Deleting a user row deletes everything they own** (foreign keys with `ON DELETE CASCADE`),
  ready for the instant delete-everything button.

## Profiles, the editor and media

- **`/edit`** is the playground editor wired to your real profile. The browser compiles for
  the instant preview; **Save** sends the layout to the server, which compiles it again with
  the real link checker and media proxy and publishes it. Unsaved work is kept in the browser.
- **Pictures and songs come from web addresses** (R2 uploads aren't on). At save time the site
  checks each address really is that kind of file and swaps it for a signed address on the
  content Worker (`/m/<kind>/<signature>/<address>`). The content Worker fetches the original
  when someone views the profile, checks the type and size again, and serves it (pictures are
  cached by Cloudflare; songs stream so seeking works). Visitors never contact the original
  site, and the proxy refuses any address that didn't go through a save.
- **Built-in art** (`media:stars`, `media:glitter`, `media:glitter-blue`, `media:me`) is served
  by the content Worker at `/s/<name>.svg`, so the templates look right without uploads.
- **Links** are checked at save time: every redirect is followed and each hop is compared with
  the blocklist (built-in list in `server/shared/links.ts` plus the `link_blocklist` table).
  Daily per-domain counts go to `link_stats`, with no user ids.
- **Embeds** (YouTube videos and playlists, Vimeo, Spotify, SoundCloud, Bandcamp, Mixcloud,
  Deezer, TikTok, Internet Archive) can be added. Admins can switch each site off on /admin;
  its players then show a note and leave the CSP. They can be added
  by pasting the link or the site's embed code; only the id is kept and the player address is
  rebuilt. A profile with an embed gets `allow-scripts allow-same-origin` on its frame, because
  a nested player can never have more permissions than the frame around it. The profile
  document itself still has `script-src 'none'`, lives on the cookieless content origin, and
  went through the sanitizer. Profiles without embeds keep the fully script-free sandbox.
- **Free plan CPU:** compiling a typical layout takes about 2 ms, well inside the 10 ms limit.

## Inviters, feedback and the weekly report

- **Inviters.** On /admin, "Make inviter" lets a member invite people from their own Invite
  page: up to 3 unused links at a time, 10 every 30 days, each lasting at most 7 days. Turning
  it off deletes their unused links.
- **Feedback.** Every page has a Feedback link. Notes are stored in D1, and
  `FEEDBACK_PUSH_TOKEN` enables immediate background posting as public GitHub issues.
  The recovery workflow runs every 30 minutes (subject to GitHub scheduling delays).
  Migration 0011 adds a random delivery key and expiring claim; retries look for the
  marker on existing issues before posting. The member's name is not included.
- **Analytics.** The site counts page views by route (never usernames), failures and a few
  events per day in `daily_stats`. /admin shows the last 7 days. Every Monday the same
  workflow files a "Testbed report" issue with heuristic flags (errors, confusing pages, a
  too-strict hustle filter, unused features).
- **Setup.** Nothing new: the workflow reuses the `production` environment's
  `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` and `D1_DATABASE_ID`. Run it by hand from
  Actions → Testbed report → Run workflow.

### Enable immediate feedback delivery

Create a fine-grained GitHub personal access token limited to AltusRex/OurSpace with
repository Issues read/write permission. Add it as the **production** Actions environment
secret `FEEDBACK_PUSH_TOKEN` (not a variable). The next deployment installs it only on
the site Worker. Without it, the D1 outbox and scheduled recovery still work. Never commit
the token or include it in logs. The existing feedback workflow uses its ephemeral
GITHUB_TOKEN, not this new credential.

## Editor diagnostics and UX signals

Migration `0009_editor_diagnostics.sql` adds anonymous daily groups for editor errors and
workflow outcomes. `/admin/diagnostics` shows error class, build commit, bundle position and
HTTP status when available, plus readiness, save, import and draft-restoration counts and
coarse duration buckets. The listener is best effort, first-party and limited to 10 distinct
errors and 100 UX events per editor page; the server caps daily totals at 1,000 errors and
5,000 UX events. Requests require a signed-in session and same-origin POST. No raw messages,
stack strings, member content or identifiers are accepted. Reports are private to admins;
the existing public weekly report does not export them. Seven UTC days are retained on access.
Review low completion and slow workflows as hypotheses, not matched sessions or proof of
confusion. Offline failures, a signed-out session, or an editor bundle that never loads may
prevent any report. Cloudflare Worker logs remain a separate source for server exceptions.
The site Worker also records caught server exceptions as anonymous error-class and fixed-route
groups; if D1 is unavailable or the Worker is terminated, this cannot persist the error.

## Profile management and audio library

Settings → Profile management (`/settings/profile`) lets members edit display name, headline and
mood independently of layout publishing. The username stays stable for login, links and recovery.
The editor's Your HTML tab edits existing Custom box and Blurbs fields using the same layout,
undo history, preview and save-time sanitizer. The profile shell and existing allowlists are unchanged.

Migration `0010_audio_tracks.sql` adds member-owned tracks in the existing R2 bucket under `audio/`.
Members upload from My audio (`/audio`), attest sharing rights, then refresh the editor audio library
and choose a track in a Music player box. The upload accepts only bounded MPEG Layer III frame
streams, removes ID3v1/v2 tags, and serves audio with a fixed MIME type and single-range support.
The defaults are five tracks of up to 8 MiB per member and 512 MiB aggregate audio reservations.
Admins can change these under Admin → Media limits: 1–20 tracks, 1–16 MiB per original file,
1–2048 MiB shared audio budget, and a new-upload switch. These are deliberately bounded,
separate from photo limits. The admin display reports D1-reserved and ready bytes, not total
R2 consumption. Lowering limits stops subsequent uploads without deleting existing tracks or
disabling playback. Failed or interrupted reservations remain visible
for removal; account deletion also removes audio objects. No additional bucket is required.
Frame validation is not a full audio decoder or copyright verification; some valid but unusual MP3
files may be refused. The system relies on members to upload only recordings they can share.

## Profile scripts (Lua)

- **What runs where.** A profile's Lua script runs in a Web Worker inside the sandboxed profile
  frame, on Fengari (Lua 5.3 in plain JavaScript, no `eval`). The content Worker serves the
  runtime at `/rt/lua-runtime.js`; `server/content/wrangler.toml` builds it before every deploy
  (`npm run build:runtime`, output in `server/content/public/`, not committed).
- **What a script can't do.** No network (`connect-src 'none'`), no cookies or storage (the
  frame keeps its opaque origin unless the profile also has an embed), no `load`/`require`, and
  no access to the visitor. It can only move, change and listen to its own profile's boxes,
  and every command is checked again in the frame. Each callback has an instruction budget,
  strings are capped at 1 MB, and a script that keeps failing is paused with a note.
- **Scripts on boxes.** Besides the profile-wide script, any box can have its own script
  (`script` on the box in the layout), which sees that box as `self`. Each script runs in its
  own Lua state inside the same worker, so one paused script doesn't stop the others. They
  share one size budget and a count limit (/admin → Settings).
- **My boxes.** "Save to My boxes" stores a box (with its children, style and script) on the
  member's account in `saved_boxes` (migration `0007`), up to 50 boxes of 64 KB each. Saved
  boxes are private and only reach a profile by being added to a layout and saved.
- **`--@interactable`.** A script with this comment line waits for the visitor to press Play.
  `--@interactable game` covers the box named `game` with the Play button; without a name the
  button sits at the bottom centre of the window.
  Scripts also wait for Play when the visitor prefers reduced motion.
- **High scores.** `scores.submit(n)` goes frame → profile page → `POST /u/<name>/scores` as
  the signed-in visitor. Each visitor keeps their best score per profile, under their display
  name. Owners clear their board from the editor's Script tab.
- **Shared boards (connected scripts, phase 1).** A host's script line `--@space starboard board`
  opens a board when the profile is saved (`spaces`, migration `0014`); a friend's
  `--@join host/starboard` pairs their profile with it (`space_members`), only while the two are
  friends. In Lua, `space()` gives a handle with `submit`, `top` and `on_update`; the engine
  refuses spaces the header didn't declare, and Lua never learns who the visitor is. A score goes
  frame → profile page → `POST /spaces/submit` with the page's owner as `via`. The first time on
  a board, the server answers 428 and the page (site origin, outside the profile's reach) asks
  the visitor to Join; nothing is saved before they do (`space_players`). Pairing, friendship
  and blocks are checked again on every score. Removing the `--@space` line closes the board but
  keeps its scores. /admin → Settings: shared boards on or off, boards per profile, boards
  joined per profile, profiles per board. Design: the "Connected Lua scripts" doc.
- **Shared stores and counters (phase 2).** `--@space name store` and `--@space name counter`
  work like boards. Stores (`space_entries`, migration `0016`) hold small text, number or
  true/false values; each visitor writes only their own entries, newest first, with no names
  given to scripts (`mine` marks the reader's own). Store writes need a Join, go through the
  anti-hustle check, and stop at the per-store and per-visitor caps. Counters (`spaces.counter`)
  move 1 to 100 at a time and keep nothing about who added, so they need no Join. Writes go to
  `POST /spaces/write`; the profile page refreshes stores and counters from `GET /spaces/read`
  every few seconds while it's visible. Members leave and remove their entries in Settings.
  New settings: writes per minute, entries per store, value size, seconds between refreshes.
- **Limits are settings.** /admin → Settings changes them live, with safe ranges: scripts on
  or off for the whole site, friends needed to unlock scripting (0 = everyone; admins and
  inviters always can), script size, steps per callback, errors before pausing, timers,
  flashes per second, and score submissions per hour.
- **Setup.** Migration `0004` adds the `scores` and `site_settings` tables; the deploy workflow
  applies it. Nothing else to configure.
