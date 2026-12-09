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
import { PICTURE } from "../shared/profile-data.js";
import { readForm, redirect } from "../shared/http.js";
import { deleteObjects, newPhotoKey, PHOTO_PATH, photoUrl, type R2Bucket } from "../shared/r2.js";
import { json, notFound, page, type Ctx } from "./context.js";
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

/** The object key of a member's profile picture (their crop of it, when they made one). */
export async function pictureKey(db: D1Database, userId: number): Promise<string | null> {
  const row = await db.prepare(`SELECT ${PICTURE("u")} AS object_key FROM users u WHERE u.id = ?`).bind(userId).first<{ object_key: string | null }>();
  return row?.object_key ?? null;
}

/** Which of their photos is a member's profile picture, and the address of what's shown. */
export interface PictureInfo {
  photoId: number | null;
  /** What everyone sees: the crop, or the whole photo. */
  url: string | null;
  /** The whole photo, for cropping again. */
  sourceUrl: string | null;
  cropped: boolean;
}

export async function pictureInfo(ctx: Ctx, userId: number): Promise<PictureInfo> {
  const row = await ctx.db
    .prepare(
      `SELECT p.id, p.object_key AS source, ${PICTURE("u")} AS object_key, EXISTS (SELECT 1 FROM picture_crops c WHERE c.user_id = u.id AND c.photo_id = p.id) AS cropped
       FROM users u JOIN photos p ON p.id = u.picture_photo_id AND p.user_id = u.id WHERE u.id = ?`,
    )
    .bind(userId)
    .first<{ id: number; source: string; object_key: string; cropped: number }>();
  return row
    ? { photoId: row.id, url: pictureUrl(ctx, row.object_key), sourceUrl: pictureUrl(ctx, row.source), cropped: !!row.cropped }
    : { photoId: null, url: null, sourceUrl: null, cropped: false };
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
    pictureInfo(ctx, owner.id),
  ]);
  const album = typeof albumId === "number" ? albums.results.find((a) => a.id === albumId) : undefined;
  if (typeof albumId === "number" && !album) return notFound(ctx, "That album isn't here any more.");
  const heading = album ? album.title : albumId === "none" ? "Not in an album" : "All photos";
  const enabled = !!ctx.env.PHOTOS;
  const notice = html`${msg.error ? html`<p class="error" role="alert">${msg.error}</p>` : ""}${msg.ok ? html`<p class="ok" role="status">${msg.ok}</p>` : ""}`;
  const albumOptions = (selected: number | undefined) =>
    html`<option value="">(no album)</option>${albums.results.map((a) => html`<option value="${a.id}"${selected === a.id ? html` selected` : ""}>${a.title}</option>`)}`;

  // Without script this is a plain form. photos.js turns it into a drop zone that sends each
  // picture on its own, with a progress bar, as soon as it's dropped or picked.
  const uploadForm = html`<form method="post" action="/photos/upload" enctype="multipart/form-data" class="uploader" data-uploader>
${notice}
<label class="dropzone" for="photo-files"><b>Drop pictures here</b> or click to pick them
<span class="hint">JPEG, PNG, GIF or WebP, 8 MB each, up to ${UPLOADS_PER_DAY} a day</span></label>
<input type="file" id="photo-files" name="files" accept="image/jpeg,image/png,image/gif,image/webp" multiple required>
<div class="upload-options">
<label for="photo-album">Put them in</label>
<select id="photo-album" name="album_id">${albumOptions(album?.id)}</select>
<label for="photo-caption">Caption <span class="hint">(optional, for every picture in this batch)</span></label>
<input type="text" id="photo-caption" name="caption" maxlength="${MAX_CAPTION}">
</div>
<p class="hint">Location and camera details are removed from every picture before it's saved.</p>
<button type="submit" data-nojs>Upload</button>
<ul class="upload-list" aria-live="polite"></ul>
</form>
<details><summary>New album</summary><form method="post" action="/albums">
<label for="album-title">Album name</label><input type="text" id="album-title" name="title" maxlength="${MAX_ALBUM_TITLE}" required>
<button type="submit">Create album</button></form></details>`;

  const tile = (p: PhotoRow) => {
    const src = photoUrl(ctx.env.CONTENT_ORIGIN, p.object_key);
    const img = html`<a href="/photos/${p.id}"><img src="${src}" alt="${p.caption || "Photo"}" loading="lazy"></a>${
      pic.photoId === p.id ? html`<span class="badge-pic">Profile picture</span>` : ""
    }`;
    return mine
      ? html`<li data-photo="${p.id}" data-src="${src}"><input type="checkbox" class="pick" name="ids" value="${p.id}" id="pick-${p.id}" aria-label="Select ${p.caption || `photo ${p.id}`}">${img}</li>`
      : html`<li>${img}</li>`;
  };
  const grid = photos.results.length ? html`<ul class="photo-grid" data-grid>${photos.results.map(tile)}</ul>` : html`<ul class="photo-grid" data-grid></ul><p class="muted" data-empty>No photos here yet.</p>`;
  const library = mine
    ? html`<form method="post" action="/photos/bulk" class="library" data-library>
<input type="hidden" name="back_album" value="${albumId === null ? "" : String(albumId)}">
<div class="toolbar" role="group" aria-label="With the ticked photos">
<span class="sel-count" data-count>Tick photos to move, delete or use them.</span>
<button type="button" class="small secondary" data-select-all hidden>Select all</button>
<span class="tool"><label for="bulk-album">Move to</label><select id="bulk-album" name="album_id">${albumOptions(undefined)}</select><button type="submit" name="action" value="move" class="small secondary">Move</button></span>
<button type="submit" name="action" value="picture" class="small secondary" data-use-picture>Use as profile picture</button>
<span class="tool"><label class="check"><input type="checkbox" name="confirm" value="1"> Yes, delete them</label><button type="submit" name="action" value="delete" class="small danger">Delete</button></span>
</div>
${grid}</form>`
    : grid;

  return page(
    layout(
      `${owner.display_name}'s photos`,
      me,
      html`<p><a href="/u/${owner.username}">&larr; Back to ${owner.display_name}'s profile</a></p>
${mine && enabled ? panel("Profile picture", picturePanel(pic)) : ""}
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
${panel(heading, library, "", "photos")}`,
      { photos: mine },
    ),
    status,
  );
}

