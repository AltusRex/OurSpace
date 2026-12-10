import { beforeEach, describe, expect, it } from "vitest";
import { routeLabel, statNames } from "../../server/site/stats.js";
import { BOOT, call, follow, inviteLink, join, makeEnv, type Env } from "./harness.js";

let env: Env;
let admin: string;
let pal: string;
beforeEach(async () => {
  env = makeEnv();
  admin = (await join(env, BOOT, "writer", "correct horse battery", "Writer")).cookie;
  pal = (await join(env, await inviteLink(env, admin, "pal"), "pal", "another good password", "Pal")).cookie;
});

const q = (sql: string, ...args: unknown[]) => env.DB.raw.prepare(sql).all(...(args as never[]));
const makeInviter = (username: string, on = true) => call(env, "POST", "/admin/inviter", { cookie: admin, form: { username, on: on ? "1" : "0" } });
const palInvite = async (note = "buddy") => {
  const res = await call(env, "POST", "/invites", { cookie: pal, form: { note, days: "30" } });
  return { res, link: /\/join\/([A-Za-z0-9_-]+)<\/code>/.exec(await (await follow(env, res, pal)).text())?.[1] };
};

describe("inviters", () => {
  it("members can't invite until an admin makes them an inviter", async () => {
    expect((await call(env, "GET", "/invites", { cookie: pal })).status).toBe(404);
    expect((await palInvite()).res.status).toBe(404);
    expect(await (await call(env, "GET", "/", { cookie: pal })).text()).not.toContain('href="/invites"');
  });

  it("only admins can hand out the permission", async () => {
    const joey = (await join(env, await inviteLink(env, admin, "joey"), "joey", "yet another password")).cookie;
    expect((await call(env, "POST", "/admin/inviter", { cookie: pal, form: { username: "joey", on: "1" } })).status).toBe(404);
    expect((await call(env, "POST", "/admin/inviter", { cookie: joey, form: { username: "joey", on: "1" } })).status).toBe(404);
    expect(q("SELECT can_invite FROM users WHERE username = 'joey'")).toEqual([{ can_invite: 0 }]);
  });

  it("an inviter's link works once, and the new member is recorded as invited by them", async () => {
    await makeInviter("pal");
    const home = await (await call(env, "GET", "/", { cookie: pal })).text();
    expect(home).toContain('href="/invites"');
    const { res, link } = await palInvite("my cousin");
    expect(res.status).toBe(303);
    expect(link).toBeTruthy();
    // Inviters' links are capped at 7 days even if they ask for 30.
    const [inv] = q("SELECT created_at, expires_at FROM invites WHERE note = 'my cousin'") as { created_at: number; expires_at: number }[];
    expect(inv.expires_at - inv.created_at).toBe(7 * 86400);
    await join(env, link!, "cousin", "cousins password here");
    expect(q("SELECT i.username AS by FROM users u JOIN users i ON i.id = u.invited_by WHERE u.username = 'cousin'")).toEqual([{ by: "pal" }]);
    expect((await call(env, "POST", `/join/${link}`, { form: { username: "again" } })).status).not.toBe(303);
    const admin_page = await (await call(env, "GET", "/admin", { cookie: admin })).text();
    expect(admin_page).toContain("<td>my cousin</td><td>pal</td>");
  });

  it("limits inviters to 3 open links", async () => {
    await makeInviter("pal");
    for (let i = 0; i < 3; i++) expect((await palInvite(`n${i}`)).link).toBeTruthy();
    const { res, link } = await palInvite("one too many");
    expect(res.status).toBe(429);
    expect(link).toBeUndefined();
    expect(q("SELECT COUNT(*) AS n FROM invites WHERE created_by = (SELECT id FROM users WHERE username = 'pal')")).toEqual([{ n: 3 }]);
  });

  it("inviters can delete their own unused links but not anyone else's", async () => {
    await makeInviter("pal");
    await palInvite("mine");
    await inviteLink(env, admin, "admins");
    const ids = Object.fromEntries((q("SELECT id, note FROM invites") as { id: number; note: string }[]).map((r) => [r.note, r.id]));
    await call(env, "POST", "/invites/revoke", { cookie: pal, form: { id: String(ids.admins) } });
    await call(env, "POST", "/invites/revoke", { cookie: pal, form: { id: String(ids.mine) } });
    expect((q("SELECT note FROM invites") as { note: string }[]).map((r) => r.note).sort()).toEqual(["admins", "pal"]);
  });

  it("turning the permission off cancels their unused links", async () => {
    await makeInviter("pal");
    const { link } = await palInvite();
    await makeInviter("pal", false);
    expect((await call(env, "GET", "/invites", { cookie: pal })).status).toBe(404);
    const res = await call(env, "GET", `/join/${link}`);
    expect(res.status).toBe(404);
    expect(await res.text()).toContain("doesn&#39;t work");
  });
});

