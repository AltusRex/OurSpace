/**
 * The user-content Worker: serves profile documents, the media proxy and built-in art on their
 * own origin, so nothing a profile contains can touch the main site's cookies or pages. The main
 * site frames profile documents in a sandboxed iframe and this Worker adds the matching CSP,
 * sandbox and frame-ancestors headers (see src/render.ts).
 *
 * Profile requests carry a short-lived signature from the main site (server/shared/frame.ts),
 * because this origin never sees the session cookie and the testbed is members-only. Media
 * requests carry a signature made at save time (server/shared/media.ts).
 */
import { hasScripts, renderProfileDocument, profileHeaders, type CompiledProfile } from "../../src/index.js";
import type { Layout } from "../../src/model.js";
import { stealableBoxes, taglessBox } from "../../src/steal.js";
import { STOCK_HTML } from "../../playground/stock.js";
import { ConfigError, deriveKeys } from "../shared/crypto.js";
import { nowSeconds, type D1Database } from "../shared/d1.js";
import { verifyFrame } from "../shared/frame.js";
import { escapeHtml } from "../shared/html.js";
import { MEDIA_KINDS, mediaTypeOk, verifyMediaPath } from "../shared/media.js";
import { loadProfileData, type ProfileOwner } from "../shared/profile-data.js";
import { STICKERS } from "../shared/stickers.js";
import { allowedFrameOrigins, loadSettings } from "../shared/settings.js";
import { PHOTO_PATH, type R2Bucket } from "../shared/r2.js";
import { AUDIO_PATH, audioRange } from "../shared/audio.js";

export interface ContentEnv {
  DB: D1Database;
  AUTH_SECRET: string;
  /** Origin of the main site, the only page allowed to frame profiles. */
  SITE_ORIGIN: string;
  /** Static files: the Lua script runtime at /rt/lua-runtime.js (built by scripts/build-runtime.mjs). */
  ASSETS?: { fetch(req: Request): Promise<Response> };
  /** The ourspace-photos R2 bucket (members' uploaded photos). */
  PHOTOS?: R2Bucket;
}

/** Where profile scripts' runtime is served. The CSP of scripted profiles names exactly this path. */
const RUNTIME_PATH = "/rt/lua-runtime.js";

interface ProfileRow extends ProfileOwner {
  compiled_json: string | null;
  layout_json: string | null;
}

const BASE_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-site",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
};
/** Pictures, songs and art that profile frames load. A profile frame without embeds is sandboxed
 * without allow-same-origin, so its origin is opaque, and the browser refuses a "same-site"
 * resource to an opaque origin (ERR_BLOCKED_BY_RESPONSE.NotSameSite, checked in Chromium): every
 * uploaded photo, sticker and proxied picture showed as broken there. These files are public by
 * their unguessable or signed address anyway, so any page may embed them. Pages and errors keep
 * "same-site". */
const EMBEDDABLE = { "Cross-Origin-Resource-Policy": "cross-origin" };
/** Media and art are never documents: no scripts, no framing, sandboxed if opened directly. */
const MEDIA_HEADERS = { ...BASE_HEADERS, ...EMBEDDABLE, "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox; frame-ancestors 'none'" };
/** Uploaded songs: the browser's own player must be able to load the file when a member opens
 * it directly ("Open audio"). A sandboxed document has an opaque origin, so its player can't
 * load the song (checked in Chromium), and without media-src neither can it. An audio/mpeg
 * response with nosniff is never parsed as a page, and script-src still falls back to 'none'. */
const AUDIO_HEADERS = { ...BASE_HEADERS, ...EMBEDDABLE, "Content-Security-Policy": "default-src 'none'; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'" };

function plain(status: number, text: string): Response {
  return new Response(text, {
    status,
    headers: { ...BASE_HEADERS, "Content-Type": "text/plain; charset=utf-8", "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'", "Cache-Control": "no-store" },
  });
}

export interface ContentDeps {
  fetch: (req: Request) => Promise<Response>;
  cache?: Cache;
  waitUntil?: (p: Promise<unknown>) => void;
}

