import { beforeEach, describe, expect, it } from "vitest";
import site from "../../server/site/index.js";
import { audienceOf, hourlyKinds, statHour } from "../../server/site/stats.js";
import { activityPanel, bucketize, dailyTable, toLocal } from "../../server/site/activity.js";
import { BOOT, SITE, call, inviteLink, join, makeEnv, type Env } from "./harness.js";

let env: Env;
let admin: string;
let pal: string;
let tester: string;

beforeEach(async () => {
  env = makeEnv();
  admin = (await join(env, BOOT, "writer", "correct horse battery", "Writer")).cookie;
  pal = (await join(env, await inviteLink(env, admin, "pal"), "pal", "another good password", "Pal")).cookie;
  tester = (await join(env, await inviteLink(env, admin, "atk"), "atk_0123abcd", "throwaway password 1", "Atk")).cookie;
});

const q = (sql: string, ...args: unknown[]) => env.DB.raw.prepare(sql).all(...(args as never[])) as { hour: string; who: string; kind: string; count: number }[];
const sum = (who: string, kind: string) => q("SELECT SUM(count) AS count FROM hourly_stats WHERE who = ? AND kind = ?", who, kind)[0]?.count ?? 0;

describe("hourly activity counters", () => {
  it("tells members, admins, test accounts, browsers and scripts apart", () => {
    expect(audienceOf({ username: "pal", is_admin: 0 }, null)).toBe("member");
    expect(audienceOf({ username: "writer", is_admin: 1 }, null)).toBe("admin");
    expect(audienceOf({ username: "atk_0a1b2c", is_admin: 0 }, null)).toBe("test");
    expect(audienceOf({ username: "atkinson", is_admin: 0 }, null)).toBe("member");
    expect(audienceOf(null, "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0")).toBe("guest");
    expect(audienceOf(null, "curl/8.5.0")).toBe("bot");
    expect(audienceOf(null, "Mozilla/5.0 HeadlessChrome/131.0")).toBe("bot");
    expect(audienceOf(null, "Googlebot/2.1")).toBe("bot");
    expect(audienceOf(null, null)).toBe("bot");
    expect(hourlyKinds(["view:/u/:name", "status:404 /u/:name", "event:comment", "event:score"])).toEqual(
      new Map([["view", 1], ["error", 1], ["event", 2]]),
    );
    expect(statHour(Date.UTC(2026, 11, 5, 3, 59) / 1000)).toBe("2026-12-05T03");
  });

  it("counts each request by who sent it, and stores no names", async () => {
    // Signing up in beforeEach went through without a browser, so it already counts as scripts.
    env.DB.raw.prepare("DELETE FROM hourly_stats").run();
    await call(env, "GET", "/u/writer", { cookie: pal });
    await call(env, "POST", "/u/writer/comments", { cookie: pal, form: { body: "hi!" } });
    await call(env, "GET", "/u/nobody", { cookie: pal });
    await call(env, "GET", "/friends", { cookie: admin });
    await call(env, "GET", "/u/pal", { cookie: tester });
    await site.fetch(new Request(SITE + "/login", { headers: { "User-Agent": "Mozilla/5.0 Firefox/133.0" } }), env.siteEnv);
    await site.fetch(new Request(SITE + "/login", { headers: { "User-Agent": "python-requests/2.32" } }), env.siteEnv);
    expect(sum("member", "view")).toBe(2);
    expect(sum("member", "post")).toBe(1);
    expect(sum("member", "error")).toBe(1);
    expect(sum("member", "event")).toBe(1);
    expect(sum("admin", "view")).toBeGreaterThanOrEqual(1);
    expect(sum("test", "view")).toBe(1);
    expect(sum("guest", "view")).toBe(1);
    expect(sum("bot", "view")).toBe(1);
    const dump = JSON.stringify(q("SELECT * FROM hourly_stats"));
    expect(dump).not.toMatch(/writer|pal|atk_|203\.0\.113|Mozilla|python/);
  });

  it("shows a day and hour breakdown on /admin in the owner's clock, admins only", async () => {
    // 2026-12-05 03:00 UTC is 21:00 on 12-04 at UTC-6: an overnight visit lands on the right local day.
    env.DB.raw.prepare("INSERT INTO hourly_stats (hour, who, kind, count) VALUES ('2026-12-05T03', 'member', 'view', 7)").run();
    expect(toLocal("2026-12-05T03")).toEqual({ day: "2026-12-04", hour: 21 });
    const page = await (await call(env, "GET", "/admin", { cookie: admin })).text();
    expect(page).toContain('id="activity"');
    expect(page).toContain("UTC-6");
    expect(page).toContain("Members by hour");
    expect(page).toContain("By day, last 14 days");
    expect((await call(env, "GET", "/admin", { cookie: pal })).status).toBe(404);
  });

  it("prunes hourly counters older than 60 days when the admin page opens", async () => {
    env.DB.raw.prepare("INSERT INTO hourly_stats (hour, who, kind, count) VALUES ('2000-01-01T00', 'member', 'view', 1)").run();
    await call(env, "GET", "/admin", { cookie: admin });
    expect(q("SELECT * FROM hourly_stats WHERE hour = '2000-01-01T00'")).toEqual([]);
  });
});

