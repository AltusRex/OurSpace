import * as savedBoxes from "./boxes.js";
/**
 * The shared block library: members publish a box they made (with its style, the boxes inside it
 * and its script) so anyone can add a copy to their own profile from the editor or /library.
 *
 * Nothing here is rendered as HTML. A block only reaches a profile by being added to a layout,
 * which the server compiles like any other box when the profile is saved: the sanitizer, the
 * link filter, the media proxy and the script rules all apply again, for the person adding it.
 * Names, descriptions and the text inside a block go through the anti-hustle filter, because
 * the library is public to every member.
 */
import { layoutHasScript } from "../../src/index.js";
import type { ContainerInstance } from "../../src/model.js";
import { html, type Html } from "../shared/html.js";
import { readForm, redirect } from "../shared/http.js";
import { hustleCheck } from "../shared/hustle.js";
import { canScript, loadSettings } from "../shared/settings.js";
import { MAX_SAVED_BOX_BYTES, plausibleBox } from "./boxes.js";
import { json, page, type Ctx } from "./context.js";
import { loadBlocklist } from "./profile-api.js";
import type { SessionUser } from "./session.js";
import { when } from "./social.js";
import { page as layout } from "./views.js";

export const MAX_PUBLISHED = 30;
export const PUBLISH_PER_DAY = 10;
export const MAX_NAME = 60;
export const MAX_DESCRIPTION = 300;

const CONTROL = /[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;
const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(CONTROL, " ").replace(/\s+/g, " ").trim().slice(0, max) : "");

interface BlockRow {
  id: number;
  author_id: number;
  username: string;
  display_name: string;
  name: string;
  description: string;
  box_json: string;
  has_script: number;
  created_at: number;
  uses: number;
}

const SELECT = `SELECT b.id, b.author_id, u.username, u.display_name, b.name, b.description, b.box_json, b.has_script, b.created_at,
  (SELECT COUNT(*) FROM shared_block_uses x WHERE x.block_id = b.id) AS uses
  FROM shared_blocks b JOIN users u ON u.id = b.author_id`;

/** Every bit of text in a box tree: titles, text and HTML settings (tags removed), children. */
export function boxText(box: ContainerInstance): string {
  const out: string[] = [];
  const walk = (b: ContainerInstance) => {
    if (typeof b.title === "string") out.push(b.title);
    for (const v of Object.values(b.props ?? {})) {
      if (typeof v === "string") out.push(v.replace(/<[^>]*>/g, " "));
      else if (Array.isArray(v)) for (const item of v) if (item && typeof item === "object") out.push(...Object.values(item).filter((x): x is string => typeof x === "string"));
    }
    if (typeof b.script === "string") for (const m of b.script.matchAll(/"([^"\n]{0,500})"|'([^'\n]{0,500})'/g)) out.push(m[1] ?? m[2] ?? "");
    for (const ch of b.children ?? []) walk(ch);
  };
  walk(box);
  return out.join("\n");
}

/** Uploaded photos and songs belong to their owner: `media:photo-1` means nothing on someone else's profile. */
const usesOwnUploads = (box: ContainerInstance) => /"media:(photo|audio)-\d+"/.test(JSON.stringify(box));

const toApi = (r: BlockRow, me: SessionUser) => {
  let box: unknown = null;
  try {
    box = JSON.parse(r.box_json);
  } catch {}
  return { id: String(r.id), name: r.name, description: r.description, author: r.display_name, authorUrl: `/u/${r.username}`, script: !!r.has_script, uses: r.uses, mine: r.author_id === me.id, box };
};

async function search(ctx: Ctx, q: string, sort: "new" | "popular", limit = 100): Promise<BlockRow[]> {
  const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  const rows = await ctx.db
    .prepare(
      `${SELECT} WHERE (?1 = '' OR b.name LIKE ?2 ESCAPE '\\' OR b.description LIKE ?2 ESCAPE '\\' OR u.display_name LIKE ?2 ESCAPE '\\')
       ORDER BY ${sort === "popular" ? "uses DESC, b.created_at DESC" : "b.created_at DESC"}, b.id DESC LIMIT ?3`,
    )
    .bind(q, like, limit)
    .all<BlockRow>();
  return rows.results;
}

