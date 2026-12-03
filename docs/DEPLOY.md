# Running the OurSpace testbed

The testbed is two Cloudflare Workers and one D1 database, all on the free plan:

| Piece | Name | What it does |
| --- | --- | --- |
| Site Worker | `ourspace` | Pages, sign-in, invites, admin (`server/site`) |
| Content Worker | `ourspace-content` | Serves profile documents on a separate origin (`server/content`) |
| D1 database | `ourspace` | Everything else (`migrations/`) |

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
