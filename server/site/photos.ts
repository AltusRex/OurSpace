/**
 * Photos: uploads, albums, captions, photo comments and the profile picture.
 *
 * Files go to R2 after their type is checked from their bytes and their metadata (EXIF, GPS) is
 * stripped (server/shared/images.ts). The content Worker serves them from its own origin, so a
 * picture can never run as a page on the main site. Captions, album titles and photo comments go
 * through the anti-hustle filter, and blocks apply as they do to profile comments.
 */
import type { D1Database } from "../shared/d1.js";
import { html, type Html } from "../shared/html.js";
import { hustleCheck } from "../shared/hustle.js";
import { findFingerprints, IMAGE_EXT, sniffImage, stripMetadata } from "../shared/images.js";
import { makeFingerprint, readFingerprint } from "../shared/fingerprint.js";
import { readForm, redirect } from "../shared/http.js";
import { deleteObjects, newPhotoKey, PHOTO_PATH, photoUrl, type R2Bucket } from "../shared/r2.js";
import { notFound, page, type Ctx } from "./context.js";
import { findUser } from "./friends.js";
import { loadBlocklist } from "./profile-api.js";
import { BLOCKED_MESSAGE, blockState } from "./safety.js";
import { access, privatePage } from "./privacy.js";
import type { SessionUser } from "./session.js";
import { cleanText, when } from "./social.js";
import { page as layout } from "./views.js";

export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
export const MAX_FILES_PER_UPLOAD = 10;
export const MAX_PHOTOS = 500;
export const UPLOADS_PER_DAY = 60;
export const MAX_ALBUMS = 50;
export const MAX_CAPTION = 300;
export const MAX_ALBUM_TITLE = 60;
export const MAX_PHOTO_COMMENT = 1000;
export const PHOTO_COMMENTS_PER_HOUR = 30;

const OFF = "Photos aren't switched on for this testbed yet. Check back soon!";

interface PhotoRow {
  id: number;
  user_id: number;
  album_id: number | null;
  object_key: string;
  caption: string;
  fingerprint: string;
  created_at: number;
}

interface AlbumRow {
  id: number;
  title: string;
  photos: number;
  cover: string | null;
}

const panel = (title: string, body: Html, cls = "", id = "") =>
  html`<section class="panel ${cls}"${id ? html` id="${id}"` : ""}><h1>${title}</h1><div class="body">${body}</div></section>`;

export const pictureUrl = (ctx: Ctx, objectKey: string | null | undefined): string | null => (objectKey ? photoUrl(ctx.env.CONTENT_ORIGIN, objectKey) : null);

/** A small square profile picture, or nothing. */
export function avatar(ctx: Ctx, objectKey: string | null | undefined, cls = "avatar"): Html | string {
  const src = pictureUrl(ctx, objectKey);
  return src ? html`<img class="${cls}" src="${src}" alt="" loading="lazy">` : "";
}

/** The object key of a member's profile picture. */
export async function pictureKey(db: D1Database, userId: number): Promise<string | null> {
  const row = await db
    .prepare("SELECT p.object_key FROM users u JOIN photos p ON p.id = u.picture_photo_id AND p.user_id = u.id WHERE u.id = ?")
    .bind(userId)
    .first<{ object_key: string }>();
  return row?.object_key ?? null;
}

async function loadPhoto(db: D1Database, id: number): Promise<PhotoRow | null> {
  return db.prepare("SELECT id, user_id, album_id, object_key, caption, fingerprint, created_at FROM photos WHERE id = ?").bind(id).first<PhotoRow>();
}

async function ownerOf(db: D1Database, id: number) {
  return db.prepare("SELECT id, username, display_name FROM users WHERE id = ?").bind(id).first<{ id: number; username: string; display_name: string }>();
}

/* ---------------------------------------------------------------- pages */

