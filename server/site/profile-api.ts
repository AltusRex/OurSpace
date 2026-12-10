/**
 * Saving a profile: the browser sends the Layout document, the server compiles it (the single
 * security choke point, src/compile.ts) with the real hooks, and stores both the layout and the
 * compiled result. The content Worker only ever renders the compiled result.
 */
import { compileLayout, type CompiledProfile } from "../../src/compile.js";
import type { Hooks } from "../../src/hooks.js";
import { readLayoutFile } from "../../src/layoutfile.js";
import type { Layout } from "../../src/model.js";
import type { Keys } from "../shared/crypto.js";
import type { D1Database } from "../shared/d1.js";
import { checkLink, DEFAULT_BLOCKED_DOMAINS, hostBlocked } from "../shared/links.js";
import { isProxyableUrl, mediaTypeOk, signMediaUrl } from "../shared/media.js";
import { STICKERS, stickerUrl } from "../shared/stickers.js";
import { PHOTO_PATH, photoUrl } from "../shared/r2.js";
import { AUDIO_PATH, audioUrl } from "../shared/audio.js";

export const MAX_LAYOUT_BYTES = 256 * 1024;
/** Workers allow 50 subrequests per request; keep a few spare. */
export const SUBREQUEST_BUDGET = 45;

export interface SaveDeps {
  db: D1Database;
  keys: Keys;
  contentOrigin: string;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  now: number;
}

export async function loadBlocklist(db: D1Database): Promise<Set<string>> {
  const rows = await db.prepare("SELECT domain FROM link_blocklist").all<{ domain: string }>();
  return new Set([...DEFAULT_BLOCKED_DOMAINS, ...rows.results.map((r) => r.domain.toLowerCase())]);
}

/** `userId` is whose layout this is: `media:photo-<id>` only resolves to their own photos. */
export function makeHooks(deps: SaveDeps, blocked: Set<string>, stats: Map<string, "posted" | "blocked">, userId?: number): Hooks {
  const budget = { left: SUBREQUEST_BUDGET };
  return {
    async rehostAsset(url, kind) {
      if (url.startsWith("media:")) {
        const key = url.slice("media:".length);
        const audio = /^audio-(\d{1,12})$/.exec(key);
        if (audio) {
          if (kind !== "audio" || userId === undefined) return null;
          const row = await deps.db.prepare("SELECT object_key FROM audio_tracks WHERE id = ? AND user_id = ? AND ready = 1").bind(Number(audio[1]), userId).first<{ object_key: string }>();
          return row ? audioUrl(deps.contentOrigin, row.object_key) : null;
        }
        // The member's own uploaded photos, by id.
        const photo = /^photo-(\d{1,12})$/.exec(key);
        if (photo) {
          if (kind !== "image" || userId === undefined) return null;
          const row = await deps.db.prepare("SELECT object_key FROM photos WHERE id = ? AND user_id = ?").bind(Number(photo[1]), userId).first<{ object_key: string }>();
          return row ? photoUrl(deps.contentOrigin, row.object_key) : null;
        }
        // Built-in art.
        return kind === "image" && Object.prototype.hasOwnProperty.call(STICKERS, key) ? stickerUrl(deps.contentOrigin, key) : null;
      }
      if (!isProxyableUrl(url)) return null;
      // A URL copied from My audio is already hosted here. Resolve it exactly as an
      // uploaded reference, rather than fetching the content Worker from the site Worker
      // and wrapping it in a second signed media proxy. Ownership still applies.
      const parsed = new URL(url);
      if (parsed.origin === new URL(deps.contentOrigin).origin && parsed.pathname.startsWith("/a/")) {
        const name = AUDIO_PATH.exec(parsed.pathname)?.[1];
        if (!name || kind !== "audio" || userId === undefined) return null;
        const row = await deps.db.prepare("SELECT object_key FROM audio_tracks WHERE object_key = ? AND user_id = ? AND ready = 1")
          .bind(`audio/${name}`, userId).first<{ object_key: string }>();
        return row ? audioUrl(deps.contentOrigin, row.object_key) : null;
      }
      // The same for a photo address copied from My photos (or a profile-picture crop). The site
      // Worker can't fetch the content Worker on the same workers.dev zone, so this check used to
      // fail with "couldn't be copied". Only the member's own photos resolve.
      if (parsed.origin === new URL(deps.contentOrigin).origin && parsed.pathname.startsWith("/p/")) {
        const name = PHOTO_PATH.exec(parsed.pathname)?.[1];
        if (!name || kind !== "image" || userId === undefined) return null;
        const key = `photos/${name}`;
        const row = await deps.db
          .prepare("SELECT object_key FROM photos WHERE object_key = ?1 AND user_id = ?2 UNION SELECT object_key FROM picture_crops WHERE object_key = ?1 AND user_id = ?2")
          .bind(key, userId).first<{ object_key: string }>();
        return row ? photoUrl(deps.contentOrigin, row.object_key) : null;
      }
      if (budget.left <= 0) return null;
      budget.left--;
      try {
        // Check once at save time that the address really is that kind of file.
        const res = await deps.fetch(url, { method: "GET", headers: { "User-Agent": "OurSpace-Media/1.0", Range: "bytes=0-0" }, signal: AbortSignal.timeout(6000) });
        await res.body?.cancel().catch(() => {});
        if (!(res.ok || res.status === 206) || !mediaTypeOk(kind, res.headers.get("Content-Type"))) return null;
      } catch {
        return null;
      }
      return signMediaUrl(deps.keys.media, deps.contentOrigin, kind, url);
    },
    async checkLink(url) {
      const trace: { host?: string } = {};
      const verdict = await checkLink(url, { blocked, fetch: deps.fetch, budget, trace });
      if (trace.host) stats.set(hostBlocked(trace.host, blocked) ?? trace.host, verdict.ok ? "posted" : "blocked");
      return verdict;
    },
  };
}

