# OurSpace

A social network in the spirit of 2005-era MySpace: real profile customization, real friends,
no ads, no data selling, and no hustle.

This repository currently holds **SpaceCSS**, the profile customization engine. It's the
riskiest and most distinctive piece of the platform, so it's being built and proven first.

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

**For development** (Node.js 22+):

```bash
npm install            # also sets up the git hook that keeps the playground built
npm run check          # type check, 97 tests (incl. CSS and HTML attack corpora), playground build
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
| `docs/DESIGN.md` | How it works, the security model, and what comes next |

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
