/** Batch 2: photo uploads, albums, photo comments and profile pictures. */
import { beforeEach, describe, expect, it } from "vitest";
import site from "../../server/site/index.js";
import { deriveKeys } from "../../server/shared/crypto.js";
import { readFingerprint } from "../../server/shared/fingerprint.js";
import { findFingerprints } from "../../server/shared/images.js";
import { BOOT, call, CONTENT, fetchContent, inviteLink, join, key, makeEnv, saveLayout, SITE, type Env } from "./harness.js";

let env: Env;
let writer: string;
let pal: string;
let joey: string;
beforeEach(async () => {
  env = makeEnv();
  writer = (await join(env, BOOT, "writer", "correct horse battery", "Writer")).cookie;
  pal = (await join(env, await inviteLink(env, writer, "pal"), "pal", "another good password", "Pal")).cookie;
  joey = (await join(env, await inviteLink(env, writer, "joey"), "joey", "yet another password", "Joey")).cookie;
});

const db = () => env.DB.raw;
const get = async (cookie: string, path: string) => (await call(env, "GET", path, { cookie })).text();
const post = (cookie: string, path: string, form: Record<string, string> = {}) => call(env, "POST", path, { cookie, form });

const enc = (s: string) => [...s].map((c) => c.charCodeAt(0));
/** A JPEG-shaped file whose EXIF block holds a GPS position. */
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, 19, ...enc("Exif\0\0GPS 37.77N!"), 0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 1, 2, 3, 0xff, 0xd9]);
const PNG = new Uint8Array([0x89, ...enc("PNG\r\n\x1a\n"), 0, 0, 0, 0, ...enc("IEND"), 0, 0, 0, 0]);

async function upload(cookie: string, files: { name: string; bytes: Uint8Array; type?: string }[], fields: Record<string, string> = {}, env2 = env) {
  const form = new FormData();
  for (const f of files) form.append("files", new File([f.bytes as Uint8Array<ArrayBuffer>], f.name, { type: f.type ?? "image/jpeg" }));
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  return site.fetch(new Request(SITE + "/photos/upload", { method: "POST", headers: { Cookie: cookie, Origin: SITE }, body: form }), env2.siteEnv);
}
const photoRows = () =>
  db().prepare("SELECT id, user_id, album_id, object_key, content_type, caption, fingerprint FROM photos ORDER BY id").all() as {
    id: number;
    user_id: number;
    album_id: number | null;
    object_key: string;
    content_type: string;
    caption: string;
    fingerprint: string;
  }[];
const fpKey = async () => (await deriveKeys(env.siteEnv.AUTH_SECRET)).fingerprint;
const photoUrlFor = (objectKey: string) => `${CONTENT}/p/${objectKey.slice("photos/".length)}`;