/**
 * The member's current profile picture with the ways to change it: upload a new one (no script:
 * it's used whole; with script, the cropper opens right after), crop the current one again, or
 * remove it. `choices` adds a row of their recent photos to pick from (Settings > Profile).
 */
export function picturePanel(pic: PictureInfo, choices: { id: number; url: string; caption: string }[] = [], back = ""): Html {
  return html`<div class="picture-panel">
<div class="picture-now">${pic.url ? html`<img class="avatar-big" src="${pic.url}" alt="Your profile picture">` : html`<div class="avatar-big empty">No picture yet</div>`}</div>
<div class="picture-actions">
<form method="post" action="/photos/upload" enctype="multipart/form-data" data-picture-upload>
<input type="hidden" name="picture" value="1">
<label for="picture-file">Upload a new picture</label>
<input type="file" id="picture-file" name="files" accept="image/jpeg,image/png,image/gif,image/webp" required>
<button type="submit" data-nojs>Upload and use it</button>
<p class="hint">You'll be able to crop it to a square right after. It's saved to your photos too.</p>
</form>
${
  pic.photoId !== null
    ? html`<div class="picture-buttons"><button type="button" class="secondary" data-crop="${pic.photoId}" data-src="${pic.sourceUrl!}" hidden>${pic.cropped ? "Re-crop" : "Crop"}</button>
<form method="post" action="/photos/${pic.photoId}/picture" class="inline"><input type="hidden" name="clear" value="1">${back ? html`<input type="hidden" name="back" value="${back}">` : ""}<button type="submit" class="secondary">Remove picture</button></form></div>`
    : ""
}
${
  choices.length
    ? html`<p class="hint">Or pick one of your photos:</p><ul class="picture-choices">${choices.map(
        (c) =>
          html`<li><form method="post" action="/photos/${c.id}/picture">${back ? html`<input type="hidden" name="back" value="${back}">` : ""}<button type="submit" class="choice" data-crop="${c.id}" data-src="${c.url}" title="${c.caption || "Use this photo"}"${pic.photoId === c.id ? html` aria-current="true"` : ""}><img src="${c.url}" alt="${c.caption || `Photo ${c.id}`}" loading="lazy"></button></form></li>`,
      )}</ul>`
    : ""
}
</div></div>`;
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
    pictureInfo(ctx, photo.user_id),
  ]);
  const isPicture = pic.photoId === photo.id;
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
<p class="muted">Added ${when(photo.created_at)}${albumTitle ? html` to <a href="/u/${owner!.username}/photos?album=${photo.album_id}">${albumTitle}</a>` : ""}${isPicture ? " · Profile picture" : ""}</p>
${trace ? html`<div class="admin-note"><b>Admin:</b> fingerprint <code>${photo.fingerprint}</code>. ${traceLine(trace)}<p><a href="/admin/trace?q=${photo.fingerprint}">Every copy on OurSpace</a></p></div>` : ""}
${
  mine
    ? html`<div class="picture-buttons"><form method="post" action="/photos/${photo.id}/picture" class="inline">${
        isPicture
          ? html`<button type="button" data-crop="${photo.id}" data-src="${src}" hidden>Re-crop profile picture</button> <input type="hidden" name="clear" value="1"><button type="submit" class="secondary">Stop using as profile picture</button>`
          : html`<button type="submit" data-crop="${photo.id}" data-src="${src}">Make this my profile picture</button>`
      }</form></div>
<details><summary>Edit this photo</summary>
<form method="post" action="/photos/${photo.id}/edit">
<label for="edit-caption">Caption</label><input type="text" id="edit-caption" name="caption" value="${photo.caption}" maxlength="${MAX_CAPTION}">
<label for="edit-album">Album</label><select id="edit-album" name="album_id"><option value="">(no album)</option>${albums.results.map(
        (a) => html`<option value="${a.id}"${a.id === photo.album_id ? html` selected` : ""}>${a.title}</option>`,
      )}</select>
<button type="submit">Save</button></form>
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
      { photos: mine },
    ),
    status,
  );
}

/** The profile picture panel for Settings > Profile, with the member's recent photos to pick from. */
export async function settingsPicture(ctx: Ctx, me: SessionUser): Promise<Html | undefined> {
  if (!ctx.env.PHOTOS) return undefined;
  const [pic, recent] = await Promise.all([
    pictureInfo(ctx, me.id),
    ctx.db.prepare("SELECT id, object_key, caption FROM photos WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 12").bind(me.id).all<{ id: number; object_key: string; caption: string }>(),
  ]);
  return picturePanel(
    pic,
    recent.results.map((p) => ({ id: p.id, url: photoUrl(ctx.env.CONTENT_ORIGIN, p.object_key), caption: p.caption })),
    "settings",
  );
}

/* ---------------------------------------------------------------- uploads */

async function ownAlbumId(db: D1Database, me: number, raw: string | null | undefined): Promise<number | null | false> {
  if (!raw) return null;
  if (!/^\d{1,12}$/.test(raw)) return false;
  const row = await db.prepare("SELECT id FROM albums WHERE id = ? AND user_id = ?").bind(Number(raw), me).first<{ id: number }>();
  return row ? row.id : false;
}

type Stored = { id: number; key: string; caption: string };
type Outcome = { ok: Stored[]; albumId: number | null } | { error: string; status: number };

function filesOf(form: FormData): File[] {
  return [...form.getAll("files"), ...form.getAll("file")].filter((f): f is File => typeof f === "object" && f !== null && "arrayBuffer" in f && (f as File).size > 0);
}

/** Reads a multipart upload of up to `maxFiles` pictures; null when it isn't one. */
async function readUpload(ctx: Ctx, maxFiles: number, maxBytes = MAX_PHOTO_BYTES): Promise<FormData | { error: string; status: number }> {
  const type = ctx.req.headers.get("Content-Type") ?? "";
  if (!type.toLowerCase().startsWith("multipart/form-data")) return { error: "That upload didn't come through. Try again.", status: 400 };
  const length = Number(ctx.req.headers.get("Content-Length") ?? "0");
  if (length > maxFiles * maxBytes + 64 * 1024) return { error: `That's too much at once. Upload up to ${maxFiles} pictures of 8 MB or less.`, status: 413 };
  try {
    return await ctx.req.formData();
  } catch {
    return { error: "That upload didn't come through. Try again.", status: 400 };
  }
}

