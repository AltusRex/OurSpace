/**
 * Pure helpers for scripts/testbed-report.mjs: turning feedback rows into GitHub issues and
 * daily counters into the weekly testbed report. Kept free of I/O so test/report.test.ts can
 * check them. Everything a member wrote is untrusted: it only ever goes inside a code fence.
 */

/** Wraps untrusted text in a code fence longer than any run of backticks inside it. */
export function fence(text) {
  const longest = Math.max(2, ...[...String(text).matchAll(/`+/g)].map((m) => m[0].length));
  const f = "`".repeat(longest + 1);
  return `${f}text\n${String(text)}\n${f}`;
}

/** A safe one-line title: no mentions, issue refs, markup or control characters. */
export function safeTitle(text, max = 70) {
  const line = String(text)
    .split("\n")[0]
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, "")
    .replace(/[@#`<>[\]()*_~|\\!]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return line.length > max ? line.slice(0, max - 1).trimEnd() + "…" : line || "(no text)";
}

const KIND_LABEL = { bug: "Bug", idea: "Idea", other: "Feedback" };

export function feedbackIssue(row) {
  const kind = KIND_LABEL[row.kind] ? row.kind : "other";
  const page = /^\/[A-Za-z0-9/:_-]{0,60}$/.test(row.page ?? "") ? row.page : "";
  const date = new Date(row.created_at * 1000).toISOString().slice(0, 10);
  return {
    title: `[${KIND_LABEL[kind]}] ${safeTitle(row.body)}`,
    labels: ["feedback", kind],
    body: [
      `Sent from the testbed's Feedback page on ${date}${page ? ` while on \`${page}\`` : ""}.`,
      "The member's name isn't included. Their words, exactly as written:",
      "",
      fence(row.body),
      "",
      "_Filed automatically by OurSpace feedback delivery._",
    ].join("\n"),
  };
}

export const ISSUE_URL_RE = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/issues\/\d+$/;

/** SQL to mark one feedback row exported. id and url are checked, never interpolated raw. */
export function markExportedSql(id, url, now, key) {
  if (!Number.isInteger(id) || !Number.isInteger(now) || !ISSUE_URL_RE.test(url) || (key !== undefined && !/^[a-f0-9]{32}$/.test(key))) throw new Error("bad export values");
  return `UPDATE feedback SET exported_at = ${now}, issue_url = '${url}' WHERE id = ${id}${key === undefined ? '' : ` AND export_key = '${key}'`} AND exported_at IS NULL`;
}

const sumWhere = (rows, pred) => rows.filter((r) => pred(r.name)).reduce((n, r) => n + r.count, 0);
const get = (rows, name) => sumWhere(rows, (n) => n === name);
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);

/**
 * Heuristics: things worth a human (or Claude) looking at. Each is a short sentence.
 * `week` and `prev` are [{ name, count }] totals for this week and the week before.
 */
export function flags(week, prev, members) {
  const out = [];
  const errors5 = week.filter((r) => r.name.startsWith("status:5xx "));
  for (const r of errors5) out.push(`Server errors: ${r.count} on \`${r.name.slice(11)}\`. Check the Worker logs.`);

  const routes = new Set(week.filter(r => /^(view|post):/.test(r.name)).map(r => r.name.slice(r.name.indexOf(":") + 1)));
  for (const route of routes) {
    const views = get(week, `view:${route}`), posts = get(week, `post:${route}`), requests = views + posts;
    const failed = sumWhere(week, (n) => n === `status:4xx ${route}` || n === `status:404 ${route}`);
    if (requests >= 10 && failed / requests > 0.2 && route !== "other") out.push(`${pct(failed, requests)}% of ${views && posts ? "requests to" : posts ? "form posts to" : "visits to"} \`${route}\` failed (${failed} of ${requests}). People may be hitting a confusing error.`);
  }

  const comments = get(week, "event:comment"), hustle = get(week, "event:comment-hustle");
  if (hustle >= 3 && hustle / (comments + hustle) > 0.25) out.push(`The hustle filter stopped ${hustle} of ${comments + hustle} comments. It may be too strict; check for false positives.`);

  const saved = get(week, "event:profile-saved"), rejected = get(week, "event:profile-rejected");
  if (rejected >= 3 && rejected / (saved + rejected) > 0.2) out.push(`${rejected} of ${saved + rejected} profile saves were rejected. The editor may need clearer limits or messages.`);

  const logins = get(week, "event:login"), failedLogins = get(week, "event:login-failed");
  if (failedLogins >= 5 && failedLogins > logins) out.push(`More failed sign-ins (${failedLogins}) than successful ones (${logins}). Either people forget passwords or someone is guessing.`);

  if (members.total > 1) {
    for (const [route, what] of [["/edit", "the editor"], ["/messages", "messages"], ["/friends", "friends"], ["/feedback", "the feedback page"]]) {
      if (!get(week, `view:${route}`)) out.push(`Nobody opened ${what} (\`${route}\`) this week.`);
    }
    if (members.active7 === 0) out.push("Nobody signed in this week.");
  }

  const views = sumWhere(week, (n) => n.startsWith("view:")), before = sumWhere(prev, (n) => n.startsWith("view:"));
  if (before >= 20 && views < before * 0.5) out.push(`Page views fell by ${100 - pct(views, before)}% from last week (${before} to ${views}).`);
  return out;
}

export function reportIssue({ endDay, week, prev, members, feedback, blockedLinks }) {
  const views = sumWhere(week, (n) => n.startsWith("view:")), before = sumWhere(prev, (n) => n.startsWith("view:"));
  const top = week.filter((r) => r.name.startsWith("view:")).sort((a, b) => b.count - a.count).slice(0, 10);
  const events = week.filter((r) => r.name.startsWith("event:")).sort((a, b) => b.count - a.count);
  const found = flags(week, prev, members);
  const table = (head, rows) => (rows.length ? [`| ${head[0]} | ${head[1]} |`, "|---|---:|", ...rows.map(([a, b]) => `| ${a} | ${b} |`)].join("\n") : "_None._");
  return {
    title: `Testbed report: week ending ${endDay}`,
    labels: ["testbed-report"],
    body: [
      `Weekly summary of the OurSpace testbed's in-house analytics (daily counters only, nothing per person).`,
      "",
      "## Worth a look",
      found.length ? found.map((f) => `- ${f}`).join("\n") : "- Nothing unusual this week.",
      "",
      "## Members",
      `- ${members.total} members, ${members.new7} new this week.`,
      `- ${members.active7} signed in this week.`,
      `- ${feedback.week} feedback notes this week (${feedback.open} not yet filed).`,
      "",
      "## Traffic",
      `${views} page views this week, ${before} the week before.`,
      "",
      table(["Page", "Views"], top.map((r) => [`\`${r.name.slice(5)}\``, r.count])),
      "",
      "## Activity",
      table(["Event", "Count"], events.map((r) => [r.name.slice(6), r.count])),
      "",
      "## Links stopped by the link filter",
      table(["Domain", "Times"], blockedLinks.map((r) => [`\`${safeTitle(r.domain, 60)}\``, r.count])),
      "",
      "_Filed automatically by `.github/workflows/testbed-report.yml`._",
    ].join("\n"),
  };
}