describe("uploading", () => {
  it("stores pictures without their location data and serves them from the content origin", async () => {
    const res = await upload(writer, [{ name: "beach.jpg", bytes: JPEG }, { name: "glitter.png", bytes: PNG, type: "application/octet-stream" }], { caption: "summer!!" });
    expect(res.status).toBe(303);
    expect(res.headers.get("Location")).toBe("/u/writer/photos");
    const rows = photoRows();
    expect(rows.map((r) => [r.content_type, r.caption])).toEqual([
      ["image/jpeg", "summer!!"],
      ["image/png", "summer!!"],
    ]);
    for (const r of rows) expect(r.object_key).toMatch(/^photos\/[A-Za-z0-9_-]{22}\.(jpg|png)$/);
    const stored = env.PHOTOS.objects.get(rows[0].object_key)!;
    expect(Buffer.from(stored.bytes).includes(Buffer.from("GPS"))).toBe(false);

    const file = await fetchContent(env, photoUrlFor(rows[0].object_key));
    expect(file.status).toBe(200);
    expect(file.headers.get("Content-Type")).toBe("image/jpeg");
    expect(file.headers.get("Content-Security-Policy")).toContain("sandbox");
    expect(file.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(stored.bytes);

    const page = await get(pal, "/u/writer/photos");
    expect(page).toContain(photoUrlFor(rows[0].object_key));
    expect(page).not.toContain('action="/photos/upload"'); // only the owner sees the upload form
  });

  it("refuses files that aren't pictures, whatever they're called", async () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const html = new TextEncoder().encode("<!doctype html><script>alert(document.cookie)</script>");
    for (const [name, bytes] of [["cute.svg", svg], ["photo.jpg", html]] as const) {
      const res = await upload(writer, [{ name, bytes, type: "image/jpeg" }]);
      expect(res.status).toBe(415);
      expect(await res.text()).toContain("a JPEG, PNG, GIF or WebP picture");
    }
    expect(photoRows()).toEqual([]);
    expect(env.PHOTOS.objects.size).toBe(0);
  });

  it("refuses an upload with a damaged picture, saving none of it", async () => {
    const res = await upload(writer, [{ name: "ok.png", bytes: PNG }, { name: "broken.jpg", bytes: JPEG.subarray(0, 12) }]);
    expect(res.status).toBe(415);
    expect(photoRows()).toEqual([]);
    expect(env.PHOTOS.objects.size).toBe(0);
  });

  it("refuses hustle captions and someone else's album", async () => {
    expect((await upload(writer, [{ name: "a.jpg", bytes: JPEG }], { caption: "prints for sale, buy my art" })).status).toBe(400);
    await post(pal, "/albums", { title: "pal's album" });
    const palAlbum = (db().prepare("SELECT id FROM albums").get() as { id: number }).id;
    expect((await upload(writer, [{ name: "a.jpg", bytes: JPEG }], { album_id: String(palAlbum) })).status).toBe(400);
    expect(photoRows()).toEqual([]);
  });

  it("needs a same-site form post and a signed-in member", async () => {
    const form = new FormData();
    form.append("files", new File([JPEG as Uint8Array<ArrayBuffer>], "a.jpg"));
    const cross = await site.fetch(new Request(SITE + "/photos/upload", { method: "POST", headers: { Cookie: writer, Origin: "https://evil.test" }, body: form }), env.siteEnv);
    expect(cross.status).toBe(403);
    const anon = await site.fetch(new Request(SITE + "/photos/upload", { method: "POST", headers: { Origin: SITE }, body: form }), env.siteEnv);
    expect(anon.headers.get("Location")).toBe("/login");
    expect(photoRows()).toEqual([]);
  });

  it("says photos are off when there is no bucket", async () => {
    delete env.siteEnv.PHOTOS;
    const res = await upload(writer, [{ name: "a.jpg", bytes: JPEG }]);
    expect(res.status).toBe(503);
    expect(await get(writer, "/u/writer/photos")).toContain("switched on for this testbed yet");
  });

  it("serves nothing for unknown or malformed photo addresses", async () => {
    for (const path of ["/p/AAAAAAAAAAAAAAAAAAAAAA.jpg", "/p/../photos/x.jpg", "/p/AAAAAAAAAAAAAAAAAAAAAA.svg"]) {
      expect((await fetchContent(env, CONTENT + path)).status).toBe(404);
    }
  });
});