/**
 * The one way pictures get stored: checks the limits, the type (from the bytes), the caption and
 * the album, strips metadata and writes the fingerprint, then saves files and rows. All or none.
 */
async function storePhotos(ctx: Ctx, me: SessionUser, form: FormData): Promise<Outcome> {
  const bucket = ctx.env.PHOTOS;
  if (!bucket) return { error: OFF, status: 503 };
  const files = filesOf(form);
  if (!files.length) return { error: "Pick at least one picture.", status: 400 };
  if (files.length > MAX_FILES_PER_UPLOAD) return { error: `Upload up to ${MAX_FILES_PER_UPLOAD} pictures at a time.`, status: 400 };
  const albumId = await ownAlbumId(ctx.db, me.id, (form.get("album_id") as string | null) ?? "");
  if (albumId === false) return { error: "That album isn't yours.", status: 400 };
  const caption = cleanText(String(form.get("caption") ?? ""), MAX_CAPTION).replace(/\s+/g, " ");
  if (caption) {
    const hustle = hustleCheck(caption, await loadBlocklist(ctx.db));
    if (hustle) return { error: `That caption ${hustle}. OurSpace is hustle-free: no selling, tip jars or self-promo.`, status: 400 };
  }
  const counts = await ctx.db
    .prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN created_at > ?2 THEN 1 ELSE 0 END) AS today FROM photos WHERE user_id = ?1")
    .bind(me.id, ctx.now - 86400)
    .first<{ total: number; today: number | null }>();
  if ((counts?.total ?? 0) + files.length > MAX_PHOTOS) return { error: `You can keep up to ${MAX_PHOTOS} photos. Delete some to make room.`, status: 409 };
  if ((counts?.today ?? 0) + files.length > UPLOADS_PER_DAY) return { error: `That's a lot of photos for one day (the limit is ${UPLOADS_PER_DAY}). Try again tomorrow.`, status: 429 };

  const fpKey = (await ctx.keys()).fingerprint;
  const ready: { key: string; type: string; bytes: Uint8Array; fingerprint: string }[] = [];
  for (const f of files) {
    if (f.size > MAX_PHOTO_BYTES) return { error: `"${f.name}" is bigger than 8 MB.`, status: 413 };
    const raw = new Uint8Array(await f.arrayBuffer());
    const kind = sniffImage(raw);
    if (!kind) return { error: `"${f.name}" isn't a JPEG, PNG, GIF or WebP picture.`, status: 415 };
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
    if (!clean) return { error: `"${f.name}" looks damaged, so it wasn't saved.`, status: 415 };
    ready.push({ key: newPhotoKey(IMAGE_EXT[kind]), type: kind, bytes: clean, fingerprint });
  }
  for (const r of ready) await bucket.put(r.key, r.bytes, { httpMetadata: { contentType: r.type } });
  const results = await ctx.db.batch(
    ready.map((r) =>
      ctx.db
        .prepare("INSERT INTO photos (user_id, album_id, object_key, content_type, bytes, caption, fingerprint, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(me.id, albumId, r.key, r.type, r.bytes.length, caption, r.fingerprint, ctx.now),
    ),
  );
  ctx.track("photo-upload");
  return { ok: ready.map((r, i) => ({ id: Number(results[i].meta.last_row_id), key: r.key, caption })), albumId };
}

