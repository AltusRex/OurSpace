# Visual HTML and CSS editing — investigation and proposed roadmap

## Product intent

OurSpace's differentiator is a profile that feels like a personal web page, not a predefined
theme. A member should be able to start visually, progress to source editing, and move back and
forth without losing advanced customizations. Security is an enforcement boundary, not a reason
to make the ordinary editing experience artificially restrictive.

## Current architecture and constraints

- `Layout` (`src/model.ts`) is the single saved document. It already contains theme tokens,
  canvas mode, recursively nested containers, typed container properties, per-box style maps,
  handwritten CSS and optional Lua. No parallel visual-editor document is needed.
- The existing `Store` (`playground/store.ts`) supports undo and redo and coalesces repeated edits.
  The standalone playground and production editor share the same editing components.
- `playground/editor.ts` already provides box selection, free/grid/classic placement, a schema-driven
  property inspector, page colors, font, border, rounding, opacity and glow controls. Its styling
  controls cover only a fraction of allowed CSS; placement controls are already separate.
- The new `playground/html-tab.ts` exposes registry-defined HTML fields (custom boxes and blurbs),
  with source editing, markup insertion, and a source-preserving nested element composer.
  The composer uses field-local paths, exact source ranges, and read-only preview tree matching.
- `compileLayout()` compiles theme, structured styles, placement and finally raw profile CSS.
  Therefore a raw selector can override a visual style; the editor should explain the cascade,
  rather than silently overwriting user-authored CSS or adding `!important` everywhere.
- HTML gets sanitized by `sanitizeUserHtml`; CSS and inline declarations pass through `css-tree`
  parsing, value/property checks, scoping and URL handling. Output is verified and rendered in a
  sandboxed, cookieless frame. The parent editor must never mount raw source directly in its DOM.

## Recommended first implementation: structured visual styles

Initial implementation: `playground/css-bridge.ts` indexes top-level direct `#box-id` rules and
`profile`/`body`/`html` theme variables using the existing CSS parser and source offsets. The
inspector edits source declarations in-place (or adds an exact rule), keeps unrelated source
byte-for-byte and preserves existing `!important` precedence within matching direct rules.
Visual changes migrate touched legacy style-map values into source; untouched values remain
fallbacks. Reset removes that property's direct declarations and legacy value only. Unsupported
or incomplete CSS blocks visual mutations rather than rewriting partially parsed markup. Complex
selectors, conditional rules and shorthand interactions may still override direct styles and are
explicitly not represented as a computed cascade. Direct rules follow rename and duplication;
My boxes snapshots supported direct visual styles into portable style maps. Advanced selectors
remain in the original stylesheet, including when a box is removed.

Extend the existing inspector rather than replacing it. Add collapsible groups with explicit
reset/inherit and a visible distinction between authored overrides and defaults:

| Group | Controls | Target |
| --- | --- | --- |
| Typography | weight, italic, decoration, alignment, line height, letter spacing | box style map |
| Spacing | padding and margins (linked sides or independent), gaps | style map; group controls |
| Appearance | border style, color, radius, opacity, image/gradient background | style map |
| Effects | text and box shadow, safe transform presets, filters | style map |
| Responsive | inspect desktop/mobile, safe breakpoint rule assistant | existing raw CSS |

Render controls using typed descriptors (units, range, choices, serialization, reset), not an
unbounded property/value string interpolation path. A visual change writes to the box's style map
in a single `Store.update` operation; grouped controls should create one undo step. Preserve all
unknown advanced style-map entries. Do not let visual styling override canvas-owned geometry by
default; the layout inspector remains the authority for drag placement, dimensions and layers.

Next, add a CSS rule assistant for supported selectors: profile root, container type, selected box
and explicit user-defined classes. It should produce source text as a single undoable operation,
not rewrite the author's entire stylesheet. Use the existing CSS parser to inspect authored rules
and show likely overrides; computed style from the compiled preview can supplement this but must
not become the persisted source. Unsupported rules stay editable in source view.

## Recommended second implementation: rich HTML editing