describe("photos as profile backgrounds", () => {
  const bgLayout = (url: string) => ({ version: 1, css: `body { background: url(${url}) no-repeat; }`, containers: [] });
  const frameOf = async (cookie: string, name: string) => {
    const page = await get(cookie, `/u/${name}`);
    return /<iframe class="profile-frame" src="([^"]+)"/.exec(page)![1].replace(/&#38;/g, "&");
  };

  it("lets a sandboxed profile frame load uploaded photos and art", async () => {
    await upload(writer, [{ name: "bg.jpg", bytes: JPEG }]);
    const url = photoUrlFor(photoRows()[0].object_key);
    // A profile without embeds is sandboxed without allow-same-origin: an opaque origin, which a
    // "same-site" resource policy refuses. Media must say "cross-origin"; pages stay "same-site".
    for (const path of [url, CONTENT + "/s/stars.svg"]) {
      const res = await fetchContent(env, path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("Cross-Origin-Resource-Policy"), path).toBe("cross-origin");
      expect(res.headers.get("Content-Security-Policy"), path).toContain("sandbox");
    }
    expect((await saveLayout(env, writer, bgLayout("media:photo-1"))).body.diagnostics).toEqual([]);
    const frame = await fetchContent(env, await frameOf(pal, "writer"));
    expect(frame.status).toBe(200);
    expect(frame.headers.get("Cross-Origin-Resource-Policy")).toBe("same-site");
    expect(frame.headers.get("Content-Security-Policy")).not.toContain("allow-same-origin");
    expect(await frame.text()).toContain(url);
    expect((await fetchContent(env, CONTENT + "/nobody-here-xyz")).headers.get("Cross-Origin-Resource-Policy")).toBe("same-site");
  });

  it("accepts a pasted address of the member's own photo without fetching it", async () => {
    await upload(writer, [{ name: "bg.jpg", bytes: JPEG }]);
    const url = photoUrlFor(photoRows()[0].object_key);
    let fetches = 0;
    // The site Worker can't fetch the content Worker on the same workers.dev zone.
    env.siteEnv.FETCH = async () => {
      fetches++;
      return new Response("unavailable", { status: 403 });
    };
    for (const pasted of [url, url + "?x=1"]) {
      const saved = await saveLayout(env, writer, bgLayout(pasted));
      expect(saved.status).toBe(200);
      expect(saved.body.diagnostics).toEqual([]);
      const compiled = (db().prepare("SELECT compiled_json FROM profiles WHERE user_id = 1").get() as { compiled_json: string }).compiled_json;
      expect(compiled).toContain(`url(${url})`);
      expect(compiled).not.toContain("?x=1");
    }
    expect(await (await fetchContent(env, await frameOf(pal, "writer"))).text()).toContain(url);

    // Someone else's photo, an unknown one, a crafted path and a photo used as a font all fail.
    const refused = [
      [pal, bgLayout(url)],
      [writer, bgLayout(CONTENT + "/p/AAAAAAAAAAAAAAAAAAAAAA.jpg")],
      [writer, bgLayout(CONTENT + "/p/../a/x.mp3")],
      [writer, { version: 1, css: `@font-face { font-family: x; src: url(${url}); }`, containers: [] }],
    ] as const;
    for (const [cookie, layout] of refused) {
      const saved = await saveLayout(env, cookie, layout);
      expect(saved.body.diagnostics?.some((d) => d.message.includes("couldn't be copied")), JSON.stringify(layout)).toBe(true);
    }
    expect((db().prepare("SELECT compiled_json FROM profiles WHERE user_id = 2").get() as { compiled_json: string }).compiled_json).not.toContain(url);
    expect(fetches).toBe(0);
  });
});