const readSort = (ctx: Ctx) => (ctx.url.searchParams.get("sort") === "popular" ? "popular" : "new");
const readQuery = (ctx: Ctx) => clean(ctx.url.searchParams.get("q") ?? "", 60);

/* ---------------------------------------------------------------- JSON API (the editor) */

export async function listApi(ctx: Ctx, me: SessionUser): Promise<Response> {
  const rows = await search(ctx, readQuery(ctx), readSort(ctx));
  return json({ blocks: rows.map((r) => toApi(r, me)) });
}

export async function getApi(ctx: Ctx, me: SessionUser, id: number): Promise<Response> {
  const row = await ctx.db.prepare(`${SELECT} WHERE b.id = ?`).bind(id).first<BlockRow>();
  return row ? json({ block: toApi(row, me) }) : json({ error: "That box isn't in the library any more." }, 404);
}

export async function publishApi(ctx: Ctx, me: SessionUser): Promise<Response> {
  if (!(ctx.req.headers.get("Content-Type") ?? "").toLowerCase().startsWith("application/json")) return json({ error: "Expected JSON." }, 415);
  const text = await ctx.req.text();
  if (text.length > MAX_SAVED_BOX_BYTES + 2048) return json({ error: `That box is too big to share (the limit is ${MAX_SAVED_BOX_BYTES / 1024} KB).` }, 413);
  let body: { name?: unknown; description?: unknown; box?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return json({ error: "That wasn't valid JSON." }, 400);
  }
  const name = clean(body?.name, MAX_NAME);
  const description = clean(body?.description, MAX_DESCRIPTION);
  if (!name) return json({ error: "Give the box a name." }, 400);
  if (!plausibleBox(body.box)) return json({ error: "That isn't a box the editor can add." }, 400);
  const box = body.box;
  const boxJson = JSON.stringify(box);
  if (boxJson.length > MAX_SAVED_BOX_BYTES) return json({ error: `That box is too big to share (the limit is ${MAX_SAVED_BOX_BYTES / 1024} KB).` }, 413);
  if (usesOwnUploads(box)) return json({ error: "This box uses photos or songs you uploaded, which only work on your own profile. Swap them for built-in art or a picture link, then share it." }, 400);
  const hasScript = layoutHasScript({ containers: [box] });
  if (hasScript && !(await canScript(ctx.db, me, await loadSettings(ctx.db)))) return json({ error: "This box has a script, and scripts aren't unlocked for you yet." }, 403);
  const blocked = await loadBlocklist(ctx.db);
  for (const [what, value] of [["The name", name], ["The description", description], ["Something in the box", boxText(box)]] as const) {
    const why = hustleCheck(value, blocked);
    if (why) return json({ error: `${what} ${why}. The box library is hustle-free, so it wasn't shared.` }, 400);
  }
  const counts = await ctx.db
    .prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END) AS today FROM shared_blocks WHERE author_id = ?")
    .bind(ctx.now - 86400, me.id)
    .first<{ total: number; today: number | null }>();
  if ((counts?.total ?? 0) >= MAX_PUBLISHED) return json({ error: `You can share up to ${MAX_PUBLISHED} boxes. Take one down first.` }, 409);
  if ((counts?.today ?? 0) >= PUBLISH_PER_DAY) return json({ error: `That's ${PUBLISH_PER_DAY} boxes shared today. Share more tomorrow!` }, 429);
  const row = await ctx.db
    .prepare("INSERT INTO shared_blocks (author_id, name, description, box_json, has_script, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id")
    .bind(me.id, name, description, boxJson, hasScript ? 1 : 0, ctx.now)
    .first<{ id: number }>();
  ctx.track("block-shared");
  return json({ ok: true, id: String(row?.id) });
}

/** Counts a person once per block, whenever they add it. */
export async function useApi(ctx: Ctx, me: SessionUser, id: number): Promise<Response> {
  await ctx.req.text();
  await ctx.db.prepare("INSERT OR IGNORE INTO shared_block_uses (block_id, user_id) SELECT id, ? FROM shared_blocks WHERE id = ? AND author_id <> ?").bind(me.id, id, me.id).run();
  return json({ ok: true });
}

