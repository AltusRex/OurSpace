/** The photo library overhaul: one-at-a-time uploads, bulk actions and cropped profile pictures. */
import { beforeEach, describe, expect, it } from "vitest";
import site from "../../server/site/index.js";
import { deriveKeys } from "../../server/shared/crypto.js";
import { readFingerprint } from "../../server/shared/fingerprint.js";
import { findFingerprints } from "../../server/shared/images.js";
import { CROPS_PER_DAY } from "../../server/site/photos.js";
import { BOOT, call, CONTENT, fetchContent, inviteLink, join, key, makeEnv, saveLayout, SITE, type Env } from "./harness.js";

let env: Env;
let writer: string;
let pal: string;
beforeEach(async () => {
  env = makeEnv();
  writer = (await join(env, BOOT, "writer", "correct horse battery", "Writer")).cookie;
  pal = (await join(env, await inviteLink(env, writer, "pal"), "pal", "another good password", "Pal")).cookie;
});

const db = () => env.DB.raw;
const enc = (s: string) => [...s].map((c) => c.charCodeAt(0));
/** A JPEG-shaped file whose EXIF block holds a GPS position. */
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, 19, ...enc("Exif\0\0GPS 37.77N!"), 0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 1, 2, 3, 0xff, 0xd9]);
const PNG = new Uint8Array([0x89, ...enc("PNG\r\n\x1a\n"), 0, 0, 0, 0, ...enc("IEND"), 0, 0, 0, 0]);
const GIF = new Uint8Array([...enc("GIF89a"), 1, 0, 1, 0, 0, 0, 0, 0x3b]);

const photoUrlFor = (objectKey: string) => `${CONTENT}/p/${objectKey.slice("photos/".length)}`;
const photos = () => db().prepare("SELECT id, user_id, album_id, object_key, fingerprint FROM photos ORDER BY id").all() as { id: number; user_id: number; album_id: number | null; object_key: string; fingerprint: string }[];
const crops = () => db().prepare("SELECT user_id, photo_id, object_key, fingerprint, saves FROM picture_crops ORDER BY user_id").all() as { user_id: number; photo_id: number; object_key: string; fingerprint: string; saves: number }[];
const pictureOf = (name: string) => (db().prepare("SELECT picture_photo_id AS id FROM users WHERE username = ?").get(name) as { id: number | null }).id;

function multipart(path: string, cookie: string, fields: Record<string, string | { name: string; bytes: Uint8Array; type?: string }>, origin: string | null = SITE) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, typeof v === "string" ? v : new File([v.bytes as Uint8Array<ArrayBuffer>], v.name, { type: v.type ?? "image/jpeg" }));
  const headers: Record<string, string> = { Cookie: cookie };
  if (origin) headers.Origin = origin;
  return site.fetch(new Request(SITE + path, { method: "POST", headers, body: form }), env.siteEnv);
}
const uploadOne = (cookie: string, bytes = JPEG, extra: Record<string, string> = {}) => multipart("/api/photos/upload", cookie, { file: { name: "pic.jpg", bytes }, ...extra });
const crop = (cookie: string, id: number, bytes = JPEG, type = "image/jpeg") => multipart(`/photos/${id}/crop`, cookie, { file: { name: "picture.jpg", bytes, type } });
function bulk(cookie: string, ids: number[], fields: Record<string, string>) {
  const body = new URLSearchParams(fields);
  for (const id of ids) body.append("ids", String(id));
  return site.fetch(new Request(SITE + "/photos/bulk", { method: "POST", headers: { Cookie: cookie, Origin: SITE, "Content-Type": "application/x-www-form-urlencoded" }, body: body.toString() }), env.siteEnv);
}

