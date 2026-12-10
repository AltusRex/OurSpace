# OurSpace

A social network in the spirit of 2005-era MySpace: real profile customization, real friends,
no ads, no data selling, and no hustle.

This repository holds **SpaceCSS**, the profile customization engine, and the start of the
**testbed**: an invite-only site on Cloudflare Workers with sign-in, invites and
authenticator-app recovery. See [docs/DEPLOY.md](docs/DEPLOY.md) to run it.

## SpaceCSS in one paragraph

People customize their profile with normal CSS (plus a few friendly shortcuts like
`glitter: url(...)` and `text-glow: hotpink`), custom HTML, and boxes such as a Top 8, a music
player and video embeds. A drag-and-drop editor lets people place boxes anywhere at any size,
and writes to the same layout document as the CSS editor.
Everything is compiled at save time into CSS and HTML that are safe to serve, then rendered
inside a sandboxed, cookieless frame on a separate domain. Visitors' browsers only ever load
from OurSpace's own servers.

## Try it

**No install needed:** download the repo (Code, then Download ZIP on GitHub), unzip it and
double-click `playground/index.html`. It opens in any browser. The Design tab is the
drag-and-drop editor: click a box to edit it, drag to move, pull the handles to resize. Save
layout downloads your layout as a file; Open layout checks it against the current version
before loading it. Preview hides the editor and shows the profile as visitors will see it;
the Fit, 100% and Phone buttons change the preview size.

**Profile Builder:** double-click `builder/index.html` for the full development suite. It is
the playground's editor plus what you need to plan and test a profile offline: Lua scripts
really run in the preview (Run scripts, or Ctrl+Enter) with a Console for `print()` output,
errors and shared-space writes; the File tab edits the whole `.ourspace.json` as code; the Test
data tab changes the pretend member (brand new, popular, long names, shared spaces); snapshots
keep versions in your browser; and Export page saves the rendered profile as one HTML file. It
uses the site's own compiler, sanitizer and Lua runtime, so it follows the same rules.

**For development** (Node.js 22+):

```bash
npm install            # also sets up the git hook that keeps the playground built
npm run check          # type checks, tests (incl. CSS/HTML attack corpora and sign-in), playground build
```

The built playground is committed on purpose and must be rebuilt before every commit. See
[CONTRIBUTING.md](CONTRIBUTING.md).

## Layout

| Path | What it is |
| --- | --- |
| `src/model.ts` | The Layout document shared by every editor |
| `src/css.ts` | The SpaceCSS compiler |
| `src/html.ts` | The HTML sanitizer for blurbs and custom boxes |
| `src/containers.ts` | The container registry: every kind of box, with its settings schema |
| `src/compile.ts` | `compileLayout()`: the single save-time pipeline |
| `src/render.ts` | Per-view rendering, CSP and response headers |
| `src/hooks.ts` | Where the platform plugs in media re-hosting and link checking |
| `playground/` | A live editor to try layouts and attacks (`index.html` and `playground.js` are built; edit `template.html` and the `.ts` files) |
| `builder/` | The Profile Builder, a standalone dev suite for layout files (`index.html` and `builder.js` are built; edit `template.html` and the `.ts` files) |
| `server/site/` | The main site Worker: pages, sign-in, invites, admin |
| `server/content/` | The user-content Worker: serves profiles on a separate origin |
| `server/shared/` | Passwords, sessions, authenticator codes, signed frame URLs |
| `migrations/` | The D1 database schema |
| `docs/DESIGN.md` | How it works, the security model, and what comes next |
| `docs/DEPLOY.md` | Setting up Cloudflare, deploying, and running the testbed locally |
| `docs/PRIVACY.md`, `docs/TERMS.md` | The site's Privacy Policy and Terms of Service (served at `/privacy` and `/terms`) |

## Usage

```ts
import { compileLayout, renderProfileDocument, profileHeaders } from "spacecss";

// At save time (async: copies images, checks links):
const compiled = await compileLayout(layoutFromEditor, {
  mediaOrigin: "https://media.ourspace.example",
  hooks: { rehostAsset, checkLink },
  outbound: (url) => `https://ourspace.example/out?u=${encodeURIComponent(url)}`,
});
// Show compiled.diagnostics to the author. Store `compiled`.

// At view time (fast, synchronous), served from the user-content domain:
const html = renderProfileDocument(compiled, profileData, { mediaOrigin, viewer: { allowAutoplay } });
const headers = profileHeaders(compiled, mediaOrigin, "https://ourspace.example");
```

## License

OurSpace is **source-available**: the code is public so you can read it, learn from it and help
improve it, under the [PolyForm Shield License 1.0.0](LICENSE.md). You may not use it to run a
competing site or product, such as your own copy of OurSpace, even for free. The OurSpace and
SpaceCSS names aren't licensed. Contributions are welcome under the terms in
[CONTRIBUTING.md](CONTRIBUTING.md#license-and-contributions). Bundled open-source packages keep
their own licenses: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

The site's [Privacy Policy](docs/PRIVACY.md) and [Terms of Service](docs/TERMS.md) live in
`docs/` and are served at `/privacy` and `/terms`.
