/**
 * The admin page's activity panels: hour-by-hour and day-by-day counters from hourly_stats,
 * and the per-day split of daily_stats. Counters only; nothing here names a person.
 */
import { html, type Html } from "../shared/html.js";
import { AUDIENCES, type Audience } from "./stats.js";

export interface HourlyStatRow { hour: string; who: string; kind: string; count: number }
export interface DailyStatRow { day: string; name: string; count: number }

/** The owner's clock. Counters are stored in UTC; only the display shifts. */
export const DISPLAY_OFFSET_HOURS = -6;
export const DISPLAY_ZONE = "UTC-6";

const LABELS: Record<Audience, string> = { member: "Members", admin: "Admins", test: "Test accounts", guest: "Signed out", bot: "Bots and scripts" };

interface Bucket { requests: Record<Audience, number>; memberActions: number; errors: number }
const emptyBucket = (): Bucket => ({ requests: { member: 0, admin: 0, test: 0, guest: 0, bot: 0 }, memberActions: 0, errors: 0 });

/** "YYYY-MM-DDTHH" (UTC) to local day "YYYY-MM-DD" and local hour 0-23. */
export function toLocal(utcHour: string, offsetHours = DISPLAY_OFFSET_HOURS): { day: string; hour: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})$/.exec(utcHour);
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4]) + offsetHours * 3600_000;
  const iso = new Date(t).toISOString();
  return { day: iso.slice(0, 10), hour: +iso.slice(11, 13) };
}

const localDay = (now: number, daysBack: number, offsetHours: number) => new Date((now - daysBack * 86400) * 1000 + offsetHours * 3600_000).toISOString().slice(0, 10);
const isAudience = (w: string): w is Audience => (AUDIENCES as readonly string[]).includes(w);

/** Folds hourly rows into local days and local (day, hour) cells. */
export function bucketize(rows: readonly HourlyStatRow[], offsetHours = DISPLAY_OFFSET_HOURS) {
  const days = new Map<string, Bucket>();
  const hours = new Map<string, Bucket>();
  let lastMember: string | null = null;
  for (const r of rows) {
    const local = toLocal(r.hour, offsetHours);
    if (!local || !isAudience(r.who)) continue;
    const hk = `${local.day} ${String(local.hour).padStart(2, "0")}`;
    for (const [map, key] of [[days, local.day], [hours, hk]] as const) {
      const b = map.get(key) ?? emptyBucket();
      if (r.kind === "view" || r.kind === "post") b.requests[r.who] += r.count;
      else if (r.kind === "error") b.errors += r.count;
      else if (r.kind === "event" && r.who === "member") b.memberActions += r.count;
      map.set(key, b);
    }
    if (r.who === "member" && (r.kind === "view" || r.kind === "post") && r.count > 0 && (!lastMember || hk > lastMember)) lastMember = hk;
  }
  return { days, hours, lastMember };
}

const heat = (n: number) => (n === 0 ? 0 : n < 5 ? 1 : n < 20 ? 2 : n < 60 ? 3 : 4);
const fmtHour = (h: number) => `${String(h).padStart(2, "0")}:00`;
const weekday = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });

export function activityPanel(rows: readonly HourlyStatRow[], now: number, offsetHours = DISPLAY_OFFSET_HOURS, zone = DISPLAY_ZONE): Html {
  const { days, hours, lastMember } = bucketize(rows, offsetHours);
  const dayList = Array.from({ length: 14 }, (_, i) => localDay(now, i, offsetHours));
  const gridDays = dayList.slice(0, 3);
  const nowLocal = toLocal(new Date(now * 1000).toISOString().slice(0, 13), offsetHours);
  const last = lastMember ? `${weekday(lastMember.slice(0, 10))} ${lastMember.slice(0, 10)}, the ${fmtHour(+lastMember.slice(11))} hour` : "none in the last two weeks";
  const cell = (day: string, h: number) => {
    const b = hours.get(`${day} ${String(h).padStart(2, "0")}`) ?? emptyBucket();
    const future = !!nowLocal && day === nowLocal.day && h > nowLocal.hour;
    const n = b.requests.member;
    const tip = `${day} ${fmtHour(h)} ${zone}: ${AUDIENCES.map((w) => `${b.requests[w]} ${LABELS[w].toLowerCase()}`).join(", ")}; ${b.memberActions} member actions; ${b.errors} errors`;
    return html`<td class="heat heat-${future ? "x" : heat(n)}" title="${tip}">${n || ""}</td>`;
  };
  return html`<p class="muted">Counters only, by hour. Each request is labeled only as member, admin, test account, signed out or bot; no names, IP addresses or browser details are kept. Times are ${zone} (your clock).</p>
<p><b>Last member activity:</b> ${last}.</p>
<h2>Members by hour, last 3 days</h2>
<p class="hint">Each cell is the number of pages members opened or forms they sent in that hour. Hover a cell for admins, test accounts, signed-out visitors and bots.</p>
<div class="table-scroll"><table class="heat-grid"><thead><tr><th>${zone}</th>${Array.from({ length: 24 }, (_, h) => html`<th>${String(h).padStart(2, "0")}</th>`)}</tr></thead>
<tbody>${gridDays.map((d) => html`<tr><th>${weekday(d)} ${d.slice(5)}</th>${Array.from({ length: 24 }, (_, h) => cell(d, h))}</tr>`)}</tbody></table></div>
<h2>By day, last 14 days</h2>
<p class="hint">Requests (pages opened plus forms sent) by who sent them. Member actions are comments, messages, saves and the like. Test accounts and bots are kept apart so they don't look like testers.</p>
<div class="table-scroll"><table><thead><tr><th>Day (${zone})</th>${AUDIENCES.map((w) => html`<th>${LABELS[w]}</th>`)}<th>Member actions</th><th>Errors</th></tr></thead>
<tbody>${dayList.map((d) => {
    const b = days.get(d) ?? emptyBucket();
    return html`<tr><td>${weekday(d)} ${d}</td>${AUDIENCES.map((w) => html`<td>${b.requests[w]}</td>`)}<td>${b.memberActions}</td><td>${b.errors}</td></tr>`;
  })}</tbody></table></div>`;
}

/** daily_stats as one row per counter with a column per UTC day, busiest first. */
export function dailyTable(rows: readonly DailyStatRow[], now: number, limit = 40): Html {
  const days = Array.from({ length: 7 }, (_, i) => new Date((now - (6 - i) * 86400) * 1000).toISOString().slice(0, 10));
  const byName = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const m = byName.get(r.name) ?? new Map<string, number>();
    m.set(r.day, (m.get(r.day) ?? 0) + r.count);
    byName.set(r.name, m);
  }
  const total = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);
  const sorted = [...byName].sort((a, b) => total(b[1]) - total(a[1]) || a[0].localeCompare(b[0])).slice(0, limit);
  return html`<p class="hint">These counters change day at midnight UTC (6 PM your time), so columns are UTC days. Every visitor is included here; the activity panel above splits them out.</p>
<div class="table-scroll"><table><thead><tr><th>What</th>${days.map((d) => html`<th>${weekday(d)} ${d.slice(5)}</th>`)}<th>Total</th></tr></thead>
<tbody>${sorted.map(([name, m]) => html`<tr><td><code>${name}</code></td>${days.map((d) => html`<td>${m.get(d) ?? ""}</td>`)}<td>${total(m)}</td></tr>`)}</tbody></table></div>`;
}
