/**
 * "My boxes" for the live editor: boxes a member saved to add again later. They're private to
 * the member and stored as the editor sent them. Nothing here is rendered: a saved box only
 * reaches a profile by being added to a layout, which compiles it like any other box.
 */
import { CONTAINER_TYPE_NAMES, layoutHasScript } from "../../src/index.js";
import type { ContainerInstance } from "../../src/model.js";
import { canScript, loadSettings } from "../shared/settings.js";
import { json, type Ctx } from "./context.js";
import { readForm, redirect } from "../shared/http.js";
import type { SessionUser } from "./session.js";

export const MAX_SAVED_BOXES = 50;
export const MAX_SAVED_BOX_BYTES = 64 * 1024;
const SAFE_ID = /^[a-z][a-z0-9-]{0,31}$/;

/** A box tree the editor could have made: known types, safe names, not too deep or too big. */
export function plausibleBox(b: unknown, depth = 0): b is ContainerInstance {
  if (!b || typeof b !== "object" || Array.isArray(b) || depth > 3) return false;
  const c = b as ContainerInstance;
  if (typeof c.id !== "string" || !SAFE_ID.test(c.id) || !CONTAINER_TYPE_NAMES.has(c.type)) return false;
  if (c.script !== undefined && typeof c.script !== "string") return false;
  if (c.children !== undefined && (!Array.isArray(c.children) || c.children.length > 40 || !c.children.every((ch) => plausibleBox(ch, depth + 1)))) return false;
  return true;
}

export async function list(ctx: Ctx, me: SessionUser): Promise<Response> {
  const rows = await ctx.db
    .prepare("SELECT id, name, box_json FROM saved_boxes WHERE user_id = ? ORDER BY id LIMIT ?")
    .bind(me.id, MAX_SAVED_BOXES)
    .all<{ id: number; name: string; box_json: string }>();
  const boxes = rows.results.flatMap((r) => {
    try {
      return [{ id: String(r.id), name: r.name, box: JSON.parse(r.box_json) }];
    } catch {
      return [];
    }
  });
  return json({ boxes });
}

export async function save(ctx: Ctx, me: SessionUser): Promise<Response> {
  if (!(ctx.req.headers.get("Content-Type") ?? "").toLowerCase().startsWith("application/json")) return json({ error: "Expected JSON." }, 415);
  const text = await ctx.req.text();
  if (text.length > MAX_SAVED_BOX_BYTES + 1024) return json({ error: `That box is too big to save (the limit is ${MAX_SAVED_BOX_BYTES / 1024} KB).` }, 413);
  let body: { name?: unknown; box?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return json({ error: "That wasn't valid JSON." }, 400);
  }
  const name = typeof body?.name === "string" ? body.name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 60) : "";
  if (!name) return json({ error: "Give the box a name." }, 400);
  if (!plausibleBox(body.box)) return json({ error: "That isn't a box the editor can add." }, 400);
  const boxJson = JSON.stringify(body.box);
  if (boxJson.length > MAX_SAVED_BOX_BYTES) return json({ error: `That box is too big to save (the limit is ${MAX_SAVED_BOX_BYTES / 1024} KB).` }, 413);
  if (layoutHasScript({ containers: [body.box] }) && !(await canScript(ctx.db, me, await loadSettings(ctx.db)))) {
    return json({ error: "This box has a script, and scripts aren't unlocked for you yet." }, 403);
  }
  const count = await ctx.db.prepare("SELECT COUNT(*) AS n FROM saved_boxes WHERE user_id = ?").bind(me.id).first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_SAVED_BOXES) return json({ error: `You can keep up to ${MAX_SAVED_BOXES} boxes. Delete one first.` }, 409);
  const row = await ctx.db
    .prepare("INSERT INTO saved_boxes (user_id, name, box_json, created_at) VALUES (?, ?, ?, ?) RETURNING id")
    .bind(me.id, name, boxJson, ctx.now)
    .first<{ id: number }>();
  ctx.track("box-saved");
  return json({ ok: true, box: { id: String(row?.id), name, box: body.box } });
}

export async function remove(ctx: Ctx, me: SessionUser, id: string): Promise<Response> {
  await ctx.db.prepare("DELETE FROM saved_boxes WHERE id = ? AND user_id = ?").bind(Number(id), me.id).run();
  return json({ ok: true });
}

/** "My boxes" on the box library page: the boxes this member saved from the editor. */
export async function names(ctx: Ctx, me: SessionUser): Promise<{ id: number; name: string }[]> {
  const r = await ctx.db.prepare("SELECT id, name FROM saved_boxes WHERE user_id = ? ORDER BY id LIMIT ?").bind(me.id, MAX_SAVED_BOXES).all<{ id: number; name: string }>();
  return r.results ?? [];
}

/** The plain-form Remove button on the box library page. */
export async function removePost(ctx: Ctx, me: SessionUser, id: string): Promise<Response> {
  await readForm(ctx.req);
  await ctx.db.prepare("DELETE FROM saved_boxes WHERE id = ? AND user_id = ?").bind(Number(id), me.id).run();
  return redirect("/library#my-boxes");
}
