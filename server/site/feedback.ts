/**
 * The Feedback page. Members file bugs and ideas here; .github/workflows/testbed-report.yml
 * copies new ones into GitHub issues on the public repo, without the member's name, so the
 * project (and Claude) can work on them. The page says so before anyone writes anything.
 */
import { feedbackIssue } from "../../scripts/testbed-report-lib.mjs";
import { deliverIssue } from "../shared/feedback-delivery.mjs";
import { html } from "../shared/html.js";
import { readForm, redirect } from "../shared/http.js";
import { page, type Ctx } from "./context.js";
import type { SessionUser } from "./session.js";
import { cleanText, when } from "./social.js";
import { routeLabel } from "./stats.js";
import { page as layout } from "./views.js";

export const MAX_FEEDBACK = 2000;
export const FEEDBACK_PER_HOUR = 10;
const KINDS = { bug: "Something's broken", idea: "An idea or wish", other: "Something else" } as const;
type Kind = keyof typeof KINDS;

/** The page the member came from, as a route pattern (/u/:name, never a username). */
export function fromReferer(ctx: Ctx): string {
  try {
    const ref = new URL(ctx.req.headers.get("Referer") ?? "");
    if (ref.origin !== ctx.url.origin) return "";
    return routeLabel(ref.pathname) ?? "";
  } catch {
    return "";
  }
}

const cleanPage = (s: string) => (/^\/[A-Za-z0-9/:_-]{0,60}$/.test(s) ? routeLabel(s) ?? "" : "");

export async function feedbackPage(ctx: Ctx, u: SessionUser, from: string, opts: { error?: string; draft?: string; kind?: Kind; sent?: boolean } = {}, status = 200): Promise<Response> {
  const mine = await ctx.db
    .prepare("SELECT kind, body, created_at, issue_url FROM feedback WHERE user_id = ? ORDER BY id DESC LIMIT 10")
    .bind(u.id)
    .all<{ kind: Kind; body: string; created_at: number; issue_url: string | null }>();
  const kind = opts.kind ?? "bug";
  return page(
    layout(
      "Feedback",
      u,
      html`<section class="panel narrow"><h1>Send feedback</h1><div class="body">
${opts.sent ? html`<p class="ok" role="status">Thanks! Your feedback is saved and will be posted to GitHub.</p>` : ""}
${opts.error ? html`<p class="error" role="alert">${opts.error}</p>` : ""}
<p>Tell us what broke, what confused you, or what you wish OurSpace did.</p>
<p class="hint">Heads up: feedback becomes a public issue on the project's GitHub page so it can be worked on. Your username isn't included, but don't put anything private in it.</p>
<form method="post" action="/feedback">
<fieldset class="choices"><legend>What kind?</legend>${(Object.keys(KINDS) as Kind[]).map(
        (k) => html`<label><input type="radio" name="kind" value="${k}"${k === kind ? html` checked` : ""}> ${KINDS[k]}</label>`,
      )}</fieldset>
<label for="body">What happened, or what's the idea?</label>
<textarea id="body" name="body" rows="6" maxlength="${MAX_FEEDBACK}" required>${opts.draft ?? ""}</textarea>
<input type="hidden" name="page" value="${from}">
${from ? html`<p class="hint">Sent from: <code>${from}</code></p>` : ""}
<button type="submit">Send feedback</button>
</form></div></section>
${
  mine.results.length
    ? html`<section class="panel"><h1>What you've sent</h1><div class="body"><ul class="people">${mine.results.map(
        (f) => html`<li class="person"><b>${KINDS[f.kind] ?? f.kind}</b> <span class="muted">${when(f.created_at)}</span>${
          f.issue_url?.startsWith("https://github.com/") ? html` <a href="${f.issue_url}" rel="noopener noreferrer" target="_blank">On GitHub</a>` : html` <span class="muted">(waiting to be posted)</span>`
        }<span class="text" style="flex-basis:100%">${f.body.length > 200 ? f.body.slice(0, 200) + "…" : f.body}</span></li>`,
      )}</ul></div></section>`
    : ""
}`,
    ),
    status,
  );
}

export async function feedbackPost(ctx: Ctx, u: SessionUser): Promise<Response> {
  const form = await readForm(ctx.req);
  const from = cleanPage(form?.get("page") ?? "");
  const kindRaw = form?.get("kind") ?? "";
  const kind: Kind = kindRaw in KINDS ? (kindRaw as Kind) : "other";
  const body = cleanText(form?.get("body") ?? "", MAX_FEEDBACK);
  if (!body) return feedbackPage(ctx, u, from, { error: "Write something first.", kind }, 400);
  const recent = await ctx.db.prepare("SELECT COUNT(*) AS n FROM feedback WHERE user_id = ? AND created_at > ?").bind(u.id, ctx.now - 3600).first<{ n: number }>();
  if ((recent?.n ?? 0) >= FEEDBACK_PER_HOUR) return feedbackPage(ctx, u, from, { error: "That's a lot of feedback for one hour. Thank you! Try again a bit later.", draft: body, kind }, 429);
  const key = crypto.randomUUID().replace(/-/g, "");
  const saved = await ctx.db.prepare("INSERT INTO feedback (user_id, kind, body, page, created_at, export_key) VALUES (?, ?, ?, ?, ?, ?)").bind(u.id, kind, body, from, ctx.now, key).run();
  if (ctx.env.GITHUB_FEEDBACK_TOKEN) {
    const delivery = pushFeedback(ctx, saved.meta.last_row_id, key).catch(() => { console.warn("Feedback delivery deferred to recovery workflow"); });
    if (ctx.waitUntil) ctx.waitUntil(delivery); else await delivery;
  }
  ctx.track("feedback");
  return redirect("/feedback?sent=1");
}

/** Claim before sending so the scheduled recovery job cannot race the live Worker. */
async function pushFeedback(ctx: Ctx, id: number, key: string): Promise<void> {
  const row = await ctx.db.prepare("UPDATE feedback SET export_claimed_at = ? WHERE id = ? AND export_key = ? AND exported_at IS NULL AND export_claimed_at IS NULL RETURNING kind, body, page, created_at, export_key")
    .bind(ctx.now,id,key).first<{kind:string;body:string;page:string;created_at:number;export_key:string}>();
  if (!row) return;
  const url = await deliverIssue({...row,retry:false},feedbackIssue(row),ctx.env.GITHUB_FEEDBACK_TOKEN!,ctx.env.FETCH ?? ((url,init)=>fetch(url,init)));
  await ctx.db.prepare("UPDATE feedback SET exported_at = ?, issue_url = ? WHERE id = ? AND export_key = ? AND exported_at IS NULL").bind(ctx.now,url,id,key).run();
}