describe("albums and editing", () => {
  it("creates albums, files photos in them, and keeps photos when an album is deleted", async () => {
    const created = await post(writer, "/albums", { title: "Summer 2006" });
    const albumId = (db().prepare("SELECT id FROM albums").get() as { id: number }).id;
    expect(created.headers.get("Location")).toBe(`/u/writer/photos?album=${albumId}`);
    await upload(writer, [{ name: "a.jpg", bytes: JPEG }], { album_id: String(albumId) });
    await upload(writer, [{ name: "b.png", bytes: PNG }]);
    const [inAlbum, loose] = photoRows();
    expect(inAlbum.album_id).toBe(albumId);
    expect(loose.album_id).toBeNull();
    const albumPage = await get(pal, `/u/writer/photos?album=${albumId}`);
    expect(albumPage).toContain("Summer 2006");
    expect(albumPage).toContain(photoUrlFor(inAlbum.object_key));
    expect(albumPage).not.toContain(photoUrlFor(loose.object_key));

    await post(writer, `/albums/${albumId}/rename`, { title: "Summer '06" });
    expect(await get(writer, "/u/writer/photos")).toContain("Summer &#39;06");
    await post(pal, `/albums/${albumId}/delete`);
    expect(db().prepare("SELECT COUNT(*) AS n FROM albums").get()).toEqual({ n: 1 });
    await post(writer, `/albums/${albumId}/delete`);
    expect(db().prepare("SELECT COUNT(*) AS n FROM albums").get()).toEqual({ n: 0 });
    expect(photoRows().map((r) => r.album_id)).toEqual([null, null]);
  });

  it("lets only the owner edit, delete or use a photo as their profile picture", async () => {
    await upload(writer, [{ name: "a.jpg", bytes: JPEG }]);
    const { id, object_key } = photoRows()[0];
    await post(pal, `/photos/${id}/edit`, { caption: "hacked" });
    await post(pal, `/photos/${id}/picture`);
    await post(pal, `/photos/${id}/delete`);
    expect(photoRows()[0].caption).toBe("");
    expect(db().prepare("SELECT picture_photo_id FROM users WHERE username = 'pal'").get()).toEqual({ picture_photo_id: null });

    await post(writer, `/photos/${id}/edit`, { caption: "me at the show" });
    expect(photoRows()[0].caption).toBe("me at the show");
    await post(writer, `/photos/${id}/picture`);
    expect(db().prepare("SELECT picture_photo_id FROM users WHERE username = 'writer'").get()).toEqual({ picture_photo_id: id });

    // The picture shows in the profile bar and in the profile's own boxes.
    expect(await get(pal, "/u/writer")).toContain(`<img class="avatar" src="${photoUrlFor(object_key)}"`);
    await saveLayout(env, writer, { version: 1, containers: [{ id: "me", type: "header" }] });
    const profile = await get(pal, "/u/writer");
    const src = /<iframe class="profile-frame" src="([^"]+)"/.exec(profile)![1].replace(/&#38;/g, "&");
    expect(await (await fetchContent(env, src)).text()).toContain(photoUrlFor(object_key));

    await post(writer, `/photos/${id}/delete`);
    expect(photoRows()).toEqual([]);
    expect(env.PHOTOS.objects.size).toBe(0);
    expect(db().prepare("SELECT picture_photo_id FROM users WHERE username = 'writer'").get()).toEqual({ picture_photo_id: null });
    expect((await fetchContent(env, photoUrlFor(object_key))).status).toBe(404);
  });

  it("puts your own photo in a layout with media:photo-<id>, but never someone else's", async () => {
    await upload(writer, [{ name: "a.jpg", bytes: JPEG }]);
    await upload(pal, [{ name: "b.jpg", bytes: JPEG }]);
    const [mine, theirs] = photoRows();
    const layout = (id: number) => ({ version: 1, containers: [{ id: "pic", type: "image", props: { src: `media:photo-${id}`, alt: "me" } }] });
    expect((await saveLayout(env, writer, layout(mine.id))).status).toBe(200);
    let compiled = (db().prepare("SELECT compiled_json FROM profiles WHERE user_id = 1").get() as { compiled_json: string }).compiled_json;
    expect(compiled).toContain(photoUrlFor(mine.object_key));
    // The editor's picture picker lists the member's own photos only.
    const api = (await (await call(env, "GET", "/api/profile", { cookie: writer })).json()) as { photos: { ref: string; url: string }[] };
    expect(api.photos).toEqual([{ ref: `media:photo-${mine.id}`, url: photoUrlFor(mine.object_key), caption: "" }]);
    await saveLayout(env, writer, layout(theirs.id));
    compiled = (db().prepare("SELECT compiled_json FROM profiles WHERE user_id = 1").get() as { compiled_json: string }).compiled_json;
    expect(compiled).not.toContain(theirs.object_key.slice("photos/".length));
  });
});

