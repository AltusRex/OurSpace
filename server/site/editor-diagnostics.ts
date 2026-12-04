import { html } from "../shared/html.js";
import { diagnosticKind, validateDiagnostic, type EditorDiagnostic, type ServerDiagnosticStage } from "../shared/editor-diagnostics.js";
import type { D1Database } from "../shared/d1.js";
import { json, page, type Ctx } from "./context.js";
import { statDay } from "./stats.js";
import { page as layout } from "./views.js";
import type { SessionUser } from "./session.js";

const MAX_BYTES = 1024;
export const DAILY_DIAGNOSTIC_CAP = 1000;
const DAILY_UX_CAP = 5000;
const keepFrom = (now: number) => statDay(now - 6 * 86400);

export async function collectEditorDiagnostic(ctx: Ctx): Promise<Response> {
  if (!ctx.req.headers.get("Content-Type")?.toLowerCase().startsWith("application/json")) return json({ ok: false }, 415);
  const reader = ctx.req.body?.getReader();
  if (!reader) return json({ ok: false }, 400);
  let size = 0, text = "";
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) { await reader.cancel(); return json({ ok: false }, 413); }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } catch { return json({ ok: false }, 400); }
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return json({ ok: false }, 400); }
  const d = validateDiagnostic(parsed);
  if (!d) return json({ ok: false }, 400);
  return await storeDiagnostic(ctx.db, ctx.now, d) ? new Response(null, { status: 204 }) : json({ ok: false }, 429);
}

type StoredDiagnostic = Omit<EditorDiagnostic, "stage"> & { stage: EditorDiagnostic["stage"] | ServerDiagnosticStage };
async function storeDiagnostic(db: D1Database, now: number, d: StoredDiagnostic): Promise<boolean> {
  const day = statDay(now);
  const result = await db.batch([
    db.prepare("DELETE FROM editor_diagnostics WHERE day < ?").bind(keepFrom(now)),
    db.prepare(`INSERT INTO editor_diagnostics (day, build, stage, kind, line, col, status, duration)
      SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
      WHERE (SELECT COALESCE(SUM(count), 0) FROM editor_diagnostics WHERE day = ?1 AND (stage LIKE 'ux-%') = ?9) < ?10
      ON CONFLICT(day, build, stage, kind, line, col, status, duration) DO UPDATE SET count = count + 1`)
      .bind(day, d.build, d.stage, d.kind, d.line, d.col, d.status, d.duration, Number(d.stage.startsWith("ux-")), d.stage.startsWith("ux-") ? DAILY_UX_CAP : DAILY_DIAGNOSTIC_CAP),
  ]);
  return result[1].meta.changes > 0;
}

/** Server-only categories cannot be submitted by browser clients. No raw path or error message. */
export async function recordServerDiagnostic(db: D1Database, now: number, path: string, error: unknown): Promise<void> {
  const stage = path === "/edit" ? "server-editor-load" : path === "/api/profile" ? "server-profile-api" : /^\/api\/boxes(?:\/\d+\/delete)?$/.test(path) ? "server-saved-boxes" : "server-other";
  await storeDiagnostic(db, now, { build: "unknown", stage, kind: diagnosticKind(error), line: 0, col: 0, status: 500, duration: 0 });
}