describe("feedback", () => {
  const send = (form: Record<string, string>, cookie = pal) => call(env, "POST", "/feedback", { cookie, form });

  it("stores feedback with the page it came from, without names in the path", async () => {
    const page = await (await site("/feedback", { Referer: "https://site.test/u/writer" })).text();
    expect(page).toContain('name="page" value="/u/:name"');
    expect(page).toContain("posted publicly");
    const res = await send({ kind: "bug", body: "the <b>save</b> button‮ is gone", page: "/u/:name" });
    expect(res.status).toBe(303);
    expect(q("SELECT kind, body, page, exported_at FROM feedback")).toEqual([{ kind: "bug", body: "the <b>save</b> button is gone", page: "/u/:name", exported_at: null }]);
    const after = await (await call(env, "GET", "/feedback?sent=1", { cookie: pal })).text();
    expect(after).toContain("Thanks!");
    expect(after).toContain("the &#60;b&#62;save");
  });

  it("ignores other sites' referers, odd kinds and odd page values", async () => {
    expect(await (await site("/feedback", { Referer: "https://evil.test/u/x" })).text()).toContain('name="page" value=""');
    await send({ kind: "admin", body: "hi", page: "javascript:alert(1)" });
    expect(q("SELECT kind, page FROM feedback")).toEqual([{ kind: "other", page: "" }]);
  });

  it("refuses empty feedback and limits how much per hour", async () => {
    expect((await send({ kind: "idea", body: "  " })).status).toBe(400);
    for (let i = 0; i < 10; i++) await send({ kind: "idea", body: `idea ${i}` });
    expect((await send({ kind: "idea", body: "one more" })).status).toBe(429);
    expect(q("SELECT COUNT(*) AS n FROM feedback")).toEqual([{ n: 10 }]);
  });

  it("only links to GitHub for exported issues", async () => {
    await send({ kind: "idea", body: "x" });
    env.DB.raw.prepare("UPDATE feedback SET issue_url = 'javascript:alert(1)'").run();
    expect(await (await call(env, "GET", "/feedback", { cookie: pal })).text()).not.toContain("javascript:");
    env.DB.raw.prepare("UPDATE feedback SET issue_url = 'https://github.com/AltusRex/OurSpace/issues/9'").run();
    expect(await (await call(env, "GET", "/feedback", { cookie: pal })).text()).toContain('href="https://github.com/AltusRex/OurSpace/issues/9"');
  });

  it("pushes stored feedback immediately without identity information",async()=>{
    env.siteEnv.FEEDBACK_PUSH_TOKEN="test-token";
    let calls=0;
    env.siteEnv.FETCH=async(url,init)=>{
      calls++;expect(url).toBe("https://api.github.com/repos/AltusRex/OurSpace/issues");
      expect(init.method).toBe("POST");
      const issue=JSON.parse(String(init.body));
      expect(issue.body).toContain("Test push");
      expect(issue.body).not.toContain("pal");expect(issue.body).toContain("ourspace-feedback:");
      return new Response(JSON.stringify({html_url:"https://github.com/AltusRex/OurSpace/issues/99"}),{status:201});
    };
    expect((await send({kind:"bug",body:"Test push"})).status).toBe(303);
    expect(calls).toBe(1);
    expect(q("SELECT issue_url FROM feedback")).toEqual([{issue_url:"https://github.com/AltusRex/OurSpace/issues/99"}]);
  });
  it("keeps failed pushes queued for recovery",async()=>{
    env.siteEnv.FEEDBACK_PUSH_TOKEN="test-token";
    env.siteEnv.FETCH=async()=>new Response("unavailable",{status:503});
    expect((await send({kind:"idea",body:"Try later"})).status).toBe(303);
    expect(q("SELECT exported_at, issue_url, export_claimed_at IS NOT NULL AS claimed FROM feedback")).toEqual([{exported_at:null,issue_url:null,claimed:1}]);
  });
  it("is deleted with the account", async () => {
    await send({ kind: "idea", body: "x" });
    env.DB.raw.prepare("DELETE FROM users WHERE username = 'pal'").run();
    expect(q("SELECT COUNT(*) AS n FROM feedback")).toEqual([{ n: 0 }]);
  });

  async function site(path: string, headers: Record<string, string>) {
    const { default: worker } = await import("../../server/site/index.js");
    return worker.fetch(new Request("https://site.test" + path, { headers: { Cookie: pal, ...headers } }), env.siteEnv);
  }
});

describe("in-house analytics", () => {
  it("labels routes without usernames or tokens", () => {
    expect(routeLabel("/u/writer")).toBe("/u/:name");
    expect(routeLabel("/join/abcdefabcdefabcdef")).toBe("/join/:invite");
    expect(routeLabel("/friends/add/pal")).toBe("/friends/add/:name");
    expect(routeLabel("/messages/pal")).toBe("/messages/:name");
    expect(routeLabel("/edit")).toBe("/edit");
    expect(routeLabel("/static/site.css")).toBeNull();
    expect(routeLabel("/wp-admin/x")).toBe("other");
    expect(statNames("GET", "/u/nobody", 404, [])).toEqual(["view:/u/:name", "status:404 /u/:name"]);
  });

  it("counts views, failures and events per day", async () => {
    await call(env, "GET", "/u/writer", { cookie: pal });
    await call(env, "GET", "/u/writer", { cookie: pal });
    await call(env, "POST", "/u/writer/comments", { cookie: pal, form: { body: "buy my zine" } });
    await call(env, "POST", "/u/writer/comments", { cookie: pal, form: { body: "hi!" } });
    const rows = Object.fromEntries((q("SELECT name, count FROM daily_stats") as { name: string; count: number }[]).map((r) => [r.name, r.count]));
    expect(rows["view:/u/:name"]).toBe(2);
    expect(rows["post:/u/:name/comments"]).toBe(2);
    expect(rows["status:4xx /u/:name/comments"]).toBe(1);
    expect(rows["event:comment"]).toBe(1);
    expect(rows["event:comment-hustle"]).toBe(1);
    expect(rows["event:signup"]).toBe(2);
    expect(Object.keys(rows).join(" ")).not.toMatch(/writer|pal/);
    const adminPage = await (await call(env, "GET", "/admin", { cookie: admin })).text();
    expect(adminPage).toContain("<code>view:/u/:name</code>");
  });
});