describe("photo comments", () => {
  beforeEach(async () => {
    await upload(writer, [{ name: "a.jpg", bytes: JPEG }]);
  });
  const id = () => photoRows()[0].id;

  it("posts comments, filters hustle, and lets the author or the owner delete", async () => {
    expect((await post(pal, `/photos/${id()}/comments`, { body: "ur hair!! <3" })).status).toBe(303);
    expect(await get(joey, `/photos/${id()}`)).toContain("ur hair!! &#60;3");
    const hustle = await post(joey, `/photos/${id()}/comments`, { body: "nice, use code SAVE10 at my shop" });
    expect(hustle.status).toBe(400);
    expect(await hustle.text()).toContain(">nice, use code SAVE10 at my shop</textarea>");
    await post(joey, `/photos/${id()}/comments`, { body: "joey was here" });
    const [palsId, joeysId] = (db().prepare("SELECT id FROM photo_comments ORDER BY id").all() as { id: number }[]).map((r) => r.id);
    await post(joey, `/photos/${id()}/comments/delete`, { id: String(palsId) });
    expect(db().prepare("SELECT COUNT(*) AS n FROM photo_comments").get()).toEqual({ n: 2 });
    await post(joey, `/photos/${id()}/comments/delete`, { id: String(joeysId) });
    await post(writer, `/photos/${id()}/comments/delete`, { id: String(palsId) });
    expect(db().prepare("SELECT COUNT(*) AS n FROM photo_comments").get()).toEqual({ n: 0 });
  });

  it("respects blocks: no comments, and the blocked person can't see the photos", async () => {
    await post(writer, "/u/joey/block");
    expect((await post(joey, `/photos/${id()}/comments`, { body: "hey" })).status).toBe(404);
    expect((await call(env, "GET", `/photos/${id()}`, { cookie: joey })).status).toBe(404);
    expect((await call(env, "GET", "/u/writer/photos", { cookie: joey })).status).toBe(404);
    expect(db().prepare("SELECT COUNT(*) AS n FROM photo_comments").get()).toEqual({ n: 0 });
  });
});