/** The no-script upload form. With "picture" ticked, the first new photo becomes the profile picture. */
export async function uploadPost(ctx: Ctx, me: SessionUser): Promise<Response> {
  const form = await readUpload(ctx, MAX_FILES_PER_UPLOAD);
  const out = form instanceof FormData ? await storePhotos(ctx, me, form) : form;
  if ("error" in out) return userPhotosPage(ctx, me, me.username, { error: out.error }, out.status);
  if ((form as FormData).get("picture") === "1") {
    await setPicture(ctx, me.id, out.ok[0].id);
    return redirect(`/photos/${out.ok[0].id}`);
  }
  return redirect(`/u/${me.username}/photos${out.albumId ? `?album=${out.albumId}` : ""}`);
}

const photoJson = (ctx: Ctx, p: { id: number; key: string; caption: string }) => ({ id: p.id, ref: `media:photo-${p.id}`, url: photoUrl(ctx.env.CONTENT_ORIGIN, p.key), caption: p.caption });

/**
 * POST /api/photos/upload: the drag-and-drop uploader and the editor send one picture per request,
 * so each gets its own progress bar and its own error. Same checks as the form.
 */
export async function uploadApi(ctx: Ctx, me: SessionUser): Promise<Response> {
  const form = await readUpload(ctx, MAX_FILES_PER_UPLOAD);
  const out = form instanceof FormData ? await storePhotos(ctx, me, form) : form;
  if ("error" in out) return json({ error: out.error }, out.status);
  return json({ photos: out.ok.map((p) => photoJson(ctx, p)) });
}