/** The author takes their block down; admins can take any block down. */
async function removeBlock(ctx: Ctx, me: SessionUser, id: number): Promise<boolean> {
  const r = me.is_admin
    ? await ctx.db.prepare("DELETE FROM shared_blocks WHERE id = ?").bind(id).run()
    : await ctx.db.prepare("DELETE FROM shared_blocks WHERE id = ? AND author_id = ?").bind(id, me.id).run();
  return r.meta.changes > 0;
}

export async function removeApi(ctx: Ctx, me: SessionUser, id: number): Promise<Response> {
  await ctx.req.text();
  return (await removeBlock(ctx, me, id)) ? json({ ok: true }) : json({ error: "That box isn't yours to take down." }, 404);
}

/* ---------------------------------------------------------------- the /library page */

const describeBox = (r: BlockRow): string => {
  try {
    const box = JSON.parse(r.box_json) as ContainerInstance;
    let n = 0;
    const walk = (b: ContainerInstance) => {
      n++;
      (b.children ?? []).forEach(walk);
    };
    walk(box);
    return n > 1 ? `${n} boxes` : "1 box";
  } catch {
    return "";
  }
};

function blockList(me: SessionUser, rows: BlockRow[]): Html {
  return html`<ul class="blocks">${rows.map(
    (r) => html`<li class="block"><div class="block-head"><b class="block-name">${r.name}</b>${r.has_script ? html` <span class="tag">Script</span>` : ""}</div>
<p class="block-by">by <a href="/u/${r.username}">${r.display_name}</a> · ${when(r.created_at)} · ${describeBox(r)} · used by ${r.uses === 1 ? "1 person" : `${r.uses} people`}</p>
${r.description ? html`<p class="block-desc">${r.description}</p>` : ""}
<p class="block-actions"><a class="button small" href="/edit?block=${r.id}">Add to my profile</a>${
      r.author_id === me.id || me.is_admin
        ? html` <form method="post" action="/library/${r.id}/delete" class="inline"><button type="submit" class="small secondary">${r.author_id === me.id ? "Take down" : "Remove (admin)"}</button></form>`
        : ""
    }</p></li>`,
  )}</ul>`;
}

export async function libraryPage(ctx: Ctx, me: SessionUser): Promise<Response> {
  const q = readQuery(ctx);
  const sort = readSort(ctx);
  const rows = await search(ctx, q, sort);
  const mine = await savedBoxes.names(ctx, me);
  return page(
    layout(
      "Box library",
      me,
      html`<section class="panel"><h1>Box library</h1><div class="body">
<p>Boxes other members made for everyone to use: games, toys, fancy headers and more. Add one, then make it yours in the editor. To share your own, select a box in the <a href="/edit">editor</a> and use <b>Share in the box library</b>.</p>
<form method="get" action="/library" class="library-search">
<label for="library-q" class="sr-only">Search</label>
<input type="search" id="library-q" name="q" value="${q}" placeholder="Search boxes" maxlength="60">
<select name="sort" aria-label="Sort"><option value="new"${sort === "new" ? html` selected` : ""}>Newest</option><option value="popular"${sort === "popular" ? html` selected` : ""}>Most used</option></select>
<button type="submit" class="small">Search</button>
</form>
${rows.length ? blockList(me, rows) : html`<p class="muted">${q ? "No boxes match that search." : "Nobody has shared a box yet. Be the first!"}</p>`}
<p class="hint">Boxes with a script run on your profile once scripting is unlocked for you. Everything in a box is checked again when you save your profile, just like boxes you make yourself.</p>
</div></section>
<section class="panel" id="my-boxes"><h1>My boxes</h1><div class="body">
${mine.length
  ? html`<p>Boxes you kept with <b>Save to My boxes</b> in the editor. Add them from the editor's Toolbox, under My boxes.</p><ul class="steal-list">${mine.map((b) => html`<li><b>${b.name}</b> <form method="post" action="/library/mine/${b.id}/delete" class="inline"><button type="submit" class="small secondary" data-confirm-text="Remove ${b.name} from My boxes?">Remove</button></form></li>`)}</ul>`
  : html`<p class="muted">Nothing saved yet. In the <a href="/edit">editor</a>, select a box you like and use <b>Save to My boxes</b> to keep it for later.</p>`}
</div></section>`,
    ),
  );
}

export async function deletePost(ctx: Ctx, me: SessionUser, id: number): Promise<Response> {
  await readForm(ctx.req);
  await removeBlock(ctx, me, id);
  return redirect("/library");
}
