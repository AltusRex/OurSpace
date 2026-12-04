import { beforeEach, describe, expect, it } from "vitest";
import site from "../../server/site/index.js";
import { cleanMp3, audioRange } from "../../server/shared/audio.js";
import { TOTAL_AUDIO_BUDGET } from "../../server/site/audio.js";
import { loadSettings } from "../../server/shared/settings.js";
import { BOOT, call, fetchContent, inviteLink, join, makeEnv, saveLayout, SITE, type Env } from "./harness.js";

let env: Env, cookie: string;
beforeEach(async () => { env = makeEnv(); ({ cookie } = await join(env, BOOT, "owner", "password for testing", "Original")); });
const layout = { version: 1, containers: [{ id: "me", type: "header" }] };

describe("profile details", () => {
  it("updates the profile and account name without replacing the layout or login", async () => {
    expect((await saveLayout(env, cookie, layout)).status).toBe(200);
    const before = env.DB.raw.prepare("SELECT layout_json, compiled_json, updated_at FROM profiles WHERE user_id=1").get();
    const form = { display_name: " New Name ", headline: "<b>Literal text</b>", mood: "Creative" };
    expect((await call(env, "POST", "/settings/profile", { cookie, origin: "https://evil.test", form })).status).toBe(403);
    expect((await call(env, "POST", "/settings/profile", { cookie, form })).status).toBe(303);
    expect(env.DB.raw.prepare("SELECT layout_json, compiled_json, updated_at FROM profiles WHERE user_id=1").get()).toEqual(before);
    expect(env.DB.raw.prepare("SELECT username, display_name FROM users WHERE id=1").get()).toEqual({ username: "owner", display_name: "New Name" });
    const api = await (await call(env, "GET", "/api/profile", { cookie })).json() as { data: { user: { name: string; headline: string; mood: string } } };
    expect(api.data.user).toMatchObject({ name: "New Name", headline: "<b>Literal text</b>", mood: "Creative" });
    const html = await (await call(env, "GET", "/settings/profile", { cookie })).text();
    expect(html).not.toContain('<b>Literal text</b>');
    expect(html).toContain('value="New Name"');
  });
  it("rejects invalid lengths and hustle text while permitting blank optional fields", async () => {
    for (const form of [{ display_name: " ", headline: "", mood: "" }, { display_name: "Okay", headline: "x".repeat(161), mood: "" }, { display_name: "Okay", headline: "Buy my merch", mood: "" }]) expect((await call(env, "POST", "/settings/profile", { cookie, form })).status).toBe(400);
    expect((await call(env, "POST", "/settings/profile", { cookie, form: { display_name: "Okay", headline: "", mood: "" } })).status).toBe(303);
  });
});