export async function userPhotosPage(ctx: Ctx, me: SessionUser, name: string, msg: { error?: string; ok?: string } = {}, status = 200): Promise<Response> {
  const owner = await findUser(ctx.db, name);
  const seen = owner ? await access(ctx.db, me.id, owner.id) : "blocked";
  if (!owner || seen === "blocked") return notFound(ctx, "Nobody here goes by that name.");
  if (seen === "private") return privatePage(ctx, me, owner, pictureUrl(ctx, await pictureKey(ctx.db, owner.id)));
  const mine = owner.id === me.id;
  const albumParam = ctx.url.searchParams.get("album");
  const albumId = albumParam === "none" ? "none" : albumParam && /^\d{1,12}$/.test(albumParam) ? Number(albumParam) : null;
  const [albums, photos, pic] = await Promise.all([
    ctx.db
      .prepare(
        `SELECT a.id, a.title, (SELECT COUNT(*) FROM photos p WHERE p.album_id = a.id) AS photos,
           (SELECT p.object_key FROM photos p WHERE p.album_id = a.id ORDER BY p.created_at DESC, p.id DESC LIMIT 1) AS cover
         FROM albums a WHERE a.user_id = ? ORDER BY a.created_at DESC, a.id DESC`,
      )
      .bind(owner.id)
      .all<AlbumRow>(),
    ctx.db
      .prepare(
        `SELECT id, user_id, album_id, object_key, caption, fingerprint, created_at FROM photos WHERE user_id = ?1
         AND (?2 IS NULL OR (?2 = 'none' AND album_id IS NULL) OR album_id = ?2)
         ORDER BY created_at DESC, id DESC LIMIT 300`,
      )
      .bind(owner.id, albumId)
      .all<PhotoRow>(),
    pictureKey(ctx.db, owner.id),
  ]);
  const album = typeof albumId === "number" ? albums.results.find((a) => a.id === albumId) : undefined;
  if (typeof albumId === "number" && !album) return notFound(ctx, "That album isn't here any more.");
  const heading = album ? album.title : albumId === "none" ? "Not in an album" : "All photos";
  const enabled = !!ctx.env.PHOTOS;

  const uploadForm = html`<form method="post" action="/photos/upload" enctype="multipart/form-data">
${msg.error ? html`<p class="error" role="alert">${msg.error}</p>` : ""}${msg.ok ? html`<p class="ok" role="status">${msg.ok}</p>` : ""}
<label for="photo-files">Pictures <span class="hint">(JPEG, PNG, GIF or WebP, up to ${MAX_FILES_PER_UPLOAD} at once, 8 MB each)</span></label>
<input type="file" id="photo-files" name="files" accept="image/jpeg,image/png,image/gif,image/webp" multiple required>
<label for="photo-album">Album</label>
<select id="photo-album" name="album_id"><option value="">(no album)</option>${albums.results.map(
    (a) => html`<option value="${a.id}"${album?.id === a.id ? html` selected` : ""}>${a.title}</option>`,
  )}</select>
<label for="photo-caption">Caption <span class="hint">(optional, used for every picture in this upload)</span></label>
<input type="text" id="photo-caption" name="caption" maxlength="${MAX_CAPTION}">
<p class="hint">Location and camera details are removed from every picture before it's saved.</p>
<button type="submit">Upload</button>
</form>
<details><summary>New album</summary><form method="post" action="/albums">
<label for="album-title">Album name</label><input type="text" id="album-title" name="title" maxlength="${MAX_ALBUM_TITLE}" required>
<button type="submit">Create album</button></form></details>`;

  return page(
    layout(
      `${owner.display_name}'s photos`,
      me,
      html`<p><a href="/u/${owner.username}">&larr; Back to ${owner.display_name}'s profile</a></p>
${mine ? panel("Add photos", enabled ? uploadForm : html`<p class="muted">${OFF}</p>`) : ""}
${panel(
  `${owner.display_name}'s albums`,
  html`<ul class="albums">
<li><a href="/u/${owner.username}/photos"${albumId === null ? html` aria-current="page"` : ""}>All photos</a></li>
${albums.results.map(
  (a) => html`<li>${a.cover ? avatar(ctx, a.cover, "album-cover") : ""}<a href="/u/${owner.username}/photos?album=${a.id}"${album?.id === a.id ? html` aria-current="page"` : ""}>${a.title}</a> <span class="muted">(${a.photos})</span></li>`,
)}
<li><a href="/u/${owner.username}/photos?album=none"${albumId === "none" ? html` aria-current="page"` : ""}>Not in an album</a></li>
</ul>${
    mine && album
      ? html`<details><summary>Rename or delete this album</summary>
<form method="post" action="/albums/${album.id}/rename"><label for="album-rename">New name</label><input type="text" id="album-rename" name="title" value="${album.title}" maxlength="${MAX_ALBUM_TITLE}" required><button type="submit">Rename</button></form>
<form method="post" action="/albums/${album.id}/delete"><p class="hint">Deleting an album keeps its photos; they move to "Not in an album".</p><button type="submit" class="secondary">Delete album</button></form></details>`
      : ""
  }`,
)}
${panel(
  heading,
  photos.results.length
    ? html`<ul class="photo-grid">${photos.results.map(
        (p) =>
          html`<li><a href="/photos/${p.id}"><img src="${photoUrl(ctx.env.CONTENT_ORIGIN, p.object_key)}" alt="${p.caption || "Photo"}" loading="lazy"></a>${
            pic === p.object_key ? html`<span class="badge-pic">Profile picture</span>` : ""
          }</li>`,
      )}</ul>`
    : html`<p class="muted">No photos here yet.</p>`,
  "",
  "photos",
)}`,
    ),
    status,
  );
}

interface PhotoComment {
  id: number;
  author_id: number;
  username: string;
  display_name: string;
  picture: string | null;
  body: string;
  created_at: number;
}

export async function photoPage(ctx: Ctx, me: SessionUser, id: number, error?: string, draft = "", status = 200): Promise<Response> {
  const photo = await loadPhoto(ctx.db, id);
  const trace = photo && me.is_admin && photo.fingerprint ? await traceFingerprint(ctx, photo.fingerprint) : null;
  if (!photo) return notFound(ctx, "That photo isn't here any more.");
  const seen = await access(ctx.db, me.id, photo.user_id);
  if (seen === "blocked") return notFound(ctx, "That photo isn't here any more.");
  if (seen === "private") return privatePage(ctx, me, (await ownerOf(ctx.db, photo.user_id))!, pictureUrl(ctx, await pictureKey(ctx.db, photo.user_id)));
  const [owner, comments, albums, pic] = await Promise.all([
    ownerOf(ctx.db, photo.user_id),
    ctx.db
      .prepare(
        `SELECT c.id, c.author_id, u.username, u.display_name, pp.object_key AS picture, c.body, c.created_at
         FROM photo_comments c JOIN users u ON u.id = c.author_id LEFT JOIN photos pp ON pp.id = u.picture_photo_id AND pp.user_id = u.id
         WHERE c.photo_id = ? ORDER BY c.created_at, c.id LIMIT 200`,
      )
      .bind(id)
      .all<PhotoComment>(),
    ctx.db.prepare("SELECT id, title FROM albums WHERE user_id = ? ORDER BY title").bind(photo.user_id).all<{ id: number; title: string }>(),
    pictureKey(ctx.db, photo.user_id),
  ]);
  const mine = photo.user_id === me.id;
  const albumTitle = albums.results.find((a) => a.id === photo.album_id)?.title;
  const src = photoUrl(ctx.env.CONTENT_ORIGIN, photo.object_key);
  return page(
    layout(
      photo.caption || `${owner!.display_name}'s photo`,
      me,
      html`<p><a href="/u/${owner!.username}/photos${photo.album_id ? html`?album=${photo.album_id}` : ""}">&larr; ${albumTitle ?? `${owner!.display_name}'s photos`}</a></p>
<section class="panel"><h1>${owner!.display_name}'s photo</h1><div class="body">
<figure class="photo"><img src="${src}" alt="${photo.caption || "Photo"}">${photo.caption ? html`<figcaption>${photo.caption}</figcaption>` : ""}</figure>
<p class="muted">Added ${when(photo.created_at)}${albumTitle ? html` to <a href="/u/${owner!.username}/photos?album=${photo.album_id}">${albumTitle}</a>` : ""}${pic === photo.object_key ? " · Profile picture" : ""}</p>
${trace ? html`<div class="admin-note"><b>Admin:</b> fingerprint <code>${photo.fingerprint}</code>. ${traceLine(trace)}<p><a href="/admin/trace?q=${photo.fingerprint}">Every copy on OurSpace</a></p></div>` : ""}
${
  mine
    ? html`<details><summary>Edit this photo</summary>
<form method="post" action="/photos/${photo.id}/edit">
<label for="edit-caption">Caption</label><input type="text" id="edit-caption" name="caption" value="${photo.caption}" maxlength="${MAX_CAPTION}">
<label for="edit-album">Album</label><select id="edit-album" name="album_id"><option value="">(no album)</option>${albums.results.map(
        (a) => html`<option value="${a.id}"${a.id === photo.album_id ? html` selected` : ""}>${a.title}</option>`,
      )}</select>
<button type="submit">Save</button></form>
<form method="post" action="/photos/${photo.id}/picture" class="inline">${
        pic === photo.object_key
          ? html`<input type="hidden" name="clear" value="1"><button type="submit" class="secondary">Stop using as profile picture</button>`
          : html`<button type="submit">Make this my profile picture</button>`
      }</form>
<form method="post" action="/photos/${photo.id}/delete" class="inline"><button type="submit" class="danger">Delete photo</button></form>
<p class="hint">To put this photo on your profile, add a Picture box in the <a href="/edit">editor</a> and pick it from the list.</p>
</details>`
    : ""
}
</div></section>
${panel(
  `Comments (${comments.results.length})`,
  html`${comments.results.map(
    (c) => html`<article class="comment"><div class="who">${avatar(ctx, c.picture)}<a href="/u/${c.username}">${c.display_name}</a><span class="when">${when(c.created_at)}</span>${
      c.author_id === me.id || mine
        ? html`<form method="post" action="/photos/${photo.id}/comments/delete" class="inline"><input type="hidden" name="id" value="${c.id}"><button type="submit" class="small secondary">Delete</button></form>`
        : ""
    }</div><div class="text">${c.body}</div></article>`,
  )}
<form method="post" action="/photos/${photo.id}/comments">
${error ? html`<p class="error" role="alert">${error}</p>` : ""}
<label for="photo-comment">Leave a comment</label>
<textarea id="photo-comment" name="body" maxlength="${MAX_PHOTO_COMMENT}" required>${draft}</textarea>
<button type="submit">Post comment</button>
</form>`,
  "",
  "comments",
)}`,
    ),
    status,
  );
}

/* ---------------------------------------------------------------- uploads */

async function ownAlbumId(db: D1Database, me: number, raw: string | null | undefined): Promise<number | null | false> {
  if (!raw) return null;
  if (!/^\d{1,12}$/.test(raw)) return false;
  const row = await db.prepare("SELECT id FROM albums WHERE id = ? AND user_id = ?").bind(Number(raw), me).first<{ id: number }>();
  return row ? row.id : false;
}

export async function uploadPost(ctx: Ctx, me: SessionUser): Promise<Response> {
  const bucket = ctx.env.PHOTOS;
  const fail = (error: string, status = 400) => userPhotosPage(ctx, me, me.username, { error }, status);
  if (!bucket) return fail(OFF, 503);
  const type = ctx.req.headers.get("Content-Type") ?? "";
  if (!type.toLowerCase().startsWith("multipart/form-data")) return fail("That upload didn't come through. Try again.");
  const length = Number(ctx.req.headers.get("Content-Length") ?? "0");
  if (length > MAX_FILES_PER_UPLOAD * MAX_PHOTO_BYTES + 64 * 1024) return fail(`That's too much at once. Upload up to ${MAX_FILES_PER_UPLOAD} pictures of 8 MB or less.`, 413);
  let form: FormData;
  try {
    form = await ctx.req.formData();
  } catch {
    return fail("That upload didn't come through. Try again.");
  }
  const files = form.getAll("files").filter((f): f is File => typeof f === "object" && f !== null && "arrayBuffer" in f && (f as File).size > 0);
  if (!files.length) return fail("Pick at least one picture.");
  if (files.length > MAX_FILES_PER_UPLOAD) return fail(`Upload up to ${MAX_FILES_PER_UPLOAD} pictures at a time.`);
  const albumId = await ownAlbumId(ctx.db, me.id, (form.get("album_id") as string | null) ?? "");
  if (albumId === false) return fail("That album isn't yours.");
  const caption = cleanText(String(form.get("caption") ?? ""), MAX_CAPTION).replace(/\s+/g, " ");
  if (caption) {
    const hustle = hustleCheck(caption, await loadBlocklist(ctx.db));
    if (hustle) return fail(`That caption ${hustle}. OurSpace is hustle-free: no selling, tip jars or self-promo.`);
  }
  const counts = await ctx.db
    .prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN created_at > ?2 THEN 1 ELSE 0 END) AS today FROM photos WHERE user_id = ?1")
    .bind(me.id, ctx.now - 86400)
    .first<{ total: number; today: number | null }>();
  if ((counts?.total ?? 0) + files.length > MAX_PHOTOS) return fail(`You can keep up to ${MAX_PHOTOS} photos. Delete some to make room.`, 409);
  if ((counts?.today ?? 0) + files.length > UPLOADS_PER_DAY) return fail(`That's a lot of photos for one day (the limit is ${UPLOADS_PER_DAY}). Try again tomorrow.`, 429);

  const fpKey = (await ctx.keys()).fingerprint;
  const ready: { key: string; type: string; bytes: Uint8Array; fingerprint: string }[] = [];
  for (const f of files) {
    if (f.size > MAX_PHOTO_BYTES) return fail(`"${f.name}" is bigger than 8 MB.`, 413);
    const raw = new Uint8Array(await f.arrayBuffer());
    const kind = sniffImage(raw);
    if (!kind) return fail(`"${f.name}" isn't a JPEG, PNG, GIF or WebP picture.`, 415);
    // A picture that already carries a real OurSpace fingerprint keeps it: it names whoever first
    // uploaded it. Anything else (no fingerprint, or a made-up one) gets a new one of its own
    // naming this uploader.
    let fingerprint = "";
    for (const candidate of findFingerprints(raw, kind).slice(0, 4)) {
      if ((await readFingerprint(fpKey, candidate)) !== null) {
        fingerprint = candidate;
        break;
      }
    }
    fingerprint ||= await makeFingerprint(fpKey, me.id);
    const clean = stripMetadata(raw, kind, fingerprint);
    if (!clean) return fail(`"${f.name}" looks damaged, so it wasn't saved.`, 415);
    ready.push({ key: newPhotoKey(IMAGE_EXT[kind]), type: kind, bytes: clean, fingerprint });
  }
  for (const r of ready) await bucket.put(r.key, r.bytes, { httpMetadata: { contentType: r.type } });
  await ctx.db.batch(
    ready.map((r) =>
      ctx.db
        .prepare("INSERT INTO photos (user_id, album_id, object_key, content_type, bytes, caption, fingerprint, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(me.id, albumId, r.key, r.type, r.bytes.length, caption, r.fingerprint, ctx.now),
    ),
  );
  ctx.track("photo-upload");
  return redirect(`/u/${me.username}/photos${albumId ? `?album=${albumId}` : ""}`);
}

