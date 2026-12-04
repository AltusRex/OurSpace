import type { Keys } from "../shared/crypto.js";
import type { D1Database } from "../shared/d1.js";
import type { Html } from "../shared/html.js";
import { htmlResponse, redirect } from "../shared/http.js";
import type { SiteEnv } from "./env.js";
import type { SessionUser } from "./session.js";
import type { StatEvent } from "./stats.js";
import * as views from "./views.js";

export interface Ctx {
  req: Request;
  env: SiteEnv;
  db: D1Database;
  url: URL;
  now: number;
  user: SessionUser | null;
  keys: () => Promise<Keys>;
  /** Counts an event in today's in-house analytics (server/site/stats.ts). */
  track: (event: StatEvent) => void;
  waitUntil?: (task: Promise<unknown>) => void;
}

export const page = (body: Html, status = 200, headers: Record<string, string> = {}) => htmlResponse(body, status, headers);
export const formError = (body: Html, status = 400) => page(body, status);

export function asset(body: string, type: string): Response {
  return new Response(body, { headers: { "Content-Type": type, "Cache-Control": "public, max-age=3600" } });
}

export const notFound = (ctx: Ctx, message = "There's nothing at this address.") => page(views.messagePage(ctx.user, "Not found", message), 404);

export async function requireUser(ctx: Ctx, fn: (u: SessionUser) => Response | Promise<Response>): Promise<Response> {
  if (!ctx.user) return redirect("/login");
  return fn(ctx.user);
}

export async function requireAdmin(ctx: Ctx, fn: (u: SessionUser) => Response | Promise<Response>): Promise<Response> {
  if (!ctx.user) return redirect("/login");
  if (!ctx.user.is_admin) return notFound(ctx);
  return fn(ctx.user);
}

/** Admins and members an admin made inviters. */
export async function requireInviter(ctx: Ctx, fn: (u: SessionUser) => Response | Promise<Response>): Promise<Response> {
  if (!ctx.user) return redirect("/login");
  if (!ctx.user.is_admin && !ctx.user.can_invite) return notFound(ctx);
  return fn(ctx.user);
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
}
