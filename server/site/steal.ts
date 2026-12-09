/**
 * "Steal this!" and "Join this!": a visitor copies a box from someone's profile into their own
 * "My boxes" list in the editor, to place on their profile when they like.
 *
 * The buttons inside the profile are plain links to these pages; everything that matters happens
 * here, on the main site, where the profile can't reach:
 *  - the same checks as viewing the profile (blocks and private profiles), plus the owner's
 *    switches (stealing off for the whole profile, or for one box);
 *  - the copy comes from the owner's saved layout, without hidden boxes, uploaded photos or songs;
 *  - the visitor sees exactly what they're taking (including any script) and presses a button;
 *  - the copy goes through the anti-hustle filter, and only into the visitor's private list.
 *    It reaches their profile when they place it and save, and is compiled again then.
 */
import type { ContainerInstance, Layout } from "../../src/model.js";
import { containerType } from "../../src/containers.js";
import { layoutHasScript } from "../../src/index.js";
import { hostedSpaces, stealableBoxes, stealCopy, type StolenBox } from "../../src/steal.js";
import { snapshotBoxStyles } from "../../playground/css-bridge.js";
import { html, type Html } from "../shared/html.js";
import { readForm, redirect } from "../shared/http.js";
import { hustleCheck } from "../shared/hustle.js";
import { canScript, loadSettings } from "../shared/settings.js";
import { MAX_SAVED_BOX_BYTES, MAX_SAVED_BOXES, plausibleBox } from "./boxes.js";
import { page, type Ctx } from "./context.js";
import { relation } from "./friends.js";
import { boxText } from "./library.js";
import * as privacy from "./privacy.js";
import { loadBlocklist } from "./profile-api.js";
import { blockState } from "./safety.js";
import type { SessionUser } from "./session.js";
import * as views from "./views.js";

interface Owner {
  id: number;
  username: string;
  display_name: string;
  allow_steal: number;
  layout_json: string | null;
}

/** Whether the owner lets visitors steal their boxes (on unless they switched it off). */
export async function allowsSteal(ctx: Ctx, ownerId: number): Promise<boolean> {
  const row = await ctx.db.prepare("SELECT allow_steal FROM profiles WHERE user_id = ?").bind(ownerId).first<{ allow_steal: number }>();
  return row ? !!row.allow_steal : true;
}

const notFound = (me: SessionUser) => page(views.messagePage(me, "Not found", "Nobody here goes by that name."), 404);
const panel = (title: string, body: Html) => html`<section class="panel narrow steal"><h1>${title}</h1><div class="body">${body}</div></section>`;
const back = (o: { username: string; display_name: string }) => html`<a href="/u/${o.username}">&larr; Back to ${o.display_name}'s profile</a>`;

/** The owner and their layout, or the page to show instead (missing, blocked, private, switched off, your own). */
async function load(ctx: Ctx, me: SessionUser, rawName: string): Promise<{ owner: Owner; boxes: ContainerInstance[]; layout: Layout } | Response> {
  const owner = await ctx.db
    .prepare("SELECT u.id, u.username, u.display_name, COALESCE(p.allow_steal, 1) AS allow_steal, p.layout_json FROM users u LEFT JOIN profiles p ON p.user_id = u.id WHERE u.username = ?")
    .bind(rawName.toLowerCase())
    .first<Owner>();
  if (!owner) return notFound(me);
  // Same answer as a missing profile, so a block isn't announced.
  if ((await blockState(ctx.db, me.id, owner.id)) === "blocked-me") return notFound(me);
  if ((await privacy.access(ctx.db, me.id, owner.id)) === "private") return privacy.privatePage(ctx, me, owner);
  if (owner.id === me.id) return page(views.page("Steal this!", me, panel("That's yours already", html`<p>These are your own boxes, so they're already in your <a href="/edit">editor</a>. To stop visitors stealing them, see <a href="/settings#steal">Settings</a>, or switch it off for one box in the editor.</p><p>${back(owner)}</p>`)));
  if (!owner.allow_steal) return page(views.page("Steal this!", me, panel("Hands off!", html`<p>${owner.display_name} keeps their boxes to themselves. Ask them nicely how they made it!</p><p>${back(owner)}</p>`)), 403);
  let layout: Layout | null = null;
  try {
    layout = owner.layout_json ? (JSON.parse(owner.layout_json) as Layout) : null;
  } catch {}
  return { owner, boxes: stealableBoxes(layout), layout: layout ?? ({ containers: [] } as unknown as Layout) };
}

