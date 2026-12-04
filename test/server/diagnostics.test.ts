import { beforeEach, describe, expect, it } from "vitest";
import site from "../../server/site/index.js";
import { editorPosition } from "../../server/shared/editor-diagnostics.js";
import { DAILY_DIAGNOSTIC_CAP, recordServerDiagnostic } from "../../server/site/editor-diagnostics.js";
import { BOOT, call, inviteLink, join, makeEnv, SITE, type Env } from "./harness.js";

const report = { build: "a".repeat(40), stage: "preview", kind: "TypeError", line: 3, col: 400, status: 0, duration: 0 };
let env: Env, cookie: string;
beforeEach(async () => {
  env = makeEnv();
  ({ cookie } = await join(env, BOOT, "admin", "password for testing"));
});
function submit(body: unknown, session = cookie, origin = SITE) {
  return site.fetch(new Request(`${SITE}/api/editor-diagnostics`, { method: "POST", headers: { Cookie: session, Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body) }), env.siteEnv);
}
describe("editor diagnostic collection", () => {
  it("requires authentication and same origin, aggregates repeat errors without identities", async () => {
    expect((await submit(report, "")).status).toBe(401);
    expect((await submit(report, cookie, "https://evil.test")).status).toBe(403);
    expect((await submit(report)).status).toBe(204);
    expect((await submit(report)).status).toBe(204);
    const rows = env.DB.raw.prepare("SELECT * FROM editor_diagnostics").all();
    expect(rows).toEqual([{ day: new Date().toISOString().slice(0, 10), ...report, count: 2 }]);
    expect(env.DB.raw.prepare("SELECT * FROM daily_stats WHERE name LIKE '%editor-diagnostics%'").all()).toEqual([]);
  });
  it("rejects arbitrary text, invalid values, oversized reports and malformed UX data", async () => {
    for (const bad of [{ ...report, message: "private" }, { ...report, build: "https://evil.test" }, { ...report, kind: "secret" }, { ...report, line: -1 }, { ...report, stage: "ux-save-success" }, { ...report, stage: "server-other" }, { ...report, status: 200 }]) {
      expect((await submit(bad)).status).toBe(400);
    }
    expect((await submit({ ...report, message: "x".repeat(2000) })).status).toBe(413);
    expect(env.DB.raw.prepare("SELECT * FROM editor_diagnostics").all()).toEqual([]);
  });
  it("limits volume, prunes old days and keeps UX counters separate", async () => {
    expect((await submit(report)).status).toBe(204);
    env.DB.raw.prepare("UPDATE editor_diagnostics SET count = ?").run(DAILY_DIAGNOSTIC_CAP);
    expect((await submit(report)).status).toBe(429);
    const ux = { ...report, stage: "ux-save-success", kind: "unknown", line: 0, col: 0, duration: 4 };
    expect((await submit(ux)).status).toBe(204);
    env.DB.raw.exec("UPDATE editor_diagnostics SET day = '2000-01-01'");
    expect((await submit(report)).status).toBe(204);
    expect(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM editor_diagnostics").get()).toEqual({ n: 1 });
  });
  it("shows only admins the aggregated UX and errors", async () => {
    const token = await inviteLink(env, cookie);
    const member = await join(env, token, "member", "password for testing");
    expect((await call(env, "GET", "/admin/diagnostics", { cookie: member.cookie })).status).toBe(404);
    expect((await call(env, "GET", "/admin/diagnostics")).status).toBe(303);
    expect((await submit(report)).status).toBe(204);
    const res = await call(env, "GET", "/admin/diagnostics", { cookie });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("UX signals");
    expect(html).toContain("TypeError");
    expect(html).toContain("3:400");
  });
  it("accepts finite HTML UX events but no source or identity payload",async()=>{
    const ux={...report,stage:"ux-html-edit-applied",kind:"unknown",line:0,col:0,duration:0};
    expect((await submit(ux)).status).toBe(204);
    expect((await submit({...ux,source:"<p>private</p>"})).status).toBe(400);
    expect((await submit({...ux,stage:"ux-html-private-element"})).status).toBe(400);
    const response=await call(env,"GET","/admin/diagnostics",{cookie});
    expect(await response.text()).toContain("HTML visual edit completion");
  });
  it("extracts only same-origin editor bundle positions", () => {
    expect(editorPosition(`TypeError: secrets\n at x (${SITE}/static/editor.js?v=1:3:400)`, SITE)).toEqual({ line: 3, col: 400 });
    expect(editorPosition("at https://evil.test/static/editor.js:1:2", SITE)).toEqual({ line: 0, col: 0 });
    expect(editorPosition(`at ${SITE}.evil.test/static/editor.js:1:2`, SITE)).toEqual({ line: 0, col: 0 });
  });
  it("groups caught server errors without their message or path", async () => {
    await recordServerDiagnostic(env.DB, Math.floor(Date.now() / 1000), "/u/private-name", new TypeError("private text"));
    const rows = env.DB.raw.prepare("SELECT stage, kind, status FROM editor_diagnostics").all();
    expect(rows).toEqual([{ stage: "server-other", kind: "TypeError", status: 500 }]);
  });
});