// Two syntactically complete MPEG-1 Layer III frames, 128 kbps, 44.1 kHz, no padding.
function mp3() { const b = new Uint8Array(834); for (const n of [0,417]) b.set([0xff,0xfb,0x90,0], n); return b; }
async function upload(bytes: Uint8Array<ArrayBuffer>, session = cookie, rights = true) {
  const f = new FormData(); f.set("file", new Blob([bytes], {type:"audio/mpeg"}), "private-filename.mp3"); f.set("title", "My track"); if (rights) f.set("rights", "on");
  return site.fetch(new Request(SITE + "/audio/upload", { method: "POST", headers: { Cookie: session, Origin: SITE }, body: f }), env.siteEnv);
}
describe("audio library", () => {
  const changeLimits = (form: Record<string, string>, session = cookie, origin = SITE) => call(env, "POST", "/admin/media-settings", { cookie: session, origin, form });
  it("restricts media settings to admins, clamps ranges, and keeps script settings separate", async () => {
    const other = await join(env,await inviteLink(env,cookie),"other","password for testing");
    expect((await changeLimits({audio_max_tracks:"2"},other.cookie)).status).toBe(404);
    expect((await changeLimits({audio_max_tracks:"2"},cookie,"https://evil.test")).status).toBe(403);
    await call(env,"POST","/admin/settings",{cookie,form:{scripting_enabled:"1",script_max_kb:"32"}});
    expect((await changeLimits({audio_uploads_enabled:"1",audio_max_tracks:"999",audio_max_mib:"999",audio_budget_mib:"99999"})).status).toBe(303);
    expect((await loadSettings(env.DB)).audio).toMatchObject({enabled:true,maxTracks:20,maxMiB:16,budgetMiB:2048});
    expect((await loadSettings(env.DB)).raw.script_max_kb).toBe(32);
    await call(env,"POST","/admin/settings",{cookie,form:{scripting_enabled:"1"}});
    expect((await loadSettings(env.DB)).audio.maxTracks).toBe(20);
    const page=await (await call(env,"GET","/admin",{cookie})).text();
    expect(page).toContain("Media limits"); expect(page).toContain("Audio storage:"); expect(page).toContain("pending reservations");
  });
  it("applies adjusted limits without deleting existing audio, even when uploads are disabled", async () => {
    expect((await upload(mp3())).status).toBe(303);
    expect((await upload(mp3())).status).toBe(303);
    const urls = await (await call(env,"GET","/api/audio",{cookie})).json() as {url:string}[];
    await changeLimits({audio_uploads_enabled:"1",audio_max_tracks:"1",audio_max_mib:"1",audio_budget_mib:"1"});
    expect((await upload(mp3())).status).toBe(409);
    expect((await upload(new Uint8Array(1024*1024+1))).status).toBe(413);
    const page=await (await call(env,"GET","/audio",{cookie})).text(); expect(page).toContain("2/1"); expect(page).toContain("1 MiB each");
    await changeLimits({audio_max_tracks:"1",audio_max_mib:"1",audio_budget_mib:"1"});
    expect((await upload(mp3())).status).toBe(503);
    expect((await fetchContent(env,urls[0].url)).status).toBe(200);
    expect((await call(env,"POST","/audio/1/delete",{cookie})).status).toBe(303);
    expect((await call(env,"GET","/audio",{cookie})).status).toBe(200);
  });
  it("enforces reduced shared budget, including pending reservations", async () => {
    await changeLimits({audio_uploads_enabled:"1",audio_max_tracks:"5",audio_max_mib:"8",audio_budget_mib:"1"});
    env.DB.raw.prepare("INSERT INTO audio_tracks(user_id,object_key,title,bytes,created_at) VALUES(1,?,?,?,0)").run("audio/reservation.mp3","Reserved",1024*1024);
    expect((await upload(mp3())).status).toBe(409);
    const page=await (await call(env,"GET","/admin",{cookie})).text(); expect(page).toContain("100.0%"); expect(page).toContain("1 pending reservations");
  });
  it("strips tags and rejects non-MP3 or malformed files", () => {
    const raw = new Uint8Array(10 + 5 + 834 + 128); raw.set([73,68,51,3,0,0,0,0,0,5]); raw.set(mp3(),15); raw.set([84,65,71],849);
    expect(cleanMp3(raw)).toEqual(mp3()); expect(cleanMp3(mp3().slice(0,-1))).toBeNull(); expect(cleanMp3(new TextEncoder().encode("<html>bad</html>"))).toBeNull();
    expect(audioRange("bytes=-10", 834)).toEqual({offset:824,length:10}); expect(audioRange("bytes=0-2,4-8",834)).toBe(false);
  });
  it("uploads, exposes only owned references, supports range and removes published bytes", async () => {
    expect((await upload(mp3(),cookie,false)).status).toBe(400);
    expect((await upload(new TextEncoder().encode("<script>"))).status).toBe(415);
    expect((await upload(mp3())).status).toBe(303);
    const tracks = await (await call(env,"GET","/api/audio",{cookie})).json() as {ref:string,url:string,title:string}[];
    expect(tracks).toHaveLength(1); expect(tracks[0].title).toBe("My track"); expect(tracks[0].url).not.toContain("private-filename");
    const audioLayout = {version:1,containers:[{id:"music",type:"music-player",props:{track:tracks[0].ref}}]};
    expect((await saveLayout(env,cookie,audioLayout)).status).toBe(200);
    const compiled = env.DB.raw.prepare("SELECT compiled_json FROM profiles WHERE user_id=1").get() as {compiled_json:string}; expect(compiled.compiled_json).toContain(tracks[0].url);
    const other = await join(env,await inviteLink(env,cookie),"other","password for testing");
    expect(await (await call(env,"GET","/api/audio",{cookie:other.cookie})).json()).toEqual([]);
    await saveLayout(env,other.cookie,audioLayout);
    expect((env.DB.raw.prepare("SELECT compiled_json FROM profiles WHERE user_id=2").get() as {compiled_json:string}).compiled_json).not.toContain(tracks[0].url);
    const res = await fetchContent(env,tracks[0].url,{headers:{Range:"bytes=5-10"}}); expect(res.status).toBe(206); expect(res.headers.get("Content-Range")).toBe("bytes 5-10/834"); expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff"); expect((await res.arrayBuffer()).byteLength).toBe(6);
    expect((await call(env,"POST","/audio/1/delete",{cookie:other.cookie})).status).toBe(404);
    expect((await call(env,"POST","/audio/1/delete",{cookie})).status).toBe(303); expect((await fetchContent(env,tracks[0].url)).status).toBe(404);
  });
  it("publishes a pasted owned library URL directly, without a second Worker fetch", async () => {
    expect((await upload(mp3())).status).toBe(303);
    const [track] = await (await call(env,"GET","/api/audio",{cookie})).json() as {ref:string,url:string,title:string}[];
    let externalFetches=0;
    // A browser can play the content URL, even if a Worker-to-Worker HTTP fetch is unavailable.
    env.siteEnv.FETCH=async()=>{externalFetches++;return new Response("unavailable",{status:403});};
    const audioLayout=(url:string)=>({version:1,containers:[{id:"music",type:"music-player",props:{track:url,song:"My track"}}]});
    for(const url of [track.ref,track.url,track.url+"?download=1"]) {
      const saved=await saveLayout(env,cookie,audioLayout(url));
      expect(saved.status).toBe(200);
      expect(saved.body.diagnostics).toEqual([]);
      const compiled=JSON.parse((env.DB.raw.prepare("SELECT compiled_json FROM profiles WHERE user_id=1").get() as {compiled_json:string}).compiled_json);
      expect(compiled.containers[0].props.track).toBe(track.url);
      const profile=await (await call(env,"GET","/u/owner",{cookie})).text();
      const frame=/<iframe class="profile-frame" src="([^"]+)"/.exec(profile)![1].replace(/&#38;/g,"&");
      const rendered=await fetchContent(env,frame);
      expect(rendered.status).toBe(200);
      expect(await rendered.text()).toContain('src="'+track.url+'"');
      const audio=await fetchContent(env,track.url,{headers:{Range:"bytes=0-416"}});
      expect(audio.status).toBe(206);
      expect(audio.headers.get("Content-Type")).toBe("audio/mpeg");
      // Opened directly, the browser's player may load it, but nothing else: no scripts, no framing.
      expect(audio.headers.get("Content-Security-Policy")).toBe("default-src 'none'; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'");
      expect(audio.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(new Uint8Array(await audio.arrayBuffer())).toEqual(mp3().slice(0,417));
    }
    const other=await join(env,await inviteLink(env,cookie),"other","password for testing");
    const rejected=await saveLayout(env,other.cookie,audioLayout(track.url));
    expect(rejected.body.diagnostics?.some(d=>d.message.includes("couldn't be copied"))).toBe(true);
    expect((env.DB.raw.prepare("SELECT compiled_json FROM profiles WHERE user_id=2").get() as {compiled_json:string}).compiled_json).not.toContain(track.url);
    await call(env,"POST","/audio/1/delete",{cookie});
    const gone=await saveLayout(env,cookie,audioLayout(track.url));
    expect(gone.body.diagnostics?.some(d=>d.message.includes("couldn't be copied"))).toBe(true);
    expect(externalFetches).toBe(0);
  });
  it("atomically limits members to five tracks", async () => {
    for(let n=0;n<5;n++) expect((await upload(mp3())).status).toBe(303);
    expect((await upload(mp3())).status).toBe(409);
  });
  it("enforces the shared byte budget even across members", async () => {
    const other = await join(env,await inviteLink(env,cookie),"other","password for testing");
    env.DB.raw.prepare("INSERT INTO audio_tracks(user_id,object_key,title,bytes,created_at) VALUES(1,?,?,?,0)").run("audio/reservation.mp3","Reserved",TOTAL_AUDIO_BUDGET);
    expect((await upload(mp3(),other.cookie)).status).toBe(409);
  });
});
