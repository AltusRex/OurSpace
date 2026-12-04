/**
 * Attack cases for the HTML features added in PRs 30 to 33: "Additional HTML" on stock boxes,
 * the HTML tab, the visual HTML composer and saved HTML snippets ("My HTML components").
 * The editor-side helpers may accept hostile markup as source; what matters is that nothing
 * hostile survives compile + render, and that no helper writes markup the user did not ask for.
 */
import { describe, expect, it } from "vitest";
import { parseDocument } from "htmlparser2";
import { compileLayout } from "../src/compile.js";
import { renderProfileDocument } from "../src/render.js";
import { CONTAINER_TYPES, EXTRA_HTML_KEY } from "../src/containers.js";
import type { ContainerInstance, Layout } from "../src/model.js";
import { htmlFields } from "../playground/html-tab.js";
import { changeHtmlAttr, changeHtmlText, editTextRun, htmlTree, insertSnippet, portableSnippet, moveHtml, flattenHtml } from "../playground/html-tree.js";
import { changeInlineStyle } from "../playground/html-composer.js";
import { FORBIDDEN_ELEMENTS, HTML_ATTACKS, PLATFORM_SPOOFS, WRAPPER_ATTACKS } from "./fixtures/html-attacks.js";
import { fakeHooks, MEDIA } from "./helpers.js";

type El = { name: string; attribs: Record<string, string>; parent: El | null; children: El[] };

function parse(html: string): El[] {
  const out: El[] = [];
  const walk = (n: any, parent: El | null) => {
    let me = parent;
    if (n.type === "tag" || n.type === "script" || n.type === "style") {
      me = { name: n.name, attribs: n.attribs, parent, children: [] };
      parent?.children.push(me);
      out.push(me);
    }
    (n.children ?? []).forEach((c: any) => walk(c, me));
  };
  walk(parseDocument(html), null);
  return out;
}
const within = (el: El, pred: (e: El) => boolean) => { for (let p = el.parent; p; p = p.parent) if (pred(p)) return true; return false; };
const hasClass = (e: El, c: string) => (e.attribs.class ?? "").split(/\s+/).includes(c);

async function build(layout: Layout) {
  const compiled = await compileLayout(layout, { mediaOrigin: MEDIA, hooks: fakeHooks, outbound: (u) => `/out?u=${encodeURIComponent(u)}` });
  const doc = renderProfileDocument(compiled, { user: { name: "Writer" } }, { mediaOrigin: MEDIA });
  return { compiled, doc, body: doc.slice(doc.indexOf("<body>")) };
}