/** The copy, with the styles the owner's CSS gave it carried along where they can be. */
function copyOf(layout: Layout, box: ContainerInstance, owner: string): StolenBox {
  let styled: ContainerInstance | null = null;
  try {
    styled = snapshotBoxStyles(layout, box);
  } catch {}
  return stealCopy(styled ?? box, owner);
}

const countBoxes = (b: ContainerInstance): number => 1 + (b.children ?? []).reduce((n, c) => n + countBoxes(c), 0);
const typeLabel = (b: ContainerInstance) => containerType(b.type)?.label ?? b.type;
const nameOf = (b: ContainerInstance) => (typeof b.title === "string" && b.title.trim() ? b.title.trim().slice(0, 60) : typeLabel(b));
const verb = (join: boolean) => (join ? "Join this!" : "Steal this!");

/** GET /u/:name/steal: every box on the profile that's up for grabs, from the main site. */
export async function listPage(ctx: Ctx, me: SessionUser, name: string): Promise<Response> {
  const hit = await load(ctx, me, name);
  if (hit instanceof Response) return hit;
  const { owner, boxes } = hit;
  const items = boxes.map((b) => {
    const join = hostedSpaces(b).length > 0;
    return html`<li><a class="button small${join ? " join" : ""}" href="/u/${owner.username}/steal/${b.id}">${verb(join)}</a> <b>${nameOf(b)}</b> <span class="muted">(${typeLabel(b)}${layoutHasScript({ containers: [b] }) ? ", with a script" : ""})</span></li>`;
  });
  return page(
    views.page(
      `Steal from ${owner.display_name}`,
      me,
      panel(
        `Steal a box from ${owner.display_name}`,
        html`<p>Like something on ${owner.display_name}'s page? Take a copy for your own profile. It goes into <b>My boxes</b> in your editor, and nothing changes on your profile until you place it there and save.</p>
${items.length ? html`<ul class="steal-list">${items}</ul>` : html`<p class="muted">There's nothing to steal here yet.</p>`}
<p>${back(owner)}</p>`,
      ),
    ),
  );
}

/** GET /u/:name/steal/:box: what you'd be taking, and the button that takes it. */
export async function confirmPage(ctx: Ctx, me: SessionUser, name: string, boxId: string, message?: Html, status = 200): Promise<Response> {
  const hit = await load(ctx, me, name);
  if (hit instanceof Response) return hit;
  const { owner, boxes, layout } = hit;
  const box = boxes.find((b) => b.id === boxId);
  if (!box) return page(views.page("Steal this!", me, panel("Not up for grabs", html`<p>That box isn't on ${owner.display_name}'s profile, or they'd rather keep it.</p><p>${back(owner)}</p>`)), 404);
  const copy = copyOf(layout, box, owner.username);
  const join = copy.mode === "join";
  const scripts: string[] = [];
  const walk = (b: ContainerInstance) => {
    if (typeof b.script === "string" && b.script.trim()) scripts.push(b.script);
    (b.children ?? []).forEach(walk);
  };
  walk(copy.box);
  const n = countBoxes(copy.box);
  const friends = join ? await relation(ctx.db, me.id, owner.id) : null;
  return page(
    views.page(
      verb(join),
      me,
      panel(
        `${verb(join)} ${nameOf(box)}`,
        html`${message ?? ""}<p>${join
          ? html`This box runs a shared space on ${owner.display_name}'s profile (${copy.joins.join(", ")}). <b>Join this!</b> gives you the member version: the same box, playing on ${owner.display_name}'s space from your profile.`
          : html`Take a copy of ${owner.display_name}'s <b>${nameOf(box)}</b> (${typeLabel(box)}${n > 1 ? `, with ${n - 1} ${n === 2 ? "box" : "boxes"} inside` : ""}) for your own profile.`}</p>
<ul class="steal-facts">
<li>It goes into <b>My boxes</b> in your editor. Nothing changes on your profile until you place it there and save.</li>
<li>It's checked again when you save, just like boxes you make yourself.</li>
${copy.droppedUploads ? html`<li>Photos or songs ${owner.display_name} uploaded stay with them, so they're left out. Add your own in the editor.</li>` : ""}
${join && friends !== "friends" ? html`<li><b>You need to be friends with ${owner.display_name}</b> for the shared part to work.</li>` : ""}
${scripts.length ? html`<li>It has a script. Here's what it does, so you know what you're taking:</li>` : ""}
</ul>
${scripts.map((s) => html`<pre class="steal-script">${s}</pre>`)}
<form method="post" action="/u/${owner.username}/steal/${box.id}"><button type="submit">${verb(join)}</button></form>
<p>${back(owner)}</p>`,
      ),
    ),
    status,
  );
}

/** POST /u/:name/steal/:box: puts the copy in the visitor's My boxes. */
export async function stealPost(ctx: Ctx, me: SessionUser, name: string, boxId: string): Promise<Response> {
  await readForm(ctx.req);
  const hit = await load(ctx, me, name);
  if (hit instanceof Response) return hit;
  const { owner, boxes, layout } = hit;
  const box = boxes.find((b) => b.id === boxId);
  if (!box) return confirmPage(ctx, me, name, boxId);
  const fail = (msg: string, status = 400) => confirmPage(ctx, me, name, boxId, html`<p class="error" role="alert">${msg}</p>`, status);
  const copy = copyOf(layout, box, owner.username);
  if (!plausibleBox(copy.box)) return fail("That box can't be copied into the editor.");
  const boxJson = JSON.stringify(copy.box);
  if (boxJson.length > MAX_SAVED_BOX_BYTES) return fail(`That box is too big to keep in My boxes (the limit is ${MAX_SAVED_BOX_BYTES / 1024} KB).`, 413);
  const why = hustleCheck(boxText(copy.box), await loadBlocklist(ctx.db));
  if (why) return fail(`Something in this box ${why}. OurSpace is hustle-free, so it can't be copied.`);
  if (layoutHasScript({ containers: [copy.box] }) && !(await canScript(ctx.db, me, await loadSettings(ctx.db)))) {
    return fail("This box has a script, and scripts aren't unlocked for you yet. Make a few more friends and come back!", 403);
  }
  const count = await ctx.db.prepare("SELECT COUNT(*) AS n FROM saved_boxes WHERE user_id = ?").bind(me.id).first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_SAVED_BOXES) return fail(`You can keep up to ${MAX_SAVED_BOXES} boxes in My boxes. Delete one in the editor first.`, 409);
  const label = `${nameOf(box)} (from ${owner.display_name})`.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 60);
  await ctx.db.prepare("INSERT INTO saved_boxes (user_id, name, box_json, created_at) VALUES (?, ?, ?, ?)").bind(me.id, label, boxJson, ctx.now).run();
  ctx.track(copy.mode === "join" ? "box-joined" : "box-stolen");
  return page(
    views.page(
      "Got it!",
      me,
      panel(
        copy.mode === "join" ? "Joined!" : "Stolen!",
        html`<p class="ok" role="status">“${label}” is in <b>My boxes</b> in your editor.</p>
<p>Open the editor and pick it from <b>My boxes</b> to place it on your profile. Nothing changes on your profile until you save.</p>
<p><a class="button" href="/edit">Open the editor</a> ${back(owner)}</p>`,
      ),
    ),
  );
}

/** Settings: the owner's switch for the whole profile. */
export async function settingsPost(ctx: Ctx, me: SessionUser): Promise<Response> {
  const form = await readForm(ctx.req);
  const on = form?.get("allow_steal") === "on" ? 1 : 0;
  await ctx.db
    .prepare("INSERT INTO profiles (user_id, allow_steal, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(user_id) DO UPDATE SET allow_steal = ?2")
    .bind(me.id, on, ctx.now)
    .run();
  ctx.track(on ? "steal-on" : "steal-off");
  return redirect("/settings?saved=steal#steal");
}