Provide a Visual/Source toggle per HTML field. Start with a structured block composer (headings,
paragraphs, lists, tables, links, images, details), with text and attributes represented as plain
data in editor controls. Serialize markup with escaping; the final compiler is still authoritative.
Offer element-level typography and spacing controls that write safe inline declarations. Images
use the asset picker and URLs already supported by the compiler; links use the existing checker.

For an initial prototype, do not use `contenteditable` with imported arbitrary HTML. An editable
visual DOM offers convenience but is a new security boundary: pasted HTML, scripts, forms,
navigation, resource loads and selection paths need special attention. A block composer can
support a large creative range without that risk. If direct rich text is added later, use a
constrained data model, sanitized clipboard import, and an isolated editor document with no
network or script execution. Visual element selection should operate on generated preview metadata
or stable field-local identifiers, not trust DOM-supplied IDs or selectors.

### Round-trip fidelity

Arbitrary legacy markup and CSS will not always map to visual controls. Never silently normalize
or discard unknown source when switching views. Preserve original HTML/CSS strings, edit only
recognized ranges, and offer an explicit warning before a conversion that may change formatting.
When round-trip fidelity cannot be guaranteed, keep that field in source mode until the member
chooses to convert it. Avoid serializing the compiled preview back into the layout: it contains
rewritten IDs, proxied media URLs and platform markup rather than original author source.

## Implemented nested editing

Design and Code share box and nested element selection. The composer supports explicit safe tags, plain text editing for leaf nodes, common attributes, inline CSS properties, and stock element insertion/removal. The hierarchy and source picker use field-local paths; a preview click is mapped only if the current source is the painted snapshot and the tag tree matches the rendered DOM. Malformed or unsupported markup remains source-editable; no compiled preview HTML is serialized back to author source. A unique explicit HTML ID enables direct stylesheet rule navigation. The protected shell and stock-box internals remain outside HTML editing. Mixed text with inline markup remains source-editable; select a leaf to edit its text visually.

## Testing and measurement

- Share components between playground and production; regenerate committed playground assets.
- Unit-test descriptor serialization, source-preserving edits, nested boxes, undo/redo and invalid
  input. Test existing attack corpus against markup generated by the visual editor. Any new
  sanitizer or compiler capability needs dedicated adversarial cases and review.
- Browser-test focus, selection, keyboard operation, dragging, reset, mobile preview, and visual ↔
  source transitions. Verify no raw user markup enters the parent DOM and that scripts remain
  isolated in profile previews. Check CSS layout and animation accessibility.
- Measure anonymous workflow completions (visual edit started/applied, preview successful, save
  completed), validation warnings, undo/retry rates, and coarse duration. Use aggregate signals and
  feedback to identify controls that cause friction; never collect authored source or click trails.
- Release incrementally: expanded inspector first, structured HTML composer second, then selector
  assistant and advanced visual editing. Compare baseline and post-change UX signals before
  broadening the allowlist. Keep the existing security choke points unchanged.

## Open questions for a later prototype

1. How much source round-tripping can be implemented without introducing a second model or a costly
   full parser? Prototype limited node/range editing before broader rich-text support.
2. Which visual controls are most useful to testbed members? Prefer feedback and usage signals to
   adding dozens of rarely used CSS properties.
3. How can mobile preview reveal layout overrides and cascade conflicts without confusing the user?
4. Is additional dependency code necessary for rich-text selection? Prefer existing parsers and
   native controls unless a dependency demonstrably improves fidelity and passes security review.

## Incremental composition and UX instrumentation

- Mixed-content paragraphs expose individual direct text segments; formatting selected text wraps only that segment in a safe inline tag. No arbitrary editable DOM is mounted.
- Existing sibling elements can be reordered by dragging in the hierarchy or using Move up/down. Cross-parent moves remain source-only.
- My HTML components saves supported subtrees in account-scoped browser storage. Copies omit explicit IDs to prevent collisions; inline styles and classes are retained, but external stylesheet rules are not automatically copied.
- The element inspector exposes additional typography, gradients, shadows, separate spacing and read-only rendered values. Code mode offers fixed-width responsive rule starters.
- Finite aggregate UX events cover mode transitions, HTML opening, edit attempts/applied/blocked, component reuse and rearrangement; no user source or identifiers are sent. Diagnostics surface completion and blocked-edit ratios.