describe("the upload API (drag and drop, and the editor)", () => {
  it("stores one picture per request with the same checks as the form, and answers in JSON", async () => {
    const res = await uploadOne(writer, JPEG, { caption: "hi" });
    expect(res.status).toBe(200);
    const [row] = photos();
    expect(await res.json()).toEqual({ photos: [{ id: row.id, ref: `media:photo-${row.id}`, url: photoUrlFor(row.object_key), caption: "hi" }] });
    const stored = env.PHOTOS.objects.get(row.object_key)!.bytes;
    expect(Buffer.from(stored).includes(Buffer.from("GPS"))).toBe(false);
    const fps = findFingerprints(stored, "image/jpeg");
    expect(await readFingerprint((await deriveKeys(env.siteEnv.AUTH_SECRET)).fingerprint, fps[0])).toBe(1);

    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const bad = await uploadOne(writer, svg);
    expect(bad.status).toBe(415);
    expect(((await bad.json()) as { error: string }).error).toContain("isn't a JPEG, PNG, GIF or WebP picture");
    const hustle = await uploadOne(writer, JPEG, { caption: "buy my merch at my store" });
    expect(hustle.status).toBe(400);
    expect(photos()).toHaveLength(1);
  });

  it("keeps the daily limit across single uploads", async () => {
    db().prepare("INSERT INTO photos (user_id, object_key, content_type, bytes, created_at) SELECT 1, 'photos/x' || value || '.jpg', 'image/jpeg', 1, unixepoch() FROM json_each(?)").run(JSON.stringify([...Array(60).keys()]));
    const res = await uploadOne(writer);
    expect(res.status).toBe(429);
    expect(((await res.json()) as { error: string }).error).toContain("limit is 60");
  });

  it("needs a signed-in member and a same-site request", async () => {
    expect((await uploadOne("")).status).toBe(401);
    expect((await multipart("/api/photos/upload", writer, { file: { name: "a.jpg", bytes: JPEG } }, "https://evil.test")).status).toBe(403);
    expect(photos()).toEqual([]);
  });

  it("lists your own photos for the editor, and only yours", async () => {
    await uploadOne(writer);
    await uploadOne(pal);
    const list = (await (await call(env, "GET", "/api/photos", { cookie: writer })).json()) as { ref: string }[];
    expect(list.map((p) => p.ref)).toEqual([`media:photo-${photos()[0].id}`]);
    expect((await call(env, "GET", "/api/photos")).status).toBe(401);
  });
});

describe("the library's bulk actions", () => {
  beforeEach(async () => {
    for (let i = 0; i < 3; i++) await uploadOne(writer);
    await uploadOne(pal);
  });

  it("moves ticked photos into an album, and never someone else's", async () => {
    await call(env, "POST", "/albums", { cookie: writer, form: { title: "Shows" } });
    const albumId = (db().prepare("SELECT id FROM albums").get() as { id: number }).id;
    const [a, b, , theirs] = photos();
    const res = await bulk(writer, [a.id, b.id, theirs.id], { action: "move", album_id: String(albumId) });
    expect(res.headers.get("Location")).toBe(`/u/writer/photos?album=${albumId}`);
    expect(photos().map((p) => p.album_id)).toEqual([albumId, albumId, null, null]);
    // Pal can't move writer's photos into pal's own album either.
    await call(env, "POST", "/albums", { cookie: pal, form: { title: "Mine now" } });
    const palAlbum = (db().prepare("SELECT id FROM albums WHERE user_id = 2").get() as { id: number }).id;
    await bulk(pal, [a.id], { action: "move", album_id: String(palAlbum) });
    expect(photos()[0].album_id).toBe(albumId);
    expect((await bulk(writer, [a.id], { action: "move", album_id: String(palAlbum) })).status).toBe(400);
  });

  it("deletes only with the confirm box ticked, and removes the files", async () => {
    const [a, b, c, theirs] = photos();
    const unconfirmed = await bulk(writer, [a.id, b.id], { action: "delete" });
    expect(unconfirmed.status).toBe(400);
    expect(await unconfirmed.text()).toContain("Yes, delete them");
    expect(photos()).toHaveLength(4);

    await bulk(writer, [a.id, b.id, theirs.id], { action: "delete", confirm: "1" });
    expect(photos().map((p) => p.id)).toEqual([c.id, theirs.id]);
    expect([...env.PHOTOS.objects.keys()].sort()).toEqual([c.object_key, theirs.object_key].sort());
  });

  it("sets exactly one ticked photo as the profile picture", async () => {
    const [a, b] = photos();
    expect((await bulk(writer, [a.id, b.id], { action: "picture" })).status).toBe(400);
    await bulk(writer, [b.id], { action: "picture" });
    expect(pictureOf("writer")).toBe(b.id);
  });

  it("shows checkboxes and the toolbar to the owner only", async () => {
    const own = await (await call(env, "GET", "/u/writer/photos", { cookie: writer })).text();
    expect(own).toContain('action="/photos/bulk"');
    expect(own).toContain(`name="ids" value="${photos()[0].id}"`);
    expect(own).toContain('src="/static/photos.js');
    const theirs = await (await call(env, "GET", "/u/writer/photos", { cookie: pal })).text();
    expect(theirs).not.toContain('action="/photos/bulk"');
    expect(theirs).not.toContain('name="ids"');
  });
});