/** GET /api/photos: the member's own photos, newest first (the editor's picture picker). */
export async function listApi(ctx: Ctx, me: SessionUser): Promise<Response> {
  const rows = await ctx.db
    .prepare("SELECT id, object_key, caption FROM photos WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 300")
    .bind(me.id)
    .all<{ id: number; object_key: string; caption: string }>();
  return json(rows.results.map((p) => photoJson(ctx, { id: p.id, key: p.object_key, caption: p.caption })));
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
  await deletePhotos(ctx, me.id, [photo]);
  return redirect(`/u/${me.username}/photos${photo.album_id ? `?album=${photo.album_id}` : ""}`);
}

/** Deletes the member's own photos: files first (with any crop made from them), then rows. */
async function deletePhotos(ctx: Ctx, userId: number, photos: { id: number; object_key: string }[]): Promise<void> {
  if (!photos.length) return;
  const ids = photos.map((p) => p.id);
  const marks = ids.map(() => "?").join(",");
  const crop = await ctx.db
    .prepare(`SELECT object_key FROM picture_crops WHERE user_id = ? AND photo_id IN (${marks})`)
    .bind(userId, ...ids)
    .first<{ object_key: string }>();
  const keys = [...photos.map((p) => p.object_key), ...(crop ? [crop.object_key] : [])];
  if (ctx.env.PHOTOS) await deleteObjects(ctx.env.PHOTOS, keys);
  await ctx.db.batch([
    ctx.db.prepare(`DELETE FROM picture_crops WHERE user_id = ? AND photo_id IN (${marks})`).bind(userId, ...ids),
    ctx.db.prepare(`UPDATE users SET picture_photo_id = NULL WHERE id = ? AND picture_photo_id IN (${marks})`).bind(userId, ...ids),
    ctx.db.prepare(`DELETE FROM photos WHERE user_id = ? AND id IN (${marks})`).bind(userId, ...ids),
  ]);
}