/* ---------------------------------------------------------------- photo actions */

async function myPhoto(ctx: Ctx, me: SessionUser, id: number): Promise<PhotoRow | null> {
  const p = await loadPhoto(ctx.db, id);
  return p && p.user_id === me.id ? p : null;
}

export async function editPost(ctx: Ctx, me: SessionUser, id: number): Promise<Response> {
  const photo = await myPhoto(ctx, me, id);
  if (!photo) return notFound(ctx, "That photo isn't yours or isn't here any more.");
  const form = await readForm(ctx.req);
  const caption = cleanText(form?.get("caption") ?? "", MAX_CAPTION).replace(/\s+/g, " ");
  const albumId = await ownAlbumId(ctx.db, me.id, form?.get("album_id"));
  if (albumId === false) return photoPage(ctx, me, id, "That album isn't yours.", "", 400);
  const hustle = caption ? hustleCheck(caption, await loadBlocklist(ctx.db)) : null;
  if (hustle) return photoPage(ctx, me, id, `That caption ${hustle}. OurSpace is hustle-free.`, "", 400);
  await ctx.db.prepare("UPDATE photos SET caption = ?, album_id = ? WHERE id = ? AND user_id = ?").bind(caption, albumId, id, me.id).run();
  return redirect(`/photos/${id}`);
}

