import { audioUrl, cleanMp3, MAX_AUDIO_BYTES } from "../shared/audio.js";
import { randomBytes, toB64url } from "../shared/crypto.js";
import { html } from "../shared/html.js";
import { redirect } from "../shared/http.js";
import { deleteObjects, type R2Bucket } from "../shared/r2.js";
import type { D1Database } from "../shared/d1.js";
import { page, type Ctx } from "./context.js";
import type { SessionUser } from "./session.js";
import { page as layout } from "./views.js";
import { cleanText } from "./social.js";
import { hustleCheck } from "../shared/hustle.js";
import { loadBlocklist } from "./profile-api.js";
import { loadSettings } from "../shared/settings.js";

export const MAX_TRACKS = 5;
export const TOTAL_AUDIO_BUDGET = 512 * 1024 * 1024;
export interface AudioUsage { bytes: number; readyBytes: number; tracks: number; pending: number }
export async function audioUsage(db: D1Database): Promise<AudioUsage> {
  return (await db.prepare("SELECT COALESCE(SUM(bytes),0) AS bytes, COALESCE(SUM(CASE WHEN ready=1 THEN bytes ELSE 0 END),0) AS readyBytes, COUNT(*) AS tracks, COALESCE(SUM(CASE WHEN ready=0 THEN 1 ELSE 0 END),0) AS pending FROM audio_tracks").first<AudioUsage>()) ?? { bytes: 0, readyBytes: 0, tracks: 0, pending: 0 };
}
interface Track { id: number; title: string; object_key: string; bytes: number; ready?: number }
export async function ownTracks(db: D1Database, userId: number): Promise<Track[]> {
  return (await db.prepare("SELECT id, title, object_key, bytes FROM audio_tracks WHERE user_id = ? AND ready = 1 ORDER BY id DESC").bind(userId).all<Track>()).results;
}
export async function audioPage(ctx: Ctx, u: SessionUser, error?: string, status = 200): Promise<Response> {
  const [result, settings] = await Promise.all([ctx.db.prepare("SELECT id, title, object_key, bytes, ready FROM audio_tracks WHERE user_id = ? ORDER BY id DESC").bind(u.id).all<Track>(), loadSettings(ctx.db)]);
  const tracks = result.results, limits = settings.audio;
  return page(layout("Music", u, html`<section class="panel narrow"><h1>Music</h1><div class="body">
    <p>Songs you upload here can go in a Music player box: <a href="/edit">Design my profile</a> · <a href="/settings/profile">Profile details</a></p>
    ${error ? html`<p class="error" role="alert">${error}</p>` : ""}
    ${ctx.url.searchParams.has("saved") && !error ? html`<p class="ok" role="status">Your audio library is updated.</p>` : ""}
    <p>Upload MP3 tracks you made or have permission to share. Pick them in a Music player box. Up to ${limits.maxTracks} tracks, ${limits.maxMiB} MiB each; common ID3 tags are removed. Audio links can be shared by anyone who has the address.</p>
    ${ctx.env.PHOTOS && limits.enabled ? html`<form method="post" action="/audio/upload" enctype="multipart/form-data"><label for="audio-title">Track label</label><input name="title" id="audio-title" maxlength="120" required><label for="audio-file">MP3 file</label><input type="file" id="audio-file" name="file" accept="audio/mpeg,.mp3" required><label class="check"><input type="checkbox" name="rights" required> I have permission to share this recording.</label><button type="submit">Upload track</button></form>` : html`<p>New uploads are currently disabled. Existing tracks can still be played or removed.</p>`}
    <h2>Your tracks (${tracks.length}/${limits.maxTracks})</h2>${tracks.length ? html`<ul>${tracks.map(t => html`<li><b>${t.title}</b> (${Math.round(t.bytes / 1024)} KB) ${t.ready ? html`<a href="${audioUrl(ctx.env.CONTENT_ORIGIN, t.object_key)}">Open audio</a>` : html`<span class="hint">Upload pending or interrupted</span>`}<form method="post" action="/audio/${t.id}/delete"><p class="hint">Deleting removes the audio from any profile that uses it.</p><button type="submit" class="secondary">Delete track</button></form></li>`)}</ul>` : html`<p>No tracks uploaded yet.</p>`}
    </div></section>`), status);
}