const defaultDeps = (): ContentDeps => ({
  fetch: (req) => fetch(req),
  cache: typeof caches !== "undefined" ? (caches as unknown as { default: Cache }).default : undefined,
});

export default {
  async fetch(req: Request, env: ContentEnv, ctx?: { waitUntil(p: Promise<unknown>): void }, deps: ContentDeps = defaultDeps()): Promise<Response> {
    try {
      const res = await handle(req, env, { ...deps, waitUntil: ctx ? (p) => ctx.waitUntil(p) : undefined });
      return req.method === "HEAD" ? new Response(null, res) : res;
    } catch (err) {
      console.error(err instanceof ConfigError ? err.message : err);
      return plain(500, "This couldn't be shown right now.");
    }
  },
};

async function handle(req: Request, env: ContentEnv, deps: ContentDeps): Promise<Response> {
  if (req.method !== "GET" && req.method !== "HEAD") return plain(405, "Method not allowed");
  const url = new URL(req.url);
  const path = url.pathname;
  if (path === "/robots.txt") return new Response("User-agent: *\nDisallow: /\n", { headers: { ...BASE_HEADERS, "Content-Type": "text/plain" } });

  const sticker = /^\/s\/([a-z-]{1,32})\.svg$/.exec(path);
  if (sticker) {
    const svg = Object.prototype.hasOwnProperty.call(STICKERS, sticker[1]) ? STICKERS[sticker[1]] : null;
    if (!svg) return plain(404, "Not found");
    return new Response(svg, { headers: { ...MEDIA_HEADERS, "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=86400" } });
  }
  if (path.startsWith("/m/")) return media(req, env, deps);
  const photo = PHOTO_PATH.exec(path);
  if (photo) return photoFile(env, photo[1]);
  const audio = AUDIO_PATH.exec(path);
  if (audio) return audioFile(req, env, audio[1]);
  if (path === RUNTIME_PATH) return runtime(req, env);

  const match = /^\/([a-z0-9_]{3,20})$/.exec(path);
  if (!match) return plain(404, "Not found");
  return profile(req, env, match[1]);
}

/* ---------------------------------------------------------------- profiles */