export async function deletePost(ctx: Ctx, me: SessionUser, id: number): Promise<Response> {
  const photo = await myPhoto(ctx, me, id);
  if (!photo) return notFound(ctx, "That photo isn't yours or isn't here any more.");
  if (ctx.env.PHOTOS) await ctx.env.PHOTOS.delete(photo.object_key);
  await ctx.db.prepare("DELETE FROM photos WHERE id = ? AND user_id = ?").bind(id, me.id).run();
  return redirect(`/u/${me.username}/photos${photo.album_id ? `?album=${photo.album_id}` : ""}`);
}

export async function picturePost(ctx: Ctx, me: SessionUser, id: number): Promise<Response> {
  const photo = await myPhoto(ctx, me, id);
  if (!photo) return notFound(ctx, "That photo isn't yours or isn't here any more.");
  const form = await readForm(ctx.req);
  await ctx.db.prepare("UPDATE users SET picture_photo_id = ? WHERE id = ?").bind(form?.get("clear") === "1" ? null : id, me.id).run();
  return redirect(`/photos/${id}`);
}

export async function commentPost(ctx: Ctx, me: SessionUser, id: number): Promise<Response> {
  const photo = await loadPhoto(ctx.db, id);
  if (!photo) return notFound(ctx, "That photo isn't here any more.");
  if ((await access(ctx.db, me.id, photo.user_id)) !== "open") return photoPage(ctx, me, id);
  const form = await readForm(ctx.req);
  const body = cleanText(form?.get("body") ?? "", MAX_PHOTO_COMMENT);
  if (!body) return photoPage(ctx, me, id, "Write something first.", "", 400);
  if ((await blockState(ctx.db, me.id, photo.user_id)) !== "none") return photoPage(ctx, me, id, BLOCKED_MESSAGE, "", 403);
  const hustle = hustleCheck(body, await loadBlocklist(ctx.db));
  if (hustle) {
    ctx.track("comment-hustle");
    return photoPage(ctx, me, id, `This comment wasn't posted because it ${hustle}. OurSpace is hustle-free: no selling, tip jars or self-promo.`, body, 400);
  }
  const recent = await ctx.db.prepare("SELECT COUNT(*) AS n FROM photo_comments WHERE author_id = ? AND created_at > ?").bind(me.id, ctx.now - 3600).first<{ n: number }>();
  if ((recent?.n ?? 0) >= PHOTO_COMMENTS_PER_HOUR) return photoPage(ctx, me, id, "You've posted a lot of comments this hour. Take a breather and try again later.", body, 429);
  await ctx.db.prepare("INSERT INTO photo_comments (photo_id, author_id, body, created_at) VALUES (?, ?, ?, ?)").bind(id, me.id, body, ctx.now).run();
  ctx.track("comment");
  return redirect(`/photos/${id}#comments`);
}