describe("cropped profile pictures", () => {
  it("saves the crop as its own file carrying the source photo's fingerprint, and shows it everywhere", async () => {
    await uploadOne(writer);
    const src = photos()[0];
    const res = await crop(writer, src.id);
    expect(res.status).toBe(200);
    const [c] = crops();
    expect(c).toMatchObject({ user_id: 1, photo_id: src.id, fingerprint: src.fingerprint });
    expect(await res.json()).toEqual({ url: photoUrlFor(c.object_key) });
    expect(pictureOf("writer")).toBe(src.id);
    const bytes = env.PHOTOS.objects.get(c.object_key)!.bytes;
    expect(Buffer.from(bytes).includes(Buffer.from("GPS"))).toBe(false);
    expect(findFingerprints(bytes, "image/jpeg")).toContain(src.fingerprint);

    // The crop is what members see: profile bar, comments, the profile's own boxes.
    expect(await (await call(env, "GET", "/u/writer", { cookie: pal })).text()).toContain(`<img class="avatar" src="${photoUrlFor(c.object_key)}"`);
    await call(env, "POST", "/u/writer/comments", { cookie: writer, form: { body: "hi me" } });
    expect(await (await call(env, "GET", "/u/writer/comments", { cookie: pal })).text()).toContain(photoUrlFor(c.object_key));
    await saveLayout(env, writer, { version: 1, containers: [{ id: "me", type: "header" }] });
    const profile = await (await call(env, "GET", "/u/writer", { cookie: pal })).text();
    const frame = /<iframe class="profile-frame" src="([^"]+)"/.exec(profile)![1].replace(/&#38;/g, "&");
    expect(await (await fetchContent(env, frame)).text()).toContain(photoUrlFor(c.object_key));
    // ...and it is not a photo in the library.
    expect(photos()).toHaveLength(1);
    expect(await (await call(env, "GET", "/u/writer/photos", { cookie: pal })).text()).not.toContain(photoUrlFor(c.object_key));
  });

  it("replaces the old crop file on a re-crop, and drops it when another photo becomes the picture", async () => {
    await uploadOne(writer);
    await uploadOne(writer, PNG);
    const [a, b] = photos();
    await crop(writer, a.id);
    const first = crops()[0].object_key;
    await crop(writer, a.id, PNG, "image/png");
    const second = crops()[0].object_key;
    expect(second).not.toBe(first);
    expect(env.PHOTOS.objects.has(first)).toBe(false);
    expect(crops()[0].saves).toBe(2);

    await call(env, "POST", `/photos/${b.id}/picture`, { cookie: writer, form: {} });
    expect(crops()).toEqual([]);
    expect(env.PHOTOS.objects.has(second)).toBe(false);
    expect(pictureOf("writer")).toBe(b.id);
  });

  it("only crops your own photos, only into JPEG, PNG or WebP, and only so often", async () => {
    await uploadOne(writer);
    const [a] = photos();
    expect((await crop(pal, a.id)).status).toBe(404);
    expect((await crop(writer, a.id, GIF, "image/gif")).status).toBe(415);
    const html = new TextEncoder().encode("<!doctype html><script>alert(1)</script>");
    expect((await crop(writer, a.id, html, "image/jpeg")).status).toBe(415);
    expect((await multipart(`/photos/${a.id}/crop`, writer, { file: { name: "a.jpg", bytes: JPEG } }, "https://evil.test")).status).toBe(403);
    expect((await crop("", a.id)).status).toBe(401);
    expect(crops()).toEqual([]);
    expect(pictureOf("pal")).toBe(null);

    for (let i = 0; i < CROPS_PER_DAY; i++) expect((await crop(writer, a.id)).status).toBe(200);
    expect((await crop(writer, a.id)).status).toBe(429);
    expect(env.PHOTOS.objects.size).toBe(2); // the photo and one crop: old crops never pile up
  });

  it("goes with its source photo, by single or bulk delete, and with the account", async () => {
    await uploadOne(writer);
    await uploadOne(writer);
    const [a, b] = photos();
    await crop(writer, a.id);
    const cropKey = crops()[0].object_key;
    await call(env, "POST", `/photos/${a.id}/delete`, { cookie: writer, form: {} });
    expect(crops()).toEqual([]);
    expect(env.PHOTOS.objects.has(cropKey)).toBe(false);
    expect(pictureOf("writer")).toBe(null);

    await crop(writer, b.id);
    const cropKey2 = crops()[0].object_key;
    await bulk(writer, [b.id], { action: "delete", confirm: "1" });
    expect(crops()).toEqual([]);
    expect(env.PHOTOS.objects.size).toBe(0);
    expect(env.PHOTOS.objects.has(cropKey2)).toBe(false);

    await uploadOne(pal);
    await crop(pal, photos()[0].id);
    expect(env.PHOTOS.objects.size).toBe(2);
    await call(env, "POST", "/settings/delete", { cookie: pal, form: { confirm_username: "pal", current_key: await key("pal", "another good password") } });
    expect(env.PHOTOS.objects.size).toBe(0);
  });

  it("can be traced by its address like any photo", async () => {
    await uploadOne(pal);
    const src = photos()[0];
    await crop(pal, src.id);
    const traced = await (await call(env, "GET", `/admin/trace?q=${encodeURIComponent(photoUrlFor(crops()[0].object_key))}`, { cookie: writer })).text();
    expect(traced).toContain(`<code>${src.fingerprint}</code>`);
    expect(traced).toContain('First uploaded by <a href="/u/pal">');
  });

  it("is served to the main site for the cropper (CORS for the site origin only)", async () => {
    await uploadOne(writer);
    const res = await fetchContent(env, photoUrlFor(photos()[0].object_key));
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(SITE);
    expect(res.headers.get("Access-Control-Allow-Credentials")).toBe(null);
    expect(res.headers.get("Content-Security-Policy")).toContain("sandbox");
  });
});

