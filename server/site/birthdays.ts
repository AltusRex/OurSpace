/**
 * Birthdays: a member can add the month and day they were born (never the year). Only their
 * friends ever see it: the home page lists friends whose birthday is today or in the next week,
 * and a friend's profile bar says when it's their birthday. Days are counted in UTC.
 */
import type { D1Database } from "../shared/d1.js";
import { html, type Html } from "../shared/html.js";
import type { Ctx } from "./context.js";
import type { SessionUser } from "./session.js";

export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;
const DAYS_IN = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
export const UPCOMING_DAYS = 7;

export interface Birthday {
  month: number;
  day: number;
}

/** Reads the month and day fields of a form. Both blank = no birthday (null). */
export function parseBirthday(rawMonth: string, rawDay: string): Birthday | null | "invalid" {
  const m = rawMonth.trim(), d = rawDay.trim();
  if (!m && !d) return null;
  if (!/^\d{1,2}$/.test(m) || !/^\d{1,2}$/.test(d)) return "invalid";
  const month = Number(m), day = Number(d);
  if (month < 1 || month > 12 || day < 1 || day > DAYS_IN[month - 1]) return "invalid";
  return { month, day };
}

export const formatBirthday = (b: Birthday) => `${MONTHS[b.month - 1]} ${b.day}`;

const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

/** Days from `now` (UTC) until the next time this birthday comes round: 0 = today. Feb 29 counts as Feb 28 in other years. */
export function daysUntil(b: Birthday, now: number): number {
  const today = new Date(now * 1000);
  const y = today.getUTCFullYear();
  const start = Date.UTC(y, today.getUTCMonth(), today.getUTCDate());
  const on = (year: number) => Date.UTC(year, b.month - 1, b.month === 2 && b.day === 29 && !isLeap(year) ? 28 : b.day);
  let next = on(y);
  if (next < start) next = on(y + 1);
  return Math.round((next - start) / 86_400_000);
}

export async function loadBirthday(db: D1Database, userId: number): Promise<Birthday | null> {
  const row = await db.prepare("SELECT birth_month AS month, birth_day AS day FROM users WHERE id = ?").bind(userId).first<{ month: number | null; day: number | null }>();
  return row?.month && row.day ? { month: row.month, day: row.day } : null;
}

interface Upcoming {
  username: string;
  display_name: string;
  days: number;
  birthday: Birthday;
}

/** Friends whose birthday is today or within the next week, soonest first. */
export async function upcomingBirthdays(ctx: Ctx, me: SessionUser): Promise<Upcoming[]> {
  const rows = await ctx.db
    .prepare(
      `SELECT u.username, u.display_name, u.birth_month AS month, u.birth_day AS day FROM friends f JOIN users u ON u.id = f.friend_id
       WHERE f.user_id = ? AND f.status = 'accepted' AND u.birth_month IS NOT NULL AND u.birth_day IS NOT NULL`,
    )
    .bind(me.id)
    .all<{ username: string; display_name: string; month: number; day: number }>();
  return rows.results
    .map((r) => ({ username: r.username, display_name: r.display_name, birthday: { month: r.month, day: r.day }, days: daysUntil({ month: r.month, day: r.day }, ctx.now) }))
    .filter((r) => r.days < UPCOMING_DAYS)
    .sort((a, b) => a.days - b.days || a.display_name.localeCompare(b.display_name));
}

const whenText = (days: number, b: Birthday) => (days === 0 ? "today!" : days === 1 ? "tomorrow" : `on ${formatBirthday(b)}`);

/** The home page panel, or nothing when no friend has a birthday coming up. */
export function birthdaysPanel(list: Upcoming[]): Html | string {
  if (!list.length) return "";
  return html`<section class="panel birthdays"><h1>Birthdays</h1><div class="body"><ul class="people">${list.map(
    (b) =>
      html`<li class="person">${b.days === 0 ? "🎂 " : ""}<a href="/u/${b.username}"><b>${b.display_name}</b></a>'s birthday is ${whenText(b.days, b.birthday)}${
        b.days === 0 ? html` <a class="button small" href="/u/${b.username}/comments">Say happy birthday</a>` : ""
      }</li>`,
  )}</ul></div></section>`;
}

/** Month and day pickers for the profile details form. */
export function birthdayFields(b: { month: string; day: string }): Html {
  return html`<fieldset class="birthday"><legend>Birthday <span class="hint">(optional, only your friends see it, no year)</span></legend>
<label for="birth-month" class="sr-only">Month</label>
<select id="birth-month" name="birth_month"><option value="">Month</option>${MONTHS.map((m, i) => html`<option value="${i + 1}"${b.month === String(i + 1) ? html` selected` : ""}>${m}</option>`)}</select>
<label for="birth-day" class="sr-only">Day</label>
<select id="birth-day" name="birth_day"><option value="">Day</option>${Array.from({ length: 31 }, (_, i) => html`<option value="${i + 1}"${b.day === String(i + 1) ? html` selected` : ""}>${i + 1}</option>`)}</select>
</fieldset>`;
}