/** The comment's author or the photo's owner can delete a photo comment. */
export async function commentDeletePost(ctx: Ctx, me: SessionUser, id: number): Promise<Response> {
  const form = await readForm(ctx.req);
  const cid = Number(form?.get("id"));
  if (Number.isInteger(cid)) {
    await ctx.db
      .prepare("DELETE FROM photo_comments WHERE id = ? AND photo_id = ? AND (author_id = ? OR EXISTS (SELECT 1 FROM photos p WHERE p.id = ? AND p.user_id = ?))")
      .bind(cid, id, me.id, id, me.id)
      .run();
  }
  return redirect(`/photos/${id}#comments`);
}

/* ---------------------------------------------------------------- albums */

async function albumTitle(ctx: Ctx, raw: string | null | undefined): Promise<{ title: string } | { error: string }> {
  const title = cleanText(raw ?? "", MAX_ALBUM_TITLE).replace(/\s+/g, " ");
  if (!title) return { error: "Give the album a name." };
  const hustle = hustleCheck(title, await loadBlocklist(ctx.db));
  return hustle ? { error: `That album name ${hustle}. OurSpace is hustle-free.` } : { title };
}

export async function albumCreatePost(ctx: Ctx, me: SessionUser): Promise<Response> {
  const form = await readForm(ctx.req);
  const t = await albumTitle(ctx, form?.get("title"));
  if ("error" in t) return userPhotosPage(ctx, me, me.username, { error: t.error }, 400);
  const n = await ctx.db.prepare("SELECT COUNT(*) AS n FROM albums WHERE user_id = ?").bind(me.id).first<{ n: number }>();
  if ((n?.n ?? 0) >= MAX_ALBUMS) return userPhotosPage(ctx, me, me.username, { error: `You can have up to ${MAX_ALBUMS} albums.` }, 409);
  const r = await ctx.db.prepare("INSERT INTO albums (user_id, title, created_at) VALUES (?, ?, ?)").bind(me.id, t.title, ctx.now).run();
  return redirect(`/u/${me.username}/photos?album=${r.meta.last_row_id}`);
}