async function profile(req: Request, env: ContentEnv, username: string): Promise<Response> {
  const url = new URL(req.url);
  const now = nowSeconds();
  const { frame } = await deriveKeys(env.AUTH_SECRET);
  if (!(await verifyFrame(frame, username, url.searchParams.get("e"), url.searchParams.get("s"), now))) {
    return plain(403, "Open this profile from OurSpace.");
  }
  const row = await env.DB.prepare(
    `SELECT u.id, u.username, u.display_name, COALESCE(p.headline, '') AS headline, COALESCE(p.mood, '') AS mood, p.compiled_json, p.layout_json
     FROM users u LEFT JOIN profiles p ON p.user_id = u.id WHERE u.username = ?`,
  )
    .bind(username)
    .first<ProfileRow>();
  if (!row) return plain(404, "Not found");

  const siteOrigin = new URL(env.SITE_ORIGIN).origin;
  const mediaOrigin = url.origin;

  if (!row.compiled_json) {
    return new Response(placeholder(row), {
      headers: {
        ...BASE_HEADERS,
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; frame-ancestors ${siteOrigin}; sandbox`,
        "Cache-Control": "private, no-cache",
      },
    });
  }
  const stored = JSON.parse(row.compiled_json) as CompiledProfile;
  const [data, settings] = await Promise.all([loadProfileData(env.DB, row, siteOrigin, mediaOrigin), loadSettings(env.DB)]);
  // Embed sites an admin switched off: their players render as a note, and the CSP drops them.
  data.embedsOff = settings.embedsOff;
  const compiled: CompiledProfile = { ...stored, frameOrigins: allowedFrameOrigins(stored.frameOrigins ?? [], settings.embedsOff) };
  const script = hasScripts(compiled) && settings.scriptingEnabled ? { runtimeUrl: `${mediaOrigin}${RUNTIME_PATH}`, limits: settings.scriptLimits } : null;
  // `a=1` is the visitor's own "Allow autoplay" setting and `r=0` their "Straighten tilted boxes"
  // one, passed by the main site. They are unsigned on purpose: they only change what this
  // visitor's own browser loads, plays and shows.
  // `t=1` (also unsigned) asks for "Steal this!" links: the main site adds it for visitors when the
  // owner allows stealing. The links only open the main site's confirm page, which checks it all again.
  const viewer = {
    allowAutoplay: url.searchParams.get("a") === "1",
    straightenBoxes: url.searchParams.get("r") === "0",
    ...(url.searchParams.get("t") === "1" ? { stealBase: `${siteOrigin}/u/${row.username}/steal/`, stealIds: stealIdsOf(row.layout_json) } : {}),
  };
  const doc = renderProfileDocument(compiled, data, { mediaOrigin, script, viewer });
  return new Response(doc, {
    headers: { ...profileHeaders(compiled, mediaOrigin, siteOrigin, script), "Cache-Control": "private, no-cache", "Content-Type": "text/html; charset=utf-8" },
  });
}

/** The boxes that get "Steal this!": decided from the saved layout, the same way the steal pages decide. */
function stealIdsOf(layoutJson: string | null): string[] {
  try {
    if (!layoutJson) return [];
    const layout = JSON.parse(layoutJson) as Layout;
    // Boxes too small for the tag (a snowflake, a sticker) are stolen from View source instead.
    return stealableBoxes(layout, STOCK_HTML).filter((b) => !taglessBox(layout, b)).map((b) => b.id);
  } catch {
    return [];
  }
}

/** The script runtime. Loaded by sandboxed (opaque-origin) profile frames and the editor preview. */
async function runtime(req: Request, env: ContentEnv): Promise<Response> {
  if (!env.ASSETS) return plain(404, "Not built. Run npm run build:runtime.");
  const res = await env.ASSETS.fetch(new Request(new URL(RUNTIME_PATH, req.url)));
  if (!res.ok) return plain(404, "Not found");
  return new Response(res.body, {
    headers: {
      ...BASE_HEADERS,
      "Content-Type": "text/javascript; charset=utf-8",
      "Cross-Origin-Resource-Policy": "cross-origin",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
      "Cache-Control": "public, max-age=300",
    },
  });
}

function placeholder(row: ProfileRow): string {
  const name = escapeHtml(row.display_name);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${name}</title>
<style>body{margin:0;font:13px/1.5 Verdana,Arial,sans-serif;background:#e5e5e5;color:#000}
.box{max-width:640px;margin:24px auto;background:#fff;border:1px solid #6699cc}
h1{margin:0;padding:4px 8px;background:#6699cc;color:#fff;font-size:16px}
p{margin:0;padding:12px}</style></head>
<body><div class="box"><h1>${name}</h1><p>${name} hasn't decorated this profile yet.</p></div></body></html>`;
}

/* ---------------------------------------------------------------- photos */

const PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

/**
 * A member's uploaded photo. The address is unguessable (128 random bits) and only handed out on
 * members-only pages. Deleted photos stop working at once: nothing is kept in Cloudflare's cache.
 */
async function photoFile(env: ContentEnv, name: string): Promise<Response> {
  const obj = env.PHOTOS ? await env.PHOTOS.get(`photos/${name}`) : null;
  const type = obj?.httpMetadata?.contentType ?? "";
  if (!obj || !PHOTO_TYPES.has(type)) {
    await obj?.body.cancel().catch(() => {});
    return plain(404, "Not found");
  }
  // The main site may read the pixels (crossorigin="anonymous"), so its profile picture cropper
  // can cut a square out of a member's photo in their browser. No credentials, no other origin.
  return new Response(obj.body, {
    headers: {
      ...MEDIA_HEADERS,
      "Content-Type": type,
      "Content-Length": String(obj.size),
      ETag: obj.etag,
      "Cache-Control": "private, max-age=3600",
      "Access-Control-Allow-Origin": new URL(env.SITE_ORIGIN).origin,
    },
  });
}

async function audioFile(req: Request, env: ContentEnv, name: string): Promise<Response> {
  const key = `audio/${name}`;
  const row = await env.DB.prepare("SELECT bytes FROM audio_tracks WHERE object_key = ? AND ready = 1").bind(key).first<{ bytes: number }>();
  if (!row || !env.PHOTOS) return plain(404, "Not found");
  const range = audioRange(req.headers.get("Range"), row.bytes);
  if (range === false) return new Response(null, { status: 416, headers: { ...AUDIO_HEADERS, "Content-Range": `bytes */${row.bytes}`, "Cache-Control": "no-store" } });
  const obj = await env.PHOTOS.get(key, range ? { range } : undefined);
  if (!obj || obj.httpMetadata?.contentType !== "audio/mpeg") { await obj?.body.cancel().catch(() => {}); return plain(404, "Not found"); }
  const headers = { ...AUDIO_HEADERS, "Content-Type": "audio/mpeg", "Content-Length": String(range ? range.length : row.bytes), "Accept-Ranges": "bytes", "Cache-Control": "no-store", ...(range ? { "Content-Range": `bytes ${range.offset}-${range.offset + range.length - 1}/${row.bytes}` } : {}) };
  return new Response(obj.body, { status: range ? 206 : 200, headers });
}

/* ---------------------------------------------------------------- media proxy */

async function media(req: Request, env: ContentEnv, deps: ContentDeps): Promise<Response> {
  const { media: key } = await deriveKeys(env.AUTH_SECRET);
  const target = await verifyMediaPath(key, new URL(req.url).pathname);
  if (!target) return plain(404, "Not found");
  const range = req.headers.get("Range");
  // Pictures and fonts are cached by Cloudflare. Songs stream from the source, so seeking works.
  const cacheable = target.kind !== "audio" && !range && deps.cache !== undefined && deps.waitUntil !== undefined;
  const cacheKey = new Request(new URL(req.url).toString(), { method: "GET" });
  if (cacheable) {
    const hit = await deps.cache!.match(cacheKey);
    if (hit) return hit;
  }
  let upstream: Response;
  try {
    upstream = await deps.fetch(
      new Request(target.url, {
        headers: { "User-Agent": "OurSpace-Media/1.0", Accept: "*/*", ...(range && /^bytes=\d*-\d*$/.test(range) ? { Range: range } : {}) },
        redirect: "follow",
        signal: AbortSignal.timeout(15000),
      }),
    );
  } catch {
    return plain(502, "The original file couldn't be fetched.");
  }
  const type = upstream.headers.get("Content-Type");
  const length = Number(upstream.headers.get("Content-Length") ?? "0");
  const limit = MEDIA_KINDS[target.kind].maxBytes;
  if (!(upstream.status === 200 || upstream.status === 206) || !mediaTypeOk(target.kind, type) || length > limit) {
    await upstream.body?.cancel().catch(() => {});
    return plain(upstream.ok ? 415 : 502, "The original file isn't available as that kind of file.");
  }
  const headers: Record<string, string> = {
    ...MEDIA_HEADERS,
    "Content-Type": type!.split(";")[0].trim(),
    "Cache-Control": "public, max-age=86400",
    "Accept-Ranges": upstream.headers.get("Accept-Ranges") === "bytes" ? "bytes" : "none",
  };
  for (const h of ["Content-Length", "Content-Range", "ETag", "Last-Modified"]) {
    const v = upstream.headers.get(h);
    if (v) headers[h] = v;
  }
  const res = new Response(capped(upstream.body, limit), { status: upstream.status, headers });
  if (cacheable && upstream.status === 200 && res.body) {
    const [a, b] = res.body.tee();
    deps.waitUntil!(deps.cache!.put(cacheKey, new Response(b, res)).catch(() => {}));
    return new Response(a, res);
  }
  return res;
}

/** Cuts a stream off at `limit` bytes, for sources that don't send Content-Length. */
function capped(body: ReadableStream<Uint8Array> | null, limit: number): ReadableStream<Uint8Array> | null {
  if (!body) return null;
  let seen = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > limit) controller.error(new Error("file too large"));
        else controller.enqueue(chunk);
      },
    }),
  );
}