export async function editorDiagnosticsPage(ctx: Ctx, u: SessionUser): Promise<Response> {
  await ctx.db.prepare("DELETE FROM editor_diagnostics WHERE day < ?").bind(keepFrom(ctx.now)).run();
  const rows = await ctx.db.prepare("SELECT day, build, stage, kind, line, col, status, count FROM editor_diagnostics WHERE stage NOT LIKE 'ux-%' ORDER BY day DESC, count DESC LIMIT 200")
    .all<{ day: string; build: string; stage: string; kind: string; line: number; col: number; status: number; count: number }>();
  const ux = await ctx.db.prepare("SELECT stage, duration, SUM(count) AS count FROM editor_diagnostics WHERE stage LIKE 'ux-%' GROUP BY stage, duration ORDER BY stage, duration").all<{ stage: string; duration: number; count: number }>();
  const total = (stage: string) => ux.results.filter(r => r.stage === stage).reduce((n, r) => n + r.count, 0);
  const flags = ([ ["Editor readiness", "ux-editor-start", "ux-editor-ready"], ["Save completion", "ux-save-start", "ux-save-success"], ["Valid imports", "ux-import-start", "ux-import-valid"], ["Draft restoration", "ux-draft-offered", "ux-draft-restored"], ["HTML visual edit completion", "ux-html-edit-start", "ux-html-edit-applied"] ] as const).map(([label, start, end]) => {
    const a = total(start), b = total(end);
    return { label, a, b, note: a < 10 ? "Too little data" : b > a ? "Incomplete telemetry" : start === "ux-draft-offered" ? "Optional choice; not a failure" : b / a < .9 ? "Investigate friction (<90% completion)" : "No completion flag" };
  });
  const slow = ([ ["Editor readiness", "ux-editor-ready", 3], ["Save completion", "ux-save-success", 4] ] as const).map(([label, stage, threshold]) => {
    const timed = ux.results.filter(r => r.stage === stage && r.duration > 0);
    const all = timed.reduce((n, r) => n + r.count, 0), n = timed.filter(r => r.duration >= threshold).reduce((a, r) => a + r.count, 0);
    return { label, all, n, threshold: threshold === 3 ? "2 seconds" : "5 seconds", flag: all >= 10 && n / all >= .2 };
  });
  const friction = ([ ["Save retries", "ux-save-retry", "ux-save-start", "Review save failure messages"], ["Saves with compiler warnings", "ux-save-warnings", "ux-save-success", "Review customization guidance"], ["Valid imports not applied", "ux-import-applied", "ux-import-valid", "Review import confirmation clarity"], ["Blocked HTML edits", "ux-html-edit-blocked", "ux-html-edit-start", "Review visual HTML compatibility and guidance"] ] as const).map(([label, event, base, hint]) => {
    const denominator = total(base), observed = total(event), missed = event === "ux-import-applied";
    const n = missed ? Math.max(0, denominator - observed) : observed;
    return { label, n, denominator, note: denominator >= 10 && n / denominator >= .25 ? hint : "No flag / insufficient sample" };
  });
  return page(layout("Editor diagnostics", u, html`<section class="panel"><h1>Editor diagnostics</h1><div class="body">
    <p><a href="/admin">Back to admin</a></p><p>Anonymous, best-effort error groups for the last seven UTC days. Counts are reports, not people. At most ${DAILY_DIAGNOSTIC_CAP} reports per day; showing the first 200 groups. No exception text or profile content is stored.</p>
    <h2>UX signals</h2><p>Directional aggregate ratios, not matched sessions. Network loss and UTC boundaries can skew them; flags suggest investigation, not proof. Minimum 10 starts.</p>
    <table><thead><tr><th>Workflow</th><th>Started/offered</th><th>Completed</th><th>Signal</th></tr></thead><tbody>${flags.map(r => html`<tr><td>${r.label}</td><td>${r.a}</td><td>${r.b}</td><td>${r.note}</td></tr>`)}</tbody></table>
    <p>Latency flags: ${slow.map(r => html`<span>${r.label}: ${r.n} of ${r.all} took at least ${r.threshold}${r.flag ? " — investigate delay" : ""}. </span>`)}</p>
    <table><thead><tr><th>Friction signal</th><th>Count / opportunities</th><th>Suggestion</th></tr></thead><tbody>${friction.map(r => html`<tr><td>${r.label}</td><td>${r.n} / ${r.denominator}</td><td>${r.note}</td></tr>`)}</tbody></table>
    <table><thead><tr><th>Event</th><th>Elapsed</th><th>Count</th></tr></thead><tbody>${ux.results.map(r => html`<tr><td>${r.stage}</td><td>${["—", "Under 0.5s", "0.5–2s", "2–5s", "5s+ "][r.duration]}</td><td>${r.count}</td></tr>`)}</tbody></table>
    <h2>Technical errors</h2>
    <table><thead><tr><th>Day</th><th>Build</th><th>Stage</th><th>Kind</th><th>Bundle position</th><th>HTTP</th><th>Count</th></tr></thead><tbody>
      ${rows.results.map(r => html`<tr><td>${r.day}</td><td><code title="${r.build}">${r.build.slice(0, 12)}</code></td><td>${r.stage}</td><td>${r.kind}</td><td>${r.line}:${r.col}</td><td>${r.status || "—"}</td><td>${r.count}</td></tr>`)}
    </tbody></table>${rows.results.length ? "" : html`<p>No reports received.</p>`}</div></section>`));
}