export async function albumRenamePost(ctx: Ctx, me: SessionUser, id: number): Promise<Response> {
  const form = await readForm(ctx.req);
  const t = await albumTitle(ctx, form?.get("title"));
  if ("error" in t) return userPhotosPage(ctx, me, me.username, { error: t.error }, 400);
  await ctx.db.prepare("UPDATE albums SET title = ? WHERE id = ? AND user_id = ?").bind(t.title, id, me.id).run();
  return redirect(`/u/${me.username}/photos?album=${id}`);
}

export async function albumDeletePost(ctx: Ctx, me: SessionUser, id: number): Promise<Response> {
  await ctx.db.prepare("DELETE FROM albums WHERE id = ? AND user_id = ?").bind(id, me.id).run();
  return redirect(`/u/${me.username}/photos`);
}

/* ---------------------------------------------------------------- fingerprints (admins) */

export type Trace = { state: "invalid" } | { state: "deleted"; id: number } | { state: "found"; id: number; username: string; display_name: string };

/** Who a fingerprint names. Only admins ever see the answer. */
export async function traceFingerprint(ctx: Ctx, hex: string): Promise<Trace> {
  const id = await readFingerprint((await ctx.keys()).fingerprint, hex);
  if (id === null) return { state: "invalid" };
  const user = await ownerOf(ctx.db, id);
  return user ? { state: "found", ...user } : { state: "deleted", id };
}