describe("activity panels", () => {
  const now = Date.UTC(2026, 11, 5, 18, 10) / 1000; // 12:10 at UTC-6
  const rows = [
    { hour: "2026-12-05T03", who: "member", kind: "view", count: 7 },
    { hour: "2026-12-05T03", who: "member", kind: "event", count: 2 },
    { hour: "2026-12-05T04", who: "bot", kind: "view", count: 30 },
    { hour: "2026-12-05T16", who: "admin", kind: "view", count: 9 },
    { hour: "2026-12-05T16", who: "test", kind: "post", count: 4 },
    { hour: "2026-12-05T16", who: "member", kind: "error", count: 1 },
    { hour: "2026-12-05T16", who: "<script>", kind: "view", count: 1 },
  ];

  it("folds UTC hours into local days and finds the last member hour", () => {
    const { days, hours, lastMember } = bucketize(rows);
    expect(days.get("2026-12-04")?.requests.member).toBe(7);
    expect(days.get("2026-12-04")?.memberActions).toBe(2);
    expect(days.get("2026-12-04")?.requests.bot).toBe(30);
    expect(days.get("2026-12-05")?.requests).toEqual({ member: 0, admin: 9, test: 4, guest: 0, bot: 0 });
    expect(days.get("2026-12-05")?.errors).toBe(1);
    expect(hours.get("2026-12-04 21")?.requests.member).toBe(7);
    expect(lastMember).toBe("2026-12-04 21");
  });

  it("renders the grid and day table, escaping and ignoring unknown values", () => {
    const out = String(activityPanel(rows, now));
    expect(out).toContain("Last member activity:</b> Fri 2026-12-04, the 21:00 hour");
    expect(out).toContain("heat-2");
    expect(out).toContain("heat-x"); // hours later today are not yet over
    expect(out).not.toContain("<script>");
    expect(String(activityPanel([], now))).toContain("none in the last two weeks");
  });

  it("splits the 7-day counters into a column per UTC day", () => {
    const out = String(
      dailyTable(
        [
          { day: "2026-12-05", name: "view:/u/:name", count: 3 },
          { day: "2026-12-04", name: "view:/u/:name", count: 5 },
          { day: "2026-12-04", name: "event:<b>", count: 1 },
        ],
        now,
      ),
    );
    expect(out).toContain("Sat 12-05");
    expect(out).toContain("Sun 11-29");
    expect(out).toMatch(/<code>view:\/u\/:name<\/code><\/td>(<td><\/td>){5}<td>5<\/td><td>3<\/td><td>8<\/td>/);
    expect(out).toContain("event:&#60;b&#62;");
  });
});