/** Removes the member's saved crop (file and row), if any. */
async function dropCrop(ctx: Ctx, userId: number): Promise<void> {
  const crop = await ctx.db.prepare("SELECT object_key FROM picture_crops WHERE user_id = ?").bind(userId).first<{ object_key: string }>();
  if (!crop) return;
  if (ctx.env.PHOTOS) await ctx.env.PHOTOS.delete(crop.object_key);
  await ctx.db.prepare("DELETE FROM picture_crops WHERE user_id = ?").bind(userId).run();
}

/** Makes one of the member's own photos (or nothing) their profile picture, uncropped. */
async function setPicture(ctx: Ctx, userId: number, photoId: number | null): Promise<void> {
  await dropCrop(ctx, userId);
  await ctx.db.prepare("UPDATE users SET picture_photo_id = ? WHERE id = ?").bind(photoId, userId).run();
}

export async function picturePost(ctx: Ctx, me: SessionUser, id: number): Promise<Response> {
  const photo = await myPhoto(ctx, me, id);
  if (!photo) return notFound(ctx, "That photo isn't yours or isn't here any more.");
  const form = await readForm(ctx.req);
  await setPicture(ctx, me.id, form?.get("clear") === "1" ? null : id);
  return redirect(form?.get("back") === "settings" ? "/settings/profile" : `/photos/${id}`);
}

export const MAX_CROP_BYTES = 2 * 1024 * 1024;
export const CROPS_PER_DAY = 30;

/**
 * POST /photos/<id>/crop: the square the member chose from one of their own photos, cut out in
 * their browser. It's checked like any upload (type from its bytes, metadata stripped) and gets
 * the source photo's fingerprint, then becomes their profile picture. It replaces any older crop.
 */
export async function cropPost(ctx: Ctx, me: SessionUser, id: number): Promise<Response> {
  const bucket = ctx.env.PHOTOS;
  if (!bucket) return json({ error: OFF }, 503);
  const photo = await myPhoto(ctx, me, id);
  if (!photo) return json({ error: "That photo isn't yours or isn't here any more." }, 404);
  const form = await readUpload(ctx, 1, MAX_CROP_BYTES);
  if (!(form instanceof FormData)) return json({ error: form.error }, form.status);
  const file = filesOf(form)[0];
  if (!file || file.size > MAX_CROP_BYTES) return json({ error: "That crop didn't come through. Try again." }, 400);
  const old = await ctx.db
    .prepare("SELECT object_key, saves, window_start FROM picture_crops WHERE user_id = ?")
    .bind(me.id)
    .first<{ object_key: string; saves: number; window_start: number }>();
  const fresh = !old || old.window_start <= ctx.now - 86400;
  const saves = fresh ? 1 : old.saves + 1;
  if (saves > CROPS_PER_DAY) return json({ error: `That's a lot of re-crops for one day (the limit is ${CROPS_PER_DAY}). Try again tomorrow.` }, 429);
  const raw = new Uint8Array(await file.arrayBuffer());
  const kind = sniffImage(raw);
  if (!kind || kind === "image/gif") return json({ error: "That crop isn't a JPEG, PNG or WebP picture." }, 415);
  const clean = stripMetadata(raw, kind, photo.fingerprint);
  if (!clean) return json({ error: "That crop looks damaged, so it wasn't saved." }, 415);
  const key = newPhotoKey(IMAGE_EXT[kind]);
  await bucket.put(key, clean, { httpMetadata: { contentType: kind } });
  await ctx.db.batch([
    ctx.db
      .prepare(
        `INSERT INTO picture_crops (user_id, photo_id, object_key, content_type, bytes, fingerprint, saves, window_start, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(user_id) DO UPDATE SET photo_id = ?2, object_key = ?3, content_type = ?4, bytes = ?5, fingerprint = ?6, saves = ?7, window_start = ?8, created_at = ?9`,
      )
      .bind(me.id, id, key, kind, clean.length, photo.fingerprint, saves, fresh ? ctx.now : old.window_start, ctx.now),
    ctx.db.prepare("UPDATE users SET picture_photo_id = ? WHERE id = ?").bind(id, me.id),
  ]);
  if (old) await bucket.delete(old.object_key);
  return json({ url: photoUrl(ctx.env.CONTENT_ORIGIN, key) });
}