/** Bound the actual request body, not only a client-supplied Content-Length. */
async function audioForm(req: Request, maxBytes: number): Promise<FormData | null | "too-large"> {
  const type = req.headers.get("Content-Type") ?? "";
  const limit = Math.min(maxBytes, MAX_AUDIO_BYTES) + 16 * 1024;
  if (Number(req.headers.get("Content-Length")) > limit) return "too-large";
  if (!type.toLowerCase().startsWith("multipart/form-data;") || !req.body) return null;
  const reader = req.body.getReader(); const chunks: Uint8Array<ArrayBuffer>[] = []; let size = 0;
  try {
    while (true) { const { done, value } = await reader.read(); if (done) break; size += value.byteLength; if (size > limit) { await reader.cancel(); return "too-large"; } chunks.push(new Uint8Array(value)); }
    return await new Response(new Blob(chunks), { headers: { "Content-Type": type } }).formData();
  } catch { return null; }
}
export async function uploadAudio(ctx: Ctx, u: SessionUser): Promise<Response> {
  const bucket = ctx.env.PHOTOS;
  const fail = (error: string, status = 400) => audioPage(ctx, u, error, status);
  const initial = (await loadSettings(ctx.db, true)).audio;
  if (!bucket || !initial.enabled) return fail("Audio uploads aren't enabled right now.", 503);
  const form = await audioForm(ctx.req, initial.maxBytes);
  if (form === "too-large") return fail(`The MP3 is bigger than ${initial.maxMiB} MiB.`, 413);
  const f = form?.get("file"), rawTitle = form?.get("title");
  if (!form || typeof f !== "object" || !f || typeof rawTitle !== "string" || form.get("rights") !== "on") return fail("Choose an MP3, give it a label, and confirm you can share it.");
  const title = cleanText(rawTitle, 121).replace(/\s+/g, " ");
  if (!title || title.length > 120) return fail("Choose a label of 1 to 120 characters.");
  if (hustleCheck(title, await loadBlocklist(ctx.db))) return fail("That label is not allowed by the hustle-free rules.");
  if (f.size > initial.maxBytes) return fail(`The MP3 is bigger than ${initial.maxMiB} MiB.`, 413);
  const bytes = cleanMp3(new Uint8Array(await f.arrayBuffer()));
  if (!bytes) return fail("This isn't a supported MP3, or it is damaged.", 415);
  // Re-read after receiving and validating the file, so changes made during upload take effect.
  const limits = (await loadSettings(ctx.db, true)).audio;
  if (!limits.enabled) return fail("Audio uploads aren't enabled right now.", 503);
  if (f.size > limits.maxBytes) return fail(`The MP3 is bigger than ${limits.maxMiB} MiB.`, 413);
  const key = `audio/${toB64url(randomBytes(16))}.mp3`;
  // Atomic reservation makes concurrent uploads respect both member and testbed quotas.
  const reservation = await ctx.db.prepare(`INSERT INTO audio_tracks(user_id, object_key, title, bytes, created_at)
    SELECT ?1, ?2, ?3, ?4, ?5 WHERE (SELECT COUNT(*) FROM audio_tracks WHERE user_id = ?1) < ?6
    AND (SELECT COALESCE(SUM(bytes),0) FROM audio_tracks) + ?4 <= ?7`).bind(u.id, key, title, bytes.byteLength, ctx.now, limits.maxTracks, limits.budgetBytes).run();
  if (!reservation.meta.changes) return fail("Your library or the testbed audio storage is full.", 409);
  try {
    await bucket.put(key, bytes, { httpMetadata: { contentType: "audio/mpeg" } });
    const ready = await ctx.db.prepare("UPDATE audio_tracks SET ready = 1 WHERE object_key = ? AND user_id = ?").bind(key, u.id).run();
    if (!ready.meta.changes) throw new Error("Upload reservation disappeared");
  } catch {
    // Keep a failed reservation if object cleanup itself fails, so it remains discoverable.
    try { await bucket.delete(key); await ctx.db.prepare("DELETE FROM audio_tracks WHERE object_key = ? AND user_id = ?").bind(key, u.id).run(); } catch {}
    return fail("The audio couldn't be stored. Try again.", 503);
  }
  ctx.track("audio-upload");
  return redirect("/audio?saved=1");
}
export async function deleteAudio(ctx: Ctx, u: SessionUser, id: number): Promise<Response> {
  const track = await ctx.db.prepare("SELECT object_key FROM audio_tracks WHERE id = ? AND user_id = ?").bind(id, u.id).first<{object_key: string}>();
  if (!track) return audioPage(ctx, u, "That track isn't yours or no longer exists.", 404);
  if (!ctx.env.PHOTOS) return audioPage(ctx, u, "Audio storage is unavailable.", 503);
  await ctx.env.PHOTOS.delete(track.object_key);
  await ctx.db.prepare("DELETE FROM audio_tracks WHERE id = ? AND user_id = ?").bind(id, u.id).run();
  return redirect("/audio?saved=1");
}
export async function deleteAllAudio(db: D1Database, bucket: R2Bucket | undefined, userId: number): Promise<void> {
  const keys = (await db.prepare("SELECT object_key FROM audio_tracks WHERE user_id = ?").bind(userId).all<{object_key: string}>()).results.map(r => r.object_key);
  if (keys.length && !bucket) throw new Error("Audio storage unavailable");
  if (bucket) await deleteObjects(bucket, keys);
}