describe("choosing a profile picture without script", () => {
  it("uploads and uses a new picture in one step", async () => {
    const res = await multipart("/photos/upload", writer, { files: { name: "me.jpg", bytes: JPEG }, picture: "1" });
    expect(res.status).toBe(303);
    expect(pictureOf("writer")).toBe(photos()[0].id);
    expect(res.headers.get("Location")).toBe(`/photos/${photos()[0].id}`);
  });

  it("offers the picture panel with recent photos in Settings > Profile, and comes back there", async () => {
    await uploadOne(writer);
    const id = photos()[0].id;
    const page = await (await call(env, "GET", "/settings/profile", { cookie: writer })).text();
    expect(page).toContain("No picture yet");
    expect(page).toContain(`action="/photos/${id}/picture"`);
    expect(page).toContain('data-picture-upload');
    const res = await call(env, "POST", `/photos/${id}/picture`, { cookie: writer, form: { back: "settings" } });
    expect(res.headers.get("Location")).toBe("/settings/profile");
    expect(await (await call(env, "GET", "/settings/profile", { cookie: writer })).text()).toContain('alt="Your profile picture"');
  });

  it("shows the picture button outside the edit menu on your own photo", async () => {
    await uploadOne(writer);
    const id = photos()[0].id;
    const page = await (await call(env, "GET", `/photos/${id}`, { cookie: writer })).text();
    const before = page.slice(0, page.indexOf("<details><summary>Edit this photo"));
    expect(before).toContain("Make this my profile picture");
    expect(await (await call(env, "GET", `/photos/${id}`, { cookie: pal })).text()).not.toContain("Make this my profile picture");
  });
});
