/** Server-side checks for Additional HTML, the HTML tab and snippets: what a saved layout can do. */
import { beforeEach, describe, expect, it } from "vitest";
import { parseDocument } from "htmlparser2";
import site from "../../server/site/index.js";
import { BOOT, call, CONTENT, fetchContent, inviteLink, join, makeEnv, saveLayout, SITE, type Env } from "./harness.js";
import { fakeFetch } from "./net.js";
import { CONTAINER_TYPES, EXTRA_HTML_KEY } from "../../src/containers.js";
import { FORBIDDEN_ELEMENTS, HTML_ATTACKS, PLATFORM_SPOOFS, WRAPPER_ATTACKS } from "../fixtures/html-attacks.js";

let env: Env;
let writer: string;
let pal: string;
beforeEach(async () => {
  env = makeEnv();
  env.siteEnv.FETCH = fakeFetch;
  writer = (await join(env, BOOT, "writer", "correct horse battery", "Writer")).cookie;
  pal = (await join(env, await inviteLink(env, writer, "pal"), "pal", "another good password", "Pal")).cookie;
});

const enc = (s: string) => [...s].map((c) => c.charCodeAt(0));
const PNG = new Uint8Array([0x89, ...enc("PNG\r\n\x1a\n"), 0, 0, 0, 0, ...enc("IEND"), 0, 0, 0, 0]);
async function uploadPhoto(cookie: string): Promise<number> {
  const form = new FormData();
  form.append("files", new File([PNG], "me.png", { type: "image/png" }));
  await site.fetch(new Request(SITE + "/photos/upload", { method: "POST", headers: { Cookie: cookie, Origin: SITE }, body: form }), env.siteEnv);
  return (env.DB.raw.prepare("SELECT id FROM photos ORDER BY id DESC LIMIT 1").get() as { id: number }).id;
}
async function profileDoc(name: string, as: string): Promise<string> {
  const html = await (await call(env, "GET", `/u/${name}`, { cookie: as })).text();
  const src = /<iframe class="profile-frame" src="([^"]+)"/.exec(html)![1].replace(/&#38;/g, "&");
  return (await fetchContent(env, src)).text();
}
function elements(html: string) {
  const out: { name: string; attribs: Record<string, string> }[] = [];
  const walk = (n: any) => {
    if (n.type === "tag" || n.type === "script" || n.type === "style") out.push({ name: n.name, attribs: n.attribs });
    (n.children ?? []).forEach(walk);
  };
  walk(parseDocument(html));
  return out;
}

describe("Additional HTML through a real save", () => {
  it("stores and serves only sanitized markup for every stock box", async () => {
    const stock = Object.values(CONTAINER_TYPES).filter((t) => t.props.some((p) => p.key === EXTRA_HTML_KEY));
    const hostile = [...HTML_ATTACKS, ...WRAPPER_ATTACKS, ...PLATFORM_SPOOFS].join("\n");
    const containers = stock.map((t) => ({ id: `b-${t.name}`, type: t.name, props: { extraHtml: hostile } }));
    const { status } = await saveLayout(env, writer, { version: 1, containers });
    expect(status).toBe(200);
    const compiled = (env.DB.raw.prepare("SELECT compiled_json FROM profiles WHERE user_id = 1").get() as { compiled_json: string }).compiled_json;
    expect(compiled).not.toMatch(/<script|onerror=|javascript:|evil\.test/i);

    const doc = await profileDoc("writer", pal);
    const body = doc.slice(doc.indexOf("<body"));
    for (const el of elements(body)) {
      expect(FORBIDDEN_ELEMENTS).not.toContain(el.name);
      for (const k of Object.keys(el.attribs)) expect(k).not.toMatch(/^on/i);
    }
    const boxes = elements(body).filter((e) => e.name === "section" && /\bsc-box\b/.test(e.attribs.class ?? ""));
    expect(boxes.map((b) => b.attribs.id).sort()).toEqual(containers.map((c) => `u-${c.id}`).sort());
  });

  it("can't show another member's uploaded photo, or reach outside the photo store", async () => {
    const palPhoto = await uploadPhoto(pal);
    const ownPhoto = await uploadPhoto(writer);
    const extraHtml = [
      `<img src="media:photo-${palPhoto}" alt="theirs">`,
      `<img src="media:photo-${ownPhoto}" alt="mine">`,
      `<img src="media:../photos/x" alt="dots">`,
      `<img src="media:photo-${palPhoto}/../${ownPhoto}" alt="mixed">`,
      `<img src="media:audio-1" alt="audio as image">`,
      `<img src="${CONTENT}/p/whatever.png" alt="direct">`,
    ].join("");
    const { status } = await saveLayout(env, writer, { version: 1, containers: [{ id: "me", type: "header", props: { extraHtml } }] });
    expect(status).toBe(200);
    const doc = await profileDoc("writer", writer);
    const imgs = elements(doc).filter((e) => e.name === "img" && e.attribs.alt);
    const byAlt = Object.fromEntries(imgs.map((i) => [i.attribs.alt, i.attribs.src]));
    const palKey = (env.DB.raw.prepare("SELECT object_key FROM photos WHERE id = ?").get(palPhoto) as { object_key: string }).object_key;
    expect(doc).not.toContain(palKey.slice("photos/".length));
    expect(byAlt.mine).toMatch(new RegExp(`^${CONTENT}/p/`));
    for (const alt of ["theirs", "dots", "mixed", "audio as image"]) expect(byAlt[alt]).toBeUndefined();
  });

  it("a layout naming Object.prototype members as box types saves without crashing", async () => {
    const { status, body } = await saveLayout(env, writer, { version: 1, containers: [
      { id: "a", type: "toString", props: { extraHtml: "<p>x</p>" } },
      { id: "b", type: "__proto__" },
      { id: "c", type: "constructor", props: { html: "<p>y</p>" } },
      { id: "ok", type: "header", props: { extraHtml: "<p>fine</p>" } },
    ] });
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    const doc = await profileDoc("writer", writer);
    expect(doc).toContain("<p>fine</p>");
    expect(doc).not.toContain("<p>x</p>");
  });
});