export type SaveResult =
  | { ok: true; compiled: CompiledProfile }
  | { ok: false; status: number; error: string };

export async function saveProfile(deps: SaveDeps, userId: number, body: unknown, opts: { maxScriptBytes?: number; maxScripts?: number; embedsOff?: string[] } = {}): Promise<SaveResult> {
  const layoutInput = (body as { layout?: unknown } | null)?.layout;
  const read = readLayoutFile(layoutInput ?? null);
  if (!read.ok || !read.layout) return { ok: false, status: 400, error: read.notes[0] ?? "That isn't a layout." };
  const layout: Layout = read.layout;
  const layoutJson = JSON.stringify(layout);
  if (layoutJson.length > MAX_LAYOUT_BYTES) return { ok: false, status: 413, error: "This layout is bigger than 256 KB. Trim some CSS or boxes." };

  const stats = new Map<string, "posted" | "blocked">();
  const compiled = await compileLayout(layout, { hooks: makeHooks(deps, await loadBlocklist(deps.db), stats, userId), mediaOrigin: new URL(deps.contentOrigin).origin, outbound: (u) => u, maxScriptBytes: opts.maxScriptBytes, maxScripts: opts.maxScripts, embedsOff: opts.embedsOff });

  const day = new Date(deps.now * 1000).toISOString().slice(0, 10);
  const statements = [
    deps.db
      .prepare(
        `INSERT INTO profiles (user_id, layout_json, compiled_json, updated_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(user_id) DO UPDATE SET layout_json = ?2, compiled_json = ?3, updated_at = ?4`,
      )
      .bind(userId, layoutJson, JSON.stringify({ ...compiled, diagnostics: [] }), deps.now),
    ...[...stats].slice(0, 40).map(([domain, action]) =>
      deps.db
        .prepare("INSERT INTO link_stats (day, domain, action, count) VALUES (?, ?, ?, 1) ON CONFLICT(day, domain, action) DO UPDATE SET count = count + 1")
        .bind(day, domain.slice(0, 253), action),
    ),
  ];
  await deps.db.batch(statements);
  return { ok: true, compiled };
}
