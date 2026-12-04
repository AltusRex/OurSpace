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
├── canvas       "classic" two-column flow, a column "grid", or "free" (any position, any size)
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

## Free placement

`canvas.mode: "free"` lets a box sit anywhere at any size. Each top-level box gets a
`FreePlacement` of `{ x, y, w, h, z?, rotate? }` in pixels from the canvas's top-left corner.
The compiler clamps every value (width 24px up to the canvas width, height up to 4000px, `y` up
to 20000px, layer 0 to 100, rotation -180 to 180 degrees) and emits one rule per box,
`#u-<id>{left;top;width;height;z-index}`, which goes through the same output checks
as everything else.

Any box, in any layout mode and inside groups, can also be tilted with `rotate` on the box
itself (whole degrees, -180 to 180; an older free placement's `rotate` still works when the box
has none). It compiles to the CSS `rotate` property, not `transform`, so a script's moves and
spins add to the tilt instead of replacing it. Phone-width layouts drop the tilt so turned
boxes can't run off a narrow screen. Members can also turn tilts off for every profile they visit (Settings,
Accessibility, "Straighten tilted boxes"); the site passes that to the profile frame as `r=0`. In the editor, the round handle above a selected box turns
it (Shift for 15° steps), and `[` / `]` turn it a degree at a time. Boxes without a placement are stacked down the left edge. The canvas
height is computed from the lowest box.

Content that doesn't fit scrolls inside its box. On screens 640px wide or less, free and grid
layouts fall back to one column in reading order (top to bottom, then left to right), so
profiles stay readable on phones without a separate mobile layout.

## The drag-and-drop editor (`playground/editor.ts`)

The editor draws an overlay above the real rendered profile, so what you drag is exactly what
visitors see. The preview frame has no scripts; the overlay lives in the parent page and reads
box positions from the frame. Every gesture becomes an edit to the Layout document through a
small store with undo/redo (`playground/store.ts`), and every edit is compiled again by
`compileLayout`. The editor can't produce anything raw CSS couldn't.

- Click to select, drag to move, eight handles to resize. Moves snap to an 8px grid and to
  other boxes' edges and centers, with guides. Alt turns snapping off.
- Arrow keys nudge (Shift for 10px), Delete removes, Ctrl+D duplicates, Ctrl+Z / Ctrl+Y undo.
- The side panel is generated from each type's `PropSpec`: title, position, settings and a
  style section that writes the box's `style` map. With nothing selected it shows page colors
  (theme tokens), canvas width and the box palette.
- Classic and grid layouts can be converted to free placement in one click; the editor
  measures where each box currently renders and keeps it there.
- Classic layouts: drag boxes between columns and up or down the page. A box's side handle,
  dragged across the middle line, makes it span both columns (or puts it back in one).
  `canvas.fullWidth: "anywhere"` reads the box list in page order, so each full-width box
  splits the page into sections; older layouts (no `fullWidth`) keep full-width boxes in one
  strip on top, and the editor switches them over without changing how they look. The line
  between the columns drags to set `canvas.split` (the left column's percent, 20 to 80,
  default 40, the 2:3 MySpace split).
- Grid layouts: drag boxes to other cells; corner and side handles change how many cells a
  box covers.
- Groups: drag a box onto a group to put it inside (a line shows where), drag boxes around
  inside a group, or drag one out onto the page. Groups nest at most three deep, and a group
  can't go inside itself. Logic lives in `playground/arrange.ts`, tested in
  `test/arrange.test.ts`.
- The preview frame is drawn at the profile's real width and full height, then scaled to fit
  (Fit), shown at actual size (100%) or at phone width (Phone). The page scrolls, never the
  frame, so the mouse wheel works normally. Preview hides the editor and shows the profile
  full-width at actual size, the way a visitor sees it.
- At phone width the preview stacks, so the editor only selects there; dragging needs a wider
  screen.

## Layout files and version checks (`src/layoutfile.ts`)

Saved layouts are JSON: `{ format: "ourspace-layout", savedWith, savedAt, layout }`.
`readLayoutFile` accepts that wrapper, a bare Layout or a JSON string (up to 2 MB), runs any
migrations needed for the current version, and reports whether the file came from an older,
the same or a newer version, with plain-language notes. The playground then compiles the
layout and shows a "Layout check" before opening it: what was upgraded, what the compiler
removed and why. A file that can't be read is refused with a reason. The playground also
autosaves to the browser and runs the same check when it restores.

## Known gaps and next steps

- **Nested CSS** (`.box { .title { } }`) is parsed as invalid by css-tree today and skipped
  with a message. Next: flatten nesting before scoping.
- **Parse messages** are sometimes technical ("Unexpected input"). Next: friendlier wording
  with a pointer to the exact spot.
- **Drag-and-drop editor, next steps.** The first version is in the playground (see below).
  Still to do: drag boxes into and out of groups, multi-select, a "view as CSS" toggle, and
  touch-friendly handles.
- **Layout sharing.** A gallery of layouts people can copy ("steal") onto their profile.
- **Fuzzing.** Run a CSS/HTML fuzzer against `compileLayout` and assert the output invariants
  (no external URLs, no `<`, only allowed at-rules) on every input.
- **Real browser tests.** Render attack layouts in Chromium/Firefox/WebKit with the CSP and
  sandbox applied and assert no network requests leave the media host.
- **More aliases.** `cursor-trail`, `sparkle-border`, theme presets. Each is one entry in
  `DECLARATION_ALIASES`.