/**
 * POST /photos/bulk: the library's checkboxes. Move to an album, delete (only with the confirm
 * box ticked), or make the one picked photo the profile picture. Only ever the member's own photos.
 */
export async function bulkPost(ctx: Ctx, me: SessionUser): Promise<Response> {
  const form = await readForm(ctx.req);
  const back = (msg: { error?: string; ok?: string }, status = 400) => userPhotosPage(ctx, me, me.username, msg, status);
  if (!form) return back({ error: "That didn't come through. Try again." });
  const ids = [...new Set(form.getAll("ids").filter((v) => /^\d{1,12}$/.test(v)).map(Number))].slice(0, MAX_PHOTOS);
  if (!ids.length) return back({ error: "Tick at least one photo first." });
  const marks = ids.map(() => "?").join(",");
  const mine = (await ctx.db.prepare(`SELECT id, object_key, album_id FROM photos WHERE user_id = ? AND id IN (${marks})`).bind(me.id, ...ids).all<{ id: number; object_key: string; album_id: number | null }>()).results;
  if (!mine.length) return back({ error: "Those photos aren't yours or aren't here any more." });
  const action = form.get("action");
  const albumParam = form.get("back_album");
  const to = (album: string | null) => redirect(`/u/${me.username}/photos${album && /^(\d{1,12}|none)$/.test(album) ? `?album=${album}` : ""}`);
  if (action === "move") {
    const albumId = await ownAlbumId(ctx.db, me.id, form.get("album_id"));
    if (albumId === false) return back({ error: "That album isn't yours." });
    await ctx.db.prepare(`UPDATE photos SET album_id = ? WHERE user_id = ? AND id IN (${mine.map(() => "?").join(",")})`).bind(albumId, me.id, ...mine.map((p) => p.id)).run();
    return to(albumId === null ? "none" : String(albumId));
  }
  if (action === "delete") {
    if (form.get("confirm") !== "1") return back({ error: `Tick "Yes, delete them" to delete ${mine.length === 1 ? "that photo" : `those ${mine.length} photos`}.` });
    await deletePhotos(ctx, me.id, mine);
    return to(albumParam);
  }
  if (action === "picture") {
    if (mine.length !== 1) return back({ error: "Pick just one photo for your profile picture." });
    await setPicture(ctx, me.id, mine[0].id);
    return redirect(`/photos/${mine[0].id}`);
  }
  return back({ error: "Choose what to do with the ticked photos." });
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
      ? await ctx.db
          .prepare("SELECT fingerprint FROM photos WHERE object_key = ?1 UNION ALL SELECT fingerprint FROM picture_crops WHERE object_key = ?1")
          .bind(`photos/${byFile[1]}`)
          .first<{ fingerprint: string }>()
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
  const rows = await db
    .prepare("SELECT object_key FROM photos WHERE user_id = ?1 UNION ALL SELECT object_key FROM picture_crops WHERE user_id = ?1")
    .bind(userId)
    .all<{ object_key: string }>();
  if (!rows.results.length) return;
  if (!bucket) throw new Error("photos exist but the PHOTOS bucket is not bound");
  await deleteObjects(
    bucket,
    rows.results.map((r) => r.object_key),
  );
}