function traceLine(t: Trace): Html {
  if (t.state === "invalid") return html`<p class="error">That isn't an OurSpace fingerprint (or it was altered).</p>`;
  if (t.state === "deleted") return html`<p>First uploaded by account #${t.id}, which has since been deleted.</p>`;
  return html`<p>First uploaded by <a href="/u/${t.username}"><b>${t.display_name}</b></a> (${t.username}).</p>`;
}

const MAX_TRACE_FILE = 2 * MAX_PHOTO_BYTES;

/**
 * Turns whatever an admin pastes into a fingerprint: the 32 characters themselves, a photo page
 * link (or just its number), or the picture's own address on the content origin. Returns null
 * when it's none of those, or the photo isn't (or is no longer) on OurSpace.
 */
async function fingerprintFromQuery(ctx: Ctx, raw: string): Promise<string | null> {
  const q = raw.trim();
  if (/^[0-9a-fA-F]{32}$/.test(q)) return q.toLowerCase();
  let path = q;
  try {
    if (/^https?:\/\//i.test(q)) path = new URL(q).pathname;
  } catch {
    return null;
  }
  const byId = /^(?:\/photos\/)?(\d{1,12})\/?$/.exec(path);
  const byFile = PHOTO_PATH.exec(path);
  const row = byId
    ? await ctx.db.prepare("SELECT fingerprint FROM photos WHERE id = ?").bind(Number(byId[1])).first<{ fingerprint: string }>()
    : byFile
      ? await ctx.db.prepare("SELECT fingerprint FROM photos WHERE object_key = ?").bind(`photos/${byFile[1]}`).first<{ fingerprint: string }>()
      : null;
  return row?.fingerprint || null;
}

interface Copy {
  id: number;
  created_at: number;
  username: string;
  display_name: string;
}

async function copiesOf(db: D1Database, fingerprint: string): Promise<Copy[]> {
  const rows = await db
    .prepare(
      `SELECT p.id, p.created_at, u.username, u.display_name FROM photos p JOIN users u ON u.id = p.user_id
       WHERE p.fingerprint = ? ORDER BY p.created_at, p.id LIMIT 50`,
    )
    .bind(fingerprint)
    .all<Copy>();
  return rows.results;
}

/**
 * /admin/trace: one box that takes a fingerprint, a photo link or a picture's address, or the
 * picture file itself (read here and thrown away, never stored). The answer names the first
 * uploader and lists every copy of that picture still on OurSpace.
 */
export async function tracePage(ctx: Ctx, me: SessionUser): Promise<Response> {
  let query = (ctx.url.searchParams.get("q") ?? ctx.url.searchParams.get("fp") ?? "").trim().slice(0, 300);
  let fp: string | null = null;
  let problem = "";
  if (ctx.req.method === "POST") {
    query = "";
    const length = Number(ctx.req.headers.get("Content-Length") ?? "0");
    let file: File | null = null;
    if (length <= MAX_TRACE_FILE + 64 * 1024 && (ctx.req.headers.get("Content-Type") ?? "").toLowerCase().startsWith("multipart/form-data")) {
      try {
        const f = (await ctx.req.formData()).get("file");
        if (typeof f === "object" && f !== null && "arrayBuffer" in f && (f as File).size > 0) file = f as File;
      } catch {
        file = null;
      }
    }
    if (!file || file.size > MAX_TRACE_FILE) problem = "Pick a picture of 16 MB or less.";
    else {
      const raw = new Uint8Array(await file.arrayBuffer());
      const kind = sniffImage(raw);
      const found = kind ? findFingerprints(raw, kind) : [];
      const key = (await ctx.keys()).fingerprint;
      for (const candidate of found.slice(0, 4)) {
        if ((await readFingerprint(key, candidate)) !== null) {
          fp = candidate.toLowerCase();
          break;
        }
      }
      if (!kind) problem = "That file isn't a JPEG, PNG, GIF or WebP picture.";
      else if (!fp)
        problem = found.length
          ? "That picture's fingerprint isn't a real OurSpace one (or it was altered)."
          : "That picture has no OurSpace fingerprint. It may have been screenshotted, cropped or re-saved by another app, which drops it.";
    }
  } else if (query) {
    fp = await fingerprintFromQuery(ctx, query);
    if (!fp) problem = "Paste a fingerprint (32 characters), a photo link, or a picture's address. If it's a link, that photo may have been deleted.";
  }
  const trace = fp ? await traceFingerprint(ctx, fp) : null;
  const copies = fp && trace?.state !== "invalid" ? await copiesOf(ctx.db, fp) : [];
  const result = trace
    ? html`<div class="trace-result"><p>Fingerprint <code>${fp!}</code></p>${traceLine(trace)}
${
  trace.state === "invalid"
    ? ""
    : copies.length
      ? html`<p>On OurSpace now (${copies.length}${copies.length === 50 ? "+" : ""}):</p><ul class="trace-copies">${copies.map(
          (c) => html`<li><a href="/photos/${c.id}">Photo #${c.id}</a> by <a href="/u/${c.username}">${c.display_name}</a> (${c.username}), ${when(c.created_at)}</li>`,
        )}</ul>`
      : html`<p class="muted">No copies of it are on OurSpace any more.</p>`
}</div>`
    : "";
  return page(
    layout(
      "Trace a photo",
      me,
      panel(
        "Trace a photo",
        html`<p>Every photo uploaded to OurSpace carries its own fingerprint naming the account that first uploaded it. Only this page can read it.</p>
<form method="get" action="/admin/trace"><label for="q">Photo link, picture address or fingerprint</label><input type="text" id="q" name="q" value="${query}" maxlength="300" autocomplete="off" spellcheck="false" required><button type="submit">Trace</button></form>
<form method="post" action="/admin/trace" enctype="multipart/form-data"><label for="trace-file">Or pick the picture file</label><input type="file" id="trace-file" name="file" accept="image/jpeg,image/png,image/gif,image/webp" required><button type="submit">Trace file</button></form>
<p class="muted">A file is read here and thrown away; it's never stored.</p>
${problem ? html`<p class="error">${problem}</p>` : ""}${result}`,
        "narrow",
      ),
    ),
  );
}

/* ---------------------------------------------------------------- account deletion */

/** Removes every stored photo file of a member. Run before their account row is deleted. */
export async function deleteAllPhotoFiles(db: D1Database, bucket: R2Bucket | undefined, userId: number): Promise<void> {
  const rows = await db.prepare("SELECT object_key FROM photos WHERE user_id = ?").bind(userId).all<{ object_key: string }>();
  if (!rows.results.length) return;
  if (!bucket) throw new Error("photos exist but the PHOTOS bucket is not bound");
  await deleteObjects(
    bucket,
    rows.results.map((r) => r.object_key),
  );
}