describe("fingerprints", () => {
  const storedFingerprint = (objectKey: string) => findFingerprints(env.PHOTOS.objects.get(objectKey)!.bytes, "image/jpeg");

  it("give every photo its own fingerprint, each naming the uploader", async () => {
    await upload(pal, [{ name: "a.jpg", bytes: JPEG }, { name: "b.jpg", bytes: JPEG }]);
    await upload(pal, [{ name: "c.png", bytes: PNG }]);
    const rows = photoRows();
    expect(new Set(rows.map((r) => r.fingerprint)).size).toBe(3);
    for (const r of rows) expect(await readFingerprint(await fpKey(), r.fingerprint)).toBe(2);
    expect(storedFingerprint(rows[0].object_key)).toEqual([rows[0].fingerprint]);
  });

  it("keep the first uploader's fingerprint when someone re-uploads the same file", async () => {
    await upload(pal, [{ name: "a.jpg", bytes: JPEG }]);
    const downloaded = env.PHOTOS.objects.get(photoRows()[0].object_key)!.bytes;
    await upload(joey, [{ name: "saved-from-pal.jpg", bytes: downloaded }]);
    const [palsCopy, joeysCopy] = photoRows();
    expect(joeysCopy.user_id).toBe(3);
    expect(joeysCopy.fingerprint).toBe(palsCopy.fingerprint);
    expect(await readFingerprint(await fpKey(), joeysCopy.fingerprint)).toBe(2);
  });

  it("replace a made-up fingerprint with the uploader's own", async () => {
    await upload(pal, [{ name: "a.jpg", bytes: JPEG }]);
    const real = env.PHOTOS.objects.get(photoRows()[0].object_key)!.bytes;
    const fake = Buffer.from(real);
    const at = fake.indexOf(Buffer.from(photoRows()[0].fingerprint, "latin1"));
    fake.write("0123456789abcdef0123456789abcdef", at, "latin1");
    await upload(joey, [{ name: "forged.jpg", bytes: new Uint8Array(fake) }]);
    const replaced = photoRows()[1].fingerprint;
    expect(replaced).not.toBe("0123456789abcdef0123456789abcdef");
    expect(await readFingerprint(await fpKey(), replaced)).toBe(3);
  });

  it("can be traced by admins only", async () => {
    await upload(pal, [{ name: "a.jpg", bytes: JPEG }]);
    const { id, fingerprint } = photoRows()[0];
    const traced = await get(writer, `/admin/trace?fp=${fingerprint}`);
    expect(traced).toContain("First uploaded by");
    expect(traced).toContain('href="/u/pal"');
    expect(await get(writer, "/admin/trace?fp=0123456789abcdef0123456789abcdef")).toContain("an OurSpace fingerprint (or it was altered)");
    expect((await call(env, "GET", `/admin/trace?fp=${fingerprint}`, { cookie: joey })).status).toBe(404);
    expect(await get(writer, `/photos/${id}`)).toContain(`fingerprint <code>${fingerprint}</code>`);
    expect(await get(joey, `/photos/${id}`)).not.toContain(fingerprint);

    await post(pal, "/settings/delete", { confirm_username: "pal", current_key: await key("pal", "another good password") });
    expect(await get(writer, `/admin/trace?fp=${fingerprint}`)).toContain("account #2, which has since been deleted");
  });

  it("trace from a photo link, a picture address or the file itself, listing every copy", async () => {
    await upload(pal, [{ name: "a.jpg", bytes: JPEG }]);
    const original = photoRows()[0];
    const downloaded = env.PHOTOS.objects.get(original.object_key)!.bytes;
    await upload(joey, [{ name: "saved.jpg", bytes: downloaded }]);
    const copy = photoRows()[1];

    for (const q of [`${SITE}/photos/${copy.id}`, `/photos/${copy.id}`, String(copy.id), photoUrlFor(copy.object_key), original.fingerprint.toUpperCase()]) {
      const traced = await get(writer, `/admin/trace?q=${encodeURIComponent(q)}`);
      expect(traced, q).toContain(`<code>${original.fingerprint}</code>`);
      expect(traced, q).toContain('First uploaded by <a href="/u/pal">');
      expect(traced, q).toContain(`href="/photos/${original.id}"`);
      expect(traced, q).toContain(`href="/photos/${copy.id}"`);
      expect(traced, q).toContain("On OurSpace now (2)");
    }
    expect(await get(writer, `/admin/trace?q=${encodeURIComponent("/photos/999")}`)).toContain("that photo may have been deleted");
    expect(await get(writer, `/photos/${copy.id}`)).toContain(`href="/admin/trace?q=${original.fingerprint}"`);

    const traceFile = (cookie: string, bytes: Uint8Array) => {
      const form = new FormData();
      form.append("file", new File([bytes as Uint8Array<ArrayBuffer>], "found-online.jpg", { type: "image/jpeg" }));
      return site.fetch(new Request(SITE + "/admin/trace", { method: "POST", headers: { Cookie: cookie, Origin: SITE }, body: form }), env.siteEnv);
    };
    const byFile = await (await traceFile(writer, downloaded)).text();
    expect(byFile).toContain('First uploaded by <a href="/u/pal">');
    expect(byFile).toContain("On OurSpace now (2)");
    expect(await (await traceFile(writer, JPEG)).text()).toContain("has no OurSpace fingerprint");
    expect((await traceFile(joey, downloaded)).status).toBe(404);
    expect(env.PHOTOS.objects.size).toBe(2); // the traced file wasn't stored
  });
});

describe("deleting an account", () => {
  it("deletes the member's photo files from storage as well as their rows", async () => {
    await upload(pal, [{ name: "a.jpg", bytes: JPEG }, { name: "b.png", bytes: PNG }]);
    await upload(writer, [{ name: "c.jpg", bytes: JPEG }]);
    await post(pal, `/photos/${photoRows()[2].id}/comments`, { body: "cute" });
    const res = await post(pal, "/settings/delete", { confirm_username: "pal", current_key: await key("pal", "another good password") });
    expect(res.status).toBe(200);
    expect(photoRows().map((r) => r.user_id)).toEqual([1]);
    expect([...env.PHOTOS.objects.keys()]).toEqual([photoRows()[0].object_key]);
    expect(db().prepare("SELECT COUNT(*) AS n FROM photo_comments").get()).toEqual({ n: 0 });
  });
});
