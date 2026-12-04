#!/usr/bin/env node
/**
 * Run by .github/workflows/testbed-report.yml (see docs/DEPLOY.md):
 *   node scripts/testbed-report.mjs feedback   files new Feedback-page notes as GitHub issues
 *   node scripts/testbed-report.mjs report     files the weekly testbed report
 * Reads the live D1 database with wrangler (CLOUDFLARE_API_TOKEN) and writes issues with the
 * workflow's GITHUB_TOKEN. Needs GITHUB_REPOSITORY, and WRANGLER (the wrangler command).
 */
import { execFileSync } from "node:child_process";
import { feedbackIssue, markExportedSql, reportIssue } from "./testbed-report-lib.mjs";

const mode = process.argv[2];
const repo = process.env.GITHUB_REPOSITORY;
const token = process.env.GITHUB_TOKEN;
if (!["feedback", "report"].includes(mode) || !repo || !token) {
  console.error("usage: GITHUB_REPOSITORY=o/r GITHUB_TOKEN=... node scripts/testbed-report.mjs feedback|report");
  process.exit(2);
}
const [cmd, ...cmdArgs] = (process.env.WRANGLER ?? "npx --yes wrangler@4.171.0").split(" ");

/** Runs one SQL statement against the remote database and returns its rows. */
function d1(sql) {
  const out = execFileSync(cmd, [...cmdArgs, "d1", "execute", "ourspace", "--remote", "-c", "server/site/wrangler.toml", "--json", "--command", sql], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  return JSON.parse(out)[0]?.results ?? [];
}

async function gh(method, path, body) {
  const res = await fetch(`https://api.github.com/repos/${repo}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "ourspace-testbed-report" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok && res.status !== 422) throw new Error(`GitHub ${method} ${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

async function ensureLabels(names) {
  const colors = { feedback: "1d76db", bug: "d73a4a", idea: "a2eeef", other: "cfd3d7", "testbed-report": "5319e7" };
  for (const name of names) await gh("POST", "/labels", { name, color: colors[name] ?? "ededed" }); // 422 = already there
}

const now = Math.floor(Date.now() / 1000);
const day = (t) => new Date(t * 1000).toISOString().slice(0, 10);

if (mode === "feedback") {
  const rows = d1("SELECT id, kind, body, page, created_at FROM feedback WHERE exported_at IS NULL ORDER BY id LIMIT 20");
  if (rows.length) await ensureLabels(["feedback", "bug", "idea", "other"]);
  for (const row of rows) {
    const issue = await gh("POST", "/issues", feedbackIssue(row));
    if (!issue.html_url) throw new Error(`issue not created: ${JSON.stringify(issue)}`);
    d1(markExportedSql(row.id, issue.html_url, now));
    console.log(`feedback ${row.id} -> ${issue.html_url}`);
  }
  console.log(`${rows.length} feedback notes filed.`);
} else {
  const since = day(now - 6 * 86400), prevSince = day(now - 13 * 86400);
  const week = d1(`SELECT name, SUM(count) AS count FROM daily_stats WHERE day >= '${since}' GROUP BY name`);
  const prev = d1(`SELECT name, SUM(count) AS count FROM daily_stats WHERE day >= '${prevSince}' AND day < '${since}' GROUP BY name`);
  const weekAgo = now - 7 * 86400;
  const [members] = d1(
    `SELECT (SELECT COUNT(*) FROM users) AS total, (SELECT COUNT(*) FROM users WHERE created_at > ${weekAgo}) AS new7,
            (SELECT COUNT(DISTINCT user_id) FROM sessions WHERE created_at > ${weekAgo}) AS active7`,
  );
  const [feedback] = d1(`SELECT (SELECT COUNT(*) FROM feedback WHERE created_at > ${weekAgo}) AS week, (SELECT COUNT(*) FROM feedback WHERE exported_at IS NULL) AS open`);
  const blockedLinks = d1(`SELECT domain, SUM(count) AS count FROM link_stats WHERE action = 'blocked' AND day >= '${since}' GROUP BY domain ORDER BY count DESC LIMIT 10`);
  await ensureLabels(["testbed-report"]);
  const issue = await gh("POST", "/issues", reportIssue({ endDay: day(now), week, prev, members, feedback, blockedLinks }));
  console.log(`report -> ${issue.html_url}`);
}