/** The invariants every rendered profile must keep, whatever the user wrote. */
function expectContained(body: string, boxIds: string[]) {
  const els = parse(body);
  // Exactly one platform box per real box, with the ids the platform gave them, and none nested
  // inside user HTML.
  const boxes = els.filter((e) => e.name === "section" && hasClass(e, "sc-box"));
  expect(boxes.map((b) => b.attribs.id).sort()).toEqual(boxIds.map((id) => `u-${id}`).sort());
  for (const b of boxes) expect(within(b, (p) => hasClass(p, "sc-extra-html"))).toBe(false);
  for (const e of els) {
    expect(FORBIDDEN_ELEMENTS).not.toContain(e.name);
    for (const [k, v] of Object.entries(e.attribs)) {
      expect(k).not.toMatch(/^on|^formaction$|^srcset$|^contenteditable$|^autofocus$|^popover$/i);
      if (k === "href") expect(v).toMatch(/^(\/out\?u=https?%3A%2F%2F|mailto:|#$)/);
      if (k === "src") expect(v).toMatch(new RegExp(`^${MEDIA}/`));
      expect(v).not.toMatch(/evil\.test|javascript:|expression\(|behavior:/i);
    }
    // User HTML can't claim platform classes (other than the harmless sc-blink).
    if (within(e, (p) => hasClass(p, "sc-extra-html")))
      for (const c of (e.attribs.class ?? "").split(/\s+/)) expect(c === "" || c === "sc-blink" || c === "sc-blocked-link" || !c.startsWith("sc-")).toBe(true);
  }
}

const STOCK = Object.values(CONTAINER_TYPES).filter((t) => t.props.some((p) => p.key === EXTRA_HTML_KEY));
const CORPUS = [...HTML_ATTACKS, ...WRAPPER_ATTACKS, ...PLATFORM_SPOOFS];

describe("Additional HTML attack corpus (every stock box)", () => {
  it("covers every stock box type that has no HTML field of its own", () => {
    expect(STOCK.map((t) => t.name).sort()).toEqual(
      Object.values(CONTAINER_TYPES).filter((t) => !t.props.some((p) => p.kind === "html" && p.key !== EXTRA_HTML_KEY)).map((t) => t.name).sort(),
    );
    expect(STOCK.length).toBeGreaterThan(5);
  });

  for (const attack of CORPUS) {
    it(`contains ${attack.slice(0, 70)}`, async () => {
      const containers: ContainerInstance[] = STOCK.map((t) => ({ id: `b-${t.name}`.replace(/[^a-z0-9-]/g, "-"), type: t.name, props: { [EXTRA_HTML_KEY]: attack } }));
      const { body } = await build({ version: 1, containers });
      expectContained(body, containers.map((c) => c.id));
    });
  }

  it("contains every attack at once, inside nested groups", async () => {
    const inner: ContainerInstance = { id: "inner", type: "group", props: { extraHtml: WRAPPER_ATTACKS.join("") }, children: [{ id: "deep", type: "header", props: { extraHtml: CORPUS.join("") } }] };
    const { body } = await build({ version: 1, containers: [{ id: "outer", type: "group", props: { extraHtml: HTML_ATTACKS.join("") }, children: [inner] }, { id: "after", type: "contact" }] });
    expectContained(body, ["outer", "inner", "deep", "after"]);
    // The box after the hostile ones is still a sibling at the top level, not swallowed.
    const els = parse(body);
    const after = els.find((e) => e.attribs.id === "u-after")!;
    expect(within(after, (p) => p.attribs.id === "u-outer")).toBe(false);
  });

  it("ignores non-string, empty, and oversized Additional HTML, and unknown or inherited keys", async () => {
    const tooBig = `<p>${"x".repeat(64 * 1024)}</p>`;
    const props = JSON.parse(`{"__proto__":{"extraHtml":"<p>from proto</p>"},"constructor":{"prototype":{"extraHtml":"<p>ctor</p>"}}}`);
    const { compiled, body } = await build({
      version: 1,
      containers: [
        { id: "a", type: "header", props: { extraHtml: ["<script>alert(1)</script>"] as unknown as string } },
        { id: "b", type: "contact", props: { extraHtml: { toString: () => "<script>alert(1)</script>" } as unknown as string } },
        { id: "c", type: "links", props: { extraHtml: "   " } },
        { id: "d", type: "marquee", props: { extraHtml: tooBig } },
        { id: "e", type: "top8", props },
        { id: "f", type: "header", props: { extraHTML: "<p>wrong case</p>", extra_html: "<p>other</p>" } as Record<string, unknown> },
      ],
    });
    expectContained(body, ["a", "b", "c", "d", "e", "f"]);
    expect(body).not.toMatch(/sc-extra-html/);
    expect(body).not.toMatch(/from proto|ctor|wrong case|other</);
    expect(compiled.diagnostics.some((d) => /larger than 64 KB/.test(d.message))).toBe(true);
    expect(({} as Record<string, unknown>).extraHtml).toBeUndefined();
  });

  it("never adds Additional HTML to boxes that already have their own HTML fields", async () => {
    const { body } = await build({ version: 1, containers: [
      { id: "custom", type: "box", props: { html: "<p>Mine</p>", extraHtml: "<p>smuggled</p>" } },
      { id: "about", type: "blurbs", props: { aboutMe: "<p>About</p>", extraHtml: "<p>smuggled</p>" } },
    ] });
    expect(body).toContain("Mine");
    expect(body).not.toContain("smuggled");
  });

  it("box types named after Object.prototype members are skipped, not crashed on", async () => {
    const { body, compiled } = await build({ version: 1, containers: [{ id: "x", type: "__proto__", props: { extraHtml: "<p>hi</p>" } }, { id: "y", type: "toString", props: { extraHtml: "<p>hi</p>" } }, { id: "z", type: "hasOwnProperty" }, { id: "ok", type: "header" }] });
    expect(body).not.toContain("<p>hi</p>");
    expectContained(body, ["ok"]);
    expect(compiled.diagnostics.filter((d) => /Unknown box type/.test(d.message))).toHaveLength(3);
  });
});

describe("HTML tab", () => {
  it("lists fields only for real box types, and bounds its walk", () => {
    let deep: ContainerInstance = { id: "leaf", type: "box", props: { html: "<p>deep</p>" } };
    for (let i = 0; i < 10; i++) deep = { id: `g${i}`, type: "group", children: [deep] };
    const layout = {
      version: 1,
      containers: [
        null, 7, "box",
        { id: "p", type: "__proto__", props: { html: "x" } },
        { id: "c", type: "constructor", props: { html: "x" } },
        { id: 42, type: "box", props: { html: "x" } },
        { id: "kids", type: "group", children: { length: 1, 0: { id: "fake", type: "box" } } },
        deep,
      ],
    } as unknown as Layout;
    const fields = htmlFields(layout);
    expect(fields.map((f) => f.id)).not.toContain("p");
    expect(fields.map((f) => f.id)).not.toContain("c");
    expect(fields.map((f) => f.id)).not.toContain("fake");
    expect(fields.map((f) => f.id)).not.toContain("leaf");
    expect(fields.length).toBeLessThan(10);
  });

  it("shows non-string field values as the default rather than executing or stringifying them", () => {
    const evil = { toString: () => { throw new Error("called"); } };
    const fields = htmlFields({ version: 1, containers: [{ id: "a", type: "box", props: { html: evil as unknown as string } }] });
    expect(fields[0].value).not.toBe(evil);
    expect(typeof fields[0].value).toBe("string");
  });
});

describe("HTML composer attack corpus", () => {
  const source = `<div class="outer"><p id="greet" title="hi">Hello <strong>you</strong></p><a href="https://example.test/">link</a><img src="media:me" alt="me"></div>`;

  it("escapes attribute values so they can't open new attributes or tags", () => {
    for (const value of [`" onmouseover="alert(1)`, `'><script>alert(1)</script>`, `x" style="position:fixed`, "a\"\u0000b", "&quot; onclick=alert(1)"]) {
      for (const key of ["title", "class", "id", "alt"]) {
        const path = key === "alt" ? "0.2" : "0.0";
        const next = changeHtmlAttr(source, path, key, value)!;
        expect(next).not.toBeNull();
        const el = flattenHtml(htmlTree(next)!).find((n) => n.path === path)!;
        expect(el.attrs[key]).toBe(value);
        expect(Object.keys(el.attrs).filter((k) => /^on|^style$/.test(k)).length).toBe(0);
        expect(flattenHtml(htmlTree(next)!).length).toBe(flattenHtml(htmlTree(source)!).length);
      }
    }
  });

  it("only edits the attributes it exposes", () => {
    for (const key of ["onclick", "onerror", "srcdoc", "formaction", "href", "src", "ON", "style ", "xlink:href", "data-x"])
      expect(changeHtmlAttr(source, "0.0", key, "alert(1)")).toBeNull();
    expect(changeHtmlAttr(source, "0.1", "src", "x")).toBeNull();
    expect(changeHtmlAttr(source, "0.2", "href", "x")).toBeNull();
  });

  it("refuses to edit attributes on tags with tricky openings", () => {
    for (const html of [`<p title="a" title="b">x</p>`, `<p title=a/onclick=alert(1)>x</p>`])
      expect(changeHtmlAttr(html, "0", "title", "z") ?? "safe").not.toMatch(/onclick="?alert|title="z"[^>]*title=/);
  });

  it("writes text as text", () => {
    for (const value of ["<script>alert(1)</script>", "</p><img src=x onerror=alert(1)>", "<!--", "]]>", "&lt;b&gt;"]) {
      const next = changeHtmlText(`<p>old</p>`, "0", value)!;
      expect(flattenHtml(htmlTree(next)!)).toHaveLength(1);
      expect(htmlTree(next)![0].text).toBe(value);
      const run = editTextRun(source, "0.0", 0, value)!;
      expect(flattenHtml(htmlTree(run)!).length).toBe(flattenHtml(htmlTree(source)!).length);
    }
  });

  it("only applies its own formatting tags", () => {
    for (const tag of ["script", "img", "a", "iframe", "strong onclick=alert(1)", "b><script"])
      expect(editTextRun(source, "0.0", 0, "Hello ", { tag, start: 0, end: 3 })).toBeNull();
    expect(editTextRun(source, "0.0", 0, "Hello ", { tag: "strong", start: -1, end: 3 })).toBeNull();
    expect(editTextRun(source, "0.0", 0, "Hello ", { tag: "strong", start: 0, end: 99 })).toBeNull();
  });

  it("keeps inline style edits inside one declaration", async () => {
    const html = `<p style="color:red">x</p>`;
    for (const value of ["red; position:fixed", "red}body{background:red", "url(javascript:alert(1))", "red\" onclick=\"alert(1)", "expression(alert(1))", "red;/*", "red\\3b position:fixed"]) {
      const next = changeInlineStyle(html, "0", "color", value);
      if (next === null) continue;
      // Whatever the value, it stays inside the one style attribute, and the compiler then
      // drops what isn't a valid color.
      const el = htmlTree(next)![0];
      expect(Object.keys(el.attrs)).toEqual(["style"]);
      expect(el.attrs.style).not.toMatch(/[{}]/);
      const { body } = await build({ version: 1, containers: [{ id: "custom", type: "box", props: { html: next } }] });
      expectContained(body, ["custom"]);
      expect(body).not.toMatch(/onclick|javascript|expression/i);
    }
    expect(changeInlineStyle(`<p style="a{}">x</p>`, "0", "color", "red")).toBeNull();
  });

  it("refuses to move elements between parents or duplicate them", () => {
    expect(moveHtml(source, "0.0.0", "0.1", "after")).toBeNull();
    expect(moveHtml(source, "0", "0.0", "before")).toBeNull();
    expect(moveHtml(source, "0.0", "0.0", "after")).toBeNull();
  });

  it("composer edits of hostile source still compile clean", async () => {
    const hostile = `<div><p title="x">a</p><img src="x" onerror="alert(1)"></div>`;
    const edited = changeHtmlAttr(hostile, "0.0", "title", `" onclick="alert(1)`)!;
    const { body } = await build({ version: 1, containers: [{ id: "custom", type: "box", props: { html: edited } }, { id: "me", type: "header", props: { extraHtml: edited } }] });
    expectContained(body, ["custom", "me"]);
  });
});

describe("HTML snippet (My HTML components) attack corpus", () => {
  const base = `<div><p>one</p></div>`;

  it("refuses snippets that would unbalance or escape the field", () => {
    for (const snippet of ["</div><p>out</p>", "<div>", "</p>", "<p>a</div>", "<script>alert(1)</script>", "<svg onload=alert(1)></svg>", "<style>p{}</style>", "<iframe src=x></iframe>", "<template><p>x</p></template>", "<!-- x", "", `<p>${"x".repeat(64 * 1024)}</p>`])
      expect(insertSnippet(base, null, snippet)).toBeNull();
  });

  it("refuses to insert inside elements that can't hold it", () => {
    expect(insertSnippet(`<p>x</p>`, "0", "<p>y</p>", "inside")).toBeNull();
    expect(insertSnippet(base, "9.9", "<p>y</p>")).toBeNull();
  });

  it("a tampered library entry (hostile attributes) is stripped when the profile compiles", async () => {
    for (const attack of HTML_ATTACKS) {
      const next = insertSnippet(base, "0", attack, "inside");
      if (next === null) continue;
      const { body } = await build({ version: 1, containers: [{ id: "custom", type: "box", props: { html: next } }, { id: "me", type: "header", props: { extraHtml: next } }] });
      expectContained(body, ["custom", "me"]);
    }
  });

  it("strips ids from saved snippets, however they are written", () => {
    for (const html of [`<div id="a"><p ID="b">x</p><span Id='c'>y</span></div>`, `<div id=a><p id = "b">x</p></div>`]) {
      const snippet = portableSnippet(html, "0");
      if (snippet === null) continue;
      expect(snippet).not.toMatch(/\bid\s*=/i);
    }
    // Duplicate ids can't be stripped reliably, so the element isn't saved at all.
    expect(portableSnippet(`<p id="a" id="b">x</p>`, "0")).toBeNull();
  });

  it("re-inserting a snippet many times can't hijack another box's id selector", async () => {
    const snippet = portableSnippet(`<p id="custom">x</p>`, "0")!;
    let html = "";
    for (let i = 0; i < 5; i++) html = insertSnippet(html || "<div></div>", "0", snippet, "inside")!;
    const { body } = await build({ version: 1, containers: [{ id: "custom", type: "box", props: { html: "<p>real</p>" } }, { id: "me", type: "header", props: { extraHtml: html } }] });
    expect(body.match(/id="u-custom"/g)).toHaveLength(1);
  });
});

describe("telling the member what was removed", () => {
  it("names stripped elements and attributes instead of saying nothing was removed", async () => {
    const { compiled } = await build({ version: 1, containers: [{ id: "me", type: "header", props: { extraHtml: `<p onclick="x">a</p><script>alert(1)</script><img src="https://pics.test/a.png" onerror="alert(1)">` } }] });
    const msg = compiled.diagnostics.map((d) => d.message).join("\n");
    expect(msg).toMatch(/isn't allowed and was removed: script elements; onclick, onerror attributes/);
    expect(msg).not.toMatch(/[<>]/);
  });
  it("stays quiet for allowed markup, including <blink>", async () => {
    const { compiled } = await build({ version: 1, containers: [{ id: "me", type: "header", props: { extraHtml: `<blink>hi</blink><p class="x" title="t">a</p><a href="https://example.test/">l</a>` } }] });
    expect(compiled.diagnostics.filter((d) => /isn't allowed/.test(d.message))).toEqual([]);
  });
});
