# SpaceCSS design

## Goals

1. **Bleeding-edge customizability.** Anything CSS can do, a profile can do: animations,
   grid, filters, blend modes, custom fonts, `:has()`, container queries. Old MySpace layouts
   should mostly paste in and work.
2. **Two ways in, one model.** Raw CSS for people who code; a drag-and-drop editor for
   everyone else. Both write the same `Layout` document, so a person can start visually and
   drop into CSS later, or the other way round.
3. **Security that doesn't depend on any single layer being perfect.**

## The Layout document (`src/model.ts`)

```
Layout
├── theme        tokens → CSS custom properties (--bg, --text, --link, --box-bg, ...)
├── canvas       "classic" two-column flow, or a 12-column "grid" for free placement
├── containers[] each: id, type, props, placement, style, title, children
└── css          hand-written SpaceCSS
```

What each editor touches:

| Edit | Raw-CSS editor | Drag-and-drop editor |
| --- | --- | --- |
| Colors and fonts | `css` | `theme` |
| Moving a box | `css` (grid/flex) | `placement` |
| Styling one box | `#id { ... }` in `css` | `style` map on the box |
| Adding a box | box list | palette of container types |
| Box settings | box list | settings panel generated from the type's `props` schema |

`style` maps and `theme` values are compiled through the same CSS compiler as hand-written
CSS, one declaration at a time, so a visual editor can never produce anything raw CSS couldn't.

## Containers (`src/containers.ts`)

A container type is one registry entry: a settings schema and a render function. Current
types: `header`, `contact`, `blurbs`, `interests`, `top8`, `comments`, `music-player`, `embed`,
`image`, `box` (custom HTML), `links`, `marquee`, and `group` (holds other boxes, nested up to
3 deep, so people can build their own sections).

The schema (`PropSpec`) does double duty: it validates settings at save time, and it is
everything a drag-and-drop editor needs to draw a settings panel (text field, number slider,
dropdown, media picker, link list). Adding a container type touches nothing else.

Every box renders as:

```html
<section class="sc-box box sc-t-<type>" id="u-<id>">
  <h2 class="title">...</h2>
  <div class="content">...</div>
</section>
```

`top8 { }` in CSS means `.sc-t-top8`, and `#song` means `#u-song`. These hooks are a stable
contract: platform redesigns must not break them.

## Security model

Each layer assumes the others failed.

| Layer | Where | What it stops |
| --- | --- | --- |
| Real parser (css-tree), unparseable parts dropped | `css.ts` | Parser-confusion tricks (escaped `u\72l(`, broken strings) |
| Property, at-rule and function allowlists; value grammar check | `css.ts` | `expression()`, `behavior`, `-moz-binding`, `@import`, `@namespace`, `attr()` outside `content` |
| Every URL re-hosted, including `image-set()` strings and custom-property values | `css.ts`, `hooks.ts` | Tracking pixels, IP leaks, hotlinked content swapped later |
| Selector scoping under `.sc-root` | `css.ts` | Styling anything outside the profile |
| Budgets (size, rules, selector length, urls, fonts, animations) | `css.ts` | Layouts that freeze a visitor's browser |
| Output re-parsed and verified; fails closed | `css.ts` | Bugs in any step above |
| `<` escaped in CSS output | `css.ts` | `</style><script>` breakouts |
| HTML allowlist (sanitize-html), inline styles compiled, ids prefixed, `sc-` classes reserved | `html.ts` | Scripts, handlers, forms, iframes, faked platform UI |
| Links fully resolved and checked by the anti-hustle rules; outbound links counted by domain | `hooks.ts` (platform) | Redirector bypasses, store and donation links |
| Embeds built from provider + id, never a raw `src`; click-to-load | `containers.ts` | Arbitrary iframes; third parties seeing profile views |
| CSP: no scripts, images and fonts only from the media host | `render.ts` | Anything that slipped through |
| Separate domain + `sandbox` without scripts or same-origin | `render.ts` (deployment) | Session theft even if everything above failed |
| Platform bar outside the frame | site shell | Fake login boxes, hidden report buttons |

Compilation happens at **save time**, so all network work (copying images, resolving links)
happens once, and page views are cheap.

## Known gaps and next steps

- **Nested CSS** (`.box { .title { } }`) is parsed as invalid by css-tree today and skipped
  with a message. Next: flatten nesting before scoping.
- **Parse messages** are sometimes technical ("Unexpected input"). Next: friendlier wording
  with a pointer to the exact spot.
- **Drag-and-drop editor.** The model, schemas and compiler support it; the UI isn't built.
  Plan: a canvas showing the real rendered profile, a palette of container types, a settings
  panel generated from `PropSpec`, a style panel that writes the `style` map, and a "view as
  CSS" toggle that shows the equivalent CSS.
- **Layout sharing.** A gallery of layouts people can copy ("steal") onto their profile.
- **Fuzzing.** Run a CSS/HTML fuzzer against `compileLayout` and assert the output invariants
  (no external URLs, no `<`, only allowed at-rules) on every input.
- **Real browser tests.** Render attack layouts in Chromium/Firefox/WebKit with the CSP and
  sandbox applied and assert no network requests leave the media host.
- **More aliases.** `cursor-trail`, `sparkle-border`, theme presets. Each is one entry in
  `DECLARATION_ALIASES`.
