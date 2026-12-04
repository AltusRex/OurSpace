/** Request and response helpers for the main site Worker. */
import type { Html } from "./html.js";

export const SESSION_COOKIE = "__Host-ourspace_session";
export const MAX_FORM_BYTES = 16 * 1024;

export function siteSecurityHeaders(contentOrigin: string): Record<string, string> {
  return {
    "Content-Security-Policy": [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      // Photos and profile pictures are served by the content origin.
      `img-src 'self' ${contentOrigin}`,
      `frame-src ${contentOrigin}`,
      "connect-src 'self'",
      "form-action 'self'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
    ].join("; "),
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
  };
}

/**
 * The editor page needs more than the rest of the site: its preview frame is an `srcdoc`
 * document (it inherits this policy), so inline styles, and pictures and songs from the web
 * addresses the author typed, must be allowed. Scripts are still only our own bundle.
 */
export function editorCsp(contentOrigin: string, embedOrigins: string[]): string {
  return [
    "default-src 'none'",
    // The script preview (a sandboxed srcdoc frame, which inherits this policy) loads the Lua
    // runtime from the content origin and starts it in a blob: worker.
    `script-src 'self' ${contentOrigin}/rt/lua-runtime.js`,
    "worker-src blob:",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' https: data:",
    "media-src https: data:",
    "font-src https: data:",
    `frame-src ${[contentOrigin, ...embedOrigins].join(" ")}`,
    "connect-src 'self'",
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export function htmlResponse(body: Html, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body.value, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}

export function redirect(location: string, headers: Record<string, string> = {}): Response {
  return new Response(null, { status: 303, headers: { Location: location, "Cache-Control": "no-store", ...headers } });
}

export function getCookie(req: Request, name: string): string | null {
  const header = req.headers.get("Cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

export function sessionCookie(token: string, maxAgeSeconds: number): string {
  return `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Lax`;
}

export const clearSessionCookie = (): string => `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;

/**
 * Cross-site request forgery guard for every POST: the browser must say the form came from this
 * origin. Backs up the SameSite=Lax session cookie.
 */
export function isSameOrigin(req: Request): boolean {
  const origin = req.headers.get("Origin");
  if (origin !== null) return origin === new URL(req.url).origin;
  return req.headers.get("Sec-Fetch-Site") === "same-origin";
}

/** Reads a urlencoded form body, refusing other types and anything over MAX_FORM_BYTES. */
export async function readForm(req: Request): Promise<URLSearchParams | null> {
  const type = req.headers.get("Content-Type") ?? "";
  if (!type.toLowerCase().startsWith("application/x-www-form-urlencoded")) return null;
  const declared = Number(req.headers.get("Content-Length") ?? "0");
  if (declared > MAX_FORM_BYTES) return null;
  const text = await req.text();
  if (text.length > MAX_FORM_BYTES) return null;
  return new URLSearchParams(text);
}

export const clientIp = (req: Request): string => req.headers.get("CF-Connecting-IP") ?? "unknown";
