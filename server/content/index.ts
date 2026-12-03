/**
 * The user-content Worker: serves profile documents on their own origin, so nothing a profile
 * contains can touch the main site's cookies or pages. The main site frames these documents in a
 * sandboxed iframe (no scripts, no same-origin) and this Worker adds the matching CSP, sandbox
 * and frame-ancestors headers (see src/render.ts).
 *
 * Requests carry a short-lived signature from the main site (server/shared/frame.ts), because
 * this origin never sees the session cookie and the testbed is members-only.
 */
import { renderProfileDocument, profileHeaders, type CompiledProfile, type ProfileData } from "../../src/index.js";
import { ConfigError, deriveKeys } from "../shared/crypto.js";
import { nowSeconds, type D1Database } from "../shared/d1.js";
import { verifyFrame } from "../shared/frame.js";
import { escapeHtml } from "../shared/html.js";

export interface ContentEnv {
  DB: D1Database;
  AUTH_SECRET: string;
  /** Origin of the main site, the only page allowed to frame profiles. */
  SITE_ORIGIN: string;
}

interface ProfileRow {
  username: string;
  display_name: string;
  headline: string;
  mood: string;
  compiled_json: string | null;
}

const BASE_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-site",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
};

function plain(status: number, text: string): Response {
  return new Response(text, {
    status,
    headers: { ...BASE_HEADERS, "Content-Type": "text/plain; charset=utf-8", "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'", "Cache-Control": "no-store" },
  });
}

export default {
  async fetch(req: Request, env: ContentEnv): Promise<Response> {
    try {
      return await handle(req, env);
    } catch (err) {
      console.error(err instanceof ConfigError ? err.message : err);
      return plain(500, "This profile couldn't be shown right now.");
    }
  },
};

async function handle(req: Request, env: ContentEnv): Promise<Response> {
  if (req.method !== "GET" && req.method !== "HEAD") return plain(405, "Method not allowed");
  const url = new URL(req.url);
  if (url.pathname === "/robots.txt") return new Response("User-agent: *\nDisallow: /\n", { headers: { ...BASE_HEADERS, "Content-Type": "text/plain" } });
  const match = /^\/([a-z0-9_]{3,20})$/.exec(url.pathname);
  if (!match) return plain(404, "Not found");
  const username = match[1];
  const now = nowSeconds();
  const { frame } = await deriveKeys(env.AUTH_SECRET);
  if (!(await verifyFrame(frame, username, url.searchParams.get("e"), url.searchParams.get("s"), now))) {
    return plain(403, "Open this profile from OurSpace.");
  }
  const row = await env.DB.prepare(
    `SELECT u.username, u.display_name, p.headline, p.mood, p.compiled_json
     FROM users u LEFT JOIN profiles p ON p.user_id = u.id WHERE u.username = ?`,
  )
    .bind(username)
    .first<ProfileRow>();
  if (!row) return plain(404, "Not found");

  const siteOrigin = new URL(env.SITE_ORIGIN).origin;
  const mediaOrigin = url.origin; // R2 media gets served from here in stage 2.
  const body = req.method === "HEAD" ? null : undefined;

  if (!row.compiled_json) {
    return new Response(body === null ? null : placeholder(row), {
      headers: {
        ...BASE_HEADERS,
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; frame-ancestors ${siteOrigin}; sandbox`,
        "Cache-Control": "private, max-age=60",
      },
    });
  }
  const compiled = JSON.parse(row.compiled_json) as CompiledProfile;
  const data: ProfileData = { user: { name: row.display_name, headline: row.headline || undefined, mood: row.mood || undefined } };
  const doc = renderProfileDocument(compiled, data, { mediaOrigin });
  return new Response(body === null ? null : doc, {
    headers: { ...profileHeaders(compiled, mediaOrigin, siteOrigin), "Content-Type": "text/html; charset=utf-8" },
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
<body><div class="box"><h1>${name}</h1><p>${name} hasn't decorated this profile yet. Layouts arrive in the next testbed stage.</p></div></body></html>`;
}
