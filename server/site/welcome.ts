/**
 * "Make it yours": the first-run setup. A short form (name, a few lines about you, what you're
 * into) and a look to start from. The answers go straight into the look's boxes, so a new
 * member's profile goes live filled in, not with sample text. "Start from scratch" in the editor
 * runs it again.
 *
 * The stock looks live here and nowhere else in the member's editor.
 */
import { PRESETS, withName } from "../../playground/presets.js";
import { STOCK_HTML } from "../../playground/stock.js";
import { isCustomBox, stockHtml } from "../../src/steal.js";
import type { ContainerInstance, Layout } from "../../src/model.js";
import { canScript, loadSettings } from "../shared/settings.js";
import { html, type Html } from "../shared/html.js";
import { getCookie, readForm, redirect } from "../shared/http.js";
import { PICTURE } from "../shared/profile-data.js";
import { page, type Ctx } from "./context.js";
import { checkDetails, CONTROL_CHARS } from "./details.js";
import { PRESET_BLURBS, presetSwatches } from "./editor/preview.js";
import { saveProfile } from "./profile-api.js";
import type { SessionUser } from "./session.js";
import { page as layoutPage } from "./views.js";

/** The looks offered, in order. Classic comes first and is the one we recommend. */
export const WELCOME_LOOKS = ["classic", "emo", "neon", "rainy", "hacker", "pro", "free", "grid"].filter((k) => Object.hasOwn(PRESETS, k));
export const RECOMMENDED_LOOK = "classic";

/** Short names for the look cards (the presets' labels are written for the playground). */
const LOOK_NAMES: Record<string, string> = {
  classic: "Classic",
  emo: "Scene kid",
  neon: "Neon pop",
  rainy: "Rainy day",
  hacker: "Hacker",
  pro: "Pro gamer",
  free: "Drag anywhere",
  grid: "Tidy grid",
};

/** One line per look card. Sample songs and videos aren't carried over, so these don't promise them. */
const LOOK_BLURBS: Record<string, string> = {
  classic: "Blue title bars, orange accents, two columns. Where everyone started.",
  emo: "Black, pink and glitter.",
  neon: "Bright pink and blue on dark.",
  rainy: "Soft and grey, for late-night playlists.",
  hacker: "Green text on black, like a terminal.",
  pro: "Dark, loud and green.",
  free: "Drag boxes anywhere, tilt them and stack them.",
  grid: "A tidy grid of boxes you resize by dragging.",
};

export const INTEREST_KEYS = ["general", "music", "movies", "television", "books", "heroes"] as const;
type InterestKey = (typeof INTEREST_KEYS)[number];
const INTEREST_LABELS: Record<InterestKey, string> = {
  general: "Things I like",
  music: "Music",
  movies: "Movies",
  television: "TV",
  books: "Books",
  heroes: "Heroes",
};

export interface WelcomeAnswers {
  about: string;
  meet: string;
  interests: Partial<Record<InterestKey, string>>;
}

const LONG_MAX = 1000;
const SHORT_MAX = 200;

/** Plain text from a textarea: control characters out (newlines kept), trimmed, capped. */
function cleanText(raw: string, max: number): string {
  const text = raw.replace(/\r\n?/g, "\n").replace(/[^\S\n]+/g, " ").split("\n").map((l) => l.replace(CONTROL_CHARS, "").trim()).join("\n");
  return [...text.replace(/\n{3,}/g, "\n\n").trim()].slice(0, max).join("");
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Plain text as the HTML a blurbs box holds: a paragraph per blank-line block, <br> per line. */
export function textToHtml(text: string): string {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

export function readAnswers(form: URLSearchParams): WelcomeAnswers {
  const interests: Partial<Record<InterestKey, string>> = {};
  for (const k of INTEREST_KEYS) {
    const v = cleanText(form.get(k) ?? "", SHORT_MAX).replace(/\n+/g, ", ");
    if (v) interests[k] = v;
  }
  return { about: cleanText(form.get("about") ?? "", LONG_MAX), meet: cleanText(form.get("meet") ?? "", LONG_MAX), interests };
}

const isExampleLink = (c: ContainerInstance) =>
  JSON.stringify(c.props ?? {}).includes("example.org") || JSON.stringify(c.props ?? {}).includes("example.com");

/**
 * The chosen look, ready to save for this member: their answers in its About me and Interests
 * boxes, and none of the playground's sample media (a pretend song, a stand-in photo, a video and
 * links that aren't theirs). Blank answers keep the look's own friendly text.
 */
export function starterLayout(look: string, name: string, answers: WelcomeAnswers): Layout {
  const key = WELCOME_LOOKS.includes(look) ? look : RECOMMENDED_LOOK;
  const base = JSON.parse(JSON.stringify(PRESETS[key].layout).replace(/"media:song"/g, '""')) as Layout;
  const anyInterest = INTEREST_KEYS.some((k) => answers.interests[k]);
  let sawBlurbs = false;
  let sawInterests = false;

  const tidy = (list: ContainerInstance[]): ContainerInstance[] =>
    list.flatMap((c): ContainerInstance[] => {
      if (c.type === "image" && c.props?.src === "media:me") return [];
      if (c.type === "embed") return [];
      if (c.type === "links" && isExampleLink(c)) return [];
      const props = c.props ? { ...c.props } : undefined;
      if (c.type === "music-player" && props) Object.assign(props, { song: "", artist: "" });
      if (c.type === "blurbs" && props) {
        sawBlurbs = true;
        if (answers.about) props.aboutMe = textToHtml(answers.about);
        if (answers.meet) props.meet = textToHtml(answers.meet);
      }
      if (c.type === "interests" && props) {
        sawInterests = true;
        // Once they've told us anything, the look's sample interests would read as theirs.
        if (anyInterest) for (const k of INTEREST_KEYS) props[k] = answers.interests[k] ?? "";
      }
      return [{ ...c, ...(props ? { props } : {}), ...(c.children ? { children: tidy(c.children) } : {}) }];
    });

  const layout: Layout = { ...base, containers: tidy(base.containers) };
  const extra: ContainerInstance[] = [];
  if (!sawBlurbs && (answers.about || answers.meet)) {
    extra.push({ id: "about", type: "blurbs", props: { aboutMe: textToHtml(answers.about), meet: textToHtml(answers.meet) } });
  }
  if (!sawInterests && anyInterest) {
    extra.push({ id: "likes", type: "interests", props: Object.fromEntries(INTEREST_KEYS.map((k) => [k, answers.interests[k] ?? ""])) });
  }
  if (extra.length) layout.containers = [...layout.containers, ...placeBelow(layout, extra)];
  return withName(layout, name);
}

/** Boxes added to a look that lacked them go under everything else, in that look's own terms. */
function placeBelow(layout: Layout, boxes: ContainerInstance[]): ContainerInstance[] {
  const mode = (layout.canvas as { mode?: string } | undefined)?.mode;
  const taken = new Set(JSON.stringify(layout).match(/"id":"[^"]+"/g) ?? []);
  const fresh = (id: string) => {
    let n = 2;
    let out = id;
    while (taken.has(`"id":"${out}"`)) out = `${id}-${n++}`;
    taken.add(`"id":"${out}"`);
    return out;
  };
  if (mode === "free") {
    let y = Math.max(0, ...layout.containers.map((c) => { const p = c.placement as { y?: number; h?: number } | undefined; return (p?.y ?? 0) + (p?.h ?? 0); })) + 24;
    return boxes.map((b) => {
      const out = { ...b, id: fresh(b.id), placement: { x: 0, y, w: 600, h: 260 } };
      y += 284;
      return out;
    });
  }
  if (mode === "grid") {
    let row = Math.max(1, ...layout.containers.map((c) => { const p = c.placement as { row?: number; rowSpan?: number } | undefined; return (p?.row ?? 1) + (p?.rowSpan ?? 1); }));
    return boxes.map((b) => {
      const out = { ...b, id: fresh(b.id), placement: { col: 1, row, colSpan: 12, rowSpan: 5 } };
      row += 5;
      return out;
    });
  }
  return boxes.map((b) => ({ ...b, id: fresh(b.id) }));
}

/* ---------------------------------------------------------------- starter profiles */

const squash = (s: unknown) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim() : "");
const PRESET_LAYOUTS = Object.values(PRESETS).map((p) => p.layout);
const STOCK_CSS = new Set(PRESET_LAYOUTS.map((l) => squash(l.css)));
const STOCK_THEMES = new Set(PRESET_LAYOUTS.map((l) => JSON.stringify(l.theme ?? {})));
/** Every template's About me and Who I'd like to meet text, as patterns ({name} = any name). */
const STOCK_BLURBS = stockHtml([{ containers: PRESET_LAYOUTS.flatMap((l) => collectBlurbs(l.containers)) }]);
const STOCK_INTERESTS = new Set<string>();
for (const l of PRESET_LAYOUTS) visit(l.containers, (b) => { if (b.type === "interests") for (const k of INTEREST_KEYS) if (squash(b.props?.[k])) STOCK_INTERESTS.add(squash(b.props?.[k])); });

function visit(list: ContainerInstance[] | undefined, fn: (b: ContainerInstance) => void, depth = 0): void {
  if (!Array.isArray(list) || depth > 8) return;
  for (const b of list) {
    if (!b || typeof b !== "object") continue;
    fn(b);
    visit(b.children, fn, depth + 1);
  }
}

/** Template blurbs as stand-in Custom boxes, so stockHtml can turn them into patterns. */
function collectBlurbs(list: ContainerInstance[]): ContainerInstance[] {
  const out: ContainerInstance[] = [];
  visit(list, (b) => {
    if (b.type !== "blurbs") return;
    for (const k of ["aboutMe", "meet"]) if (typeof b.props?.[k] === "string") out.push({ id: "x", type: "box", props: { html: b.props[k] } });
  });
  return out;
}

const stockBlurb = (v: unknown) => {
  const t = squash(v);
  return !t || STOCK_BLURBS.exact.has(t) || STOCK_BLURBS.patterns.some((re) => re.test(t));
};

/**
 * Whether a member's profile is still a starter: never designed, or a stock look nobody has
 * made their own yet (no words of their own in About me or Interests, no custom boxes or
 * scripts, and the look's own CSS and colours). These members get nudged to "Make it yours";
 * anyone who has customized their page doesn't.
 */
export function isStarterProfile(layoutJson: string | null | undefined): boolean {
  if (!layoutJson) return true;
  let layout: Layout;
  try {
    layout = JSON.parse(layoutJson) as Layout;
  } catch {
    return true;
  }
  if (!layout || !Array.isArray(layout.containers)) return true;
  if (squash(layout.script)) return false;
  if (squash(layout.css) && !STOCK_CSS.has(squash(layout.css))) return false;
  if (layout.theme && Object.keys(layout.theme).length && !STOCK_THEMES.has(JSON.stringify(layout.theme))) return false;
  let own = false;
  visit(layout.containers, (b) => {
    if (own) return;
    if (isCustomBox(b, STOCK_HTML)) own = true;
    else if (b.type === "blurbs" && (!stockBlurb(b.props?.aboutMe) || !stockBlurb(b.props?.meet))) own = true;
    else if (b.type === "interests" && INTEREST_KEYS.some((k) => squash(b.props?.[k]) && !STOCK_INTERESTS.has(squash(b.props?.[k])))) own = true;
  });
  return !own;
}

/* ---------------------------------------------------------------- page */

export interface WelcomeValues {
  displayName: string;
  headline: string;
  mood: string;
  about: string;
  meet: string;
  look: string;
  interests: Partial<Record<InterestKey, string>>;
}

function swatch(key: string): Html {
  const colors = presetSwatches(PRESETS[key].layout);
  const w = 100 / Math.max(1, colors.length);
  // SVG fills, not inline styles: the site's CSP has no 'unsafe-inline' for styles.
  return html`<svg class="look-swatch" viewBox="0 0 100 20" preserveAspectRatio="none" aria-hidden="true">${colors.map(
    (c, i) => html`<rect x="${String(i * w)}" y="0" width="${String(w + 0.5)}" height="20" fill="${c}"/>`,
  )}</svg>`;
}

export function welcomePage(user: SessionUser, v: WelcomeValues, again: boolean, error?: string): Html {
  const field = (id: string, label: string, value: string, max: number, hint = "") =>
    html`<label for="w-${id}">${label}${hint ? html` <span class="hint">${hint}</span>` : ""}</label><input type="text" id="w-${id}" name="${id}" value="${value}" maxlength="${String(max)}">`;
  return layoutPage(
    "Make it yours",
    user,
    html`<section class="panel welcome"><h1>${again ? "Start from scratch" : `Make it yours, ${user.display_name}!`}</h1><div class="body">
${error ? html`<p class="error" role="alert">${error}</p>` : ""}
<p>${again ? "Answer a few questions and pick a new look. We'll build a fresh profile from your answers." : "Answer a few questions and pick a look. We'll build your profile from your answers, and you can change anything later."}</p>
<form method="post" action="/welcome" class="welcome-form">
<fieldset><legend>1. About you</legend>
<label for="w-display_name">Display name</label><input type="text" id="w-display_name" name="display_name" value="${v.displayName}" maxlength="40" required>
${field("headline", "Headline", v.headline, 160, "(a line under your name)")}
${field("mood", "Mood", v.mood, 60, "(like “sleepy” or “stoked”)")}
<label for="w-about">About me</label><textarea id="w-about" name="about" maxlength="${String(LONG_MAX)}" rows="4" placeholder="A few lines about you">${v.about}</textarea>
<label for="w-meet">Who I'd like to meet</label><textarea id="w-meet" name="meet" maxlength="${String(LONG_MAX)}" rows="2" placeholder="Old friends, new friends, people with good taste in music…">${v.meet}</textarea>
</fieldset>
<fieldset><legend>2. What you're into <span class="hint">(skip any you like)</span></legend>
${INTEREST_KEYS.map((k) => field(k, INTEREST_LABELS[k], v.interests[k] ?? "", SHORT_MAX))}
</fieldset>
<fieldset><legend>3. Pick a look</legend>
<div class="look-choices">${WELCOME_LOOKS.map(
      (key) => html`<label class="look-choice"><input type="radio" name="look" value="${key}"${v.look === key ? html` checked` : ""}>
<span class="look-card">${swatch(key)}<b>${LOOK_NAMES[key] ?? PRESETS[key].label}${key === RECOMMENDED_LOOK ? html` <span class="tag">Recommended</span>` : ""}</b><span class="blurb">${LOOK_BLURBS[key] ?? PRESET_BLURBS[key] ?? ""}</span></span></label>`,
    )}</div>
</fieldset>
${again ? html`<p class="warn"><b>Heads up:</b> this replaces your current design. Your photos, friends, comments and blog stay.</p>` : ""}
<button type="submit">${again ? "Build my new profile" : "Make my profile"}</button>${again ? html` <a href="/edit">Never mind</a>` : ""}
</form>
</div></section>`,
  );
}

/* ---------------------------------------------------------------- routes */

export async function welcomeGet(ctx: Ctx, u: SessionUser): Promise<Response> {
  const row = await ctx.db.prepare("SELECT headline, mood, layout_json IS NOT NULL AS designed FROM profiles WHERE user_id = ?").bind(u.id).first<{ headline: string | null; mood: string | null; designed: number }>();
  const values: WelcomeValues = { displayName: u.display_name, headline: row?.headline ?? "", mood: row?.mood ?? "", about: "", meet: "", look: RECOMMENDED_LOOK, interests: {} };
  return page(welcomePage(u, values, !!row?.designed));
}

export async function welcomePost(ctx: Ctx, u: SessionUser): Promise<Response> {
  const form = await readForm(ctx.req);
  const designed = !!(await ctx.db.prepare("SELECT 1 AS x FROM profiles WHERE user_id = ? AND layout_json IS NOT NULL").bind(u.id).first());
  if (!form) return page(welcomePage(u, { displayName: u.display_name, headline: "", mood: "", about: "", meet: "", look: RECOMMENDED_LOOK, interests: {} }, designed, "That form didn't come through. Try again."), 400);
  const answers = readAnswers(form);
  const look = form.get("look") ?? RECOMMENDED_LOOK;
  const values: WelcomeValues = {
    displayName: form.get("display_name") ?? "",
    headline: form.get("headline") ?? "",
    mood: form.get("mood") ?? "",
    about: answers.about,
    meet: answers.meet,
    look: WELCOME_LOOKS.includes(look) ? look : RECOMMENDED_LOOK,
    interests: answers.interests,
  };
  const fail = (error: string, status = 400) => page(welcomePage(u, values, designed, error), status);
  const checked = await checkDetails(ctx.db, values);
  if (!checked.ok) return fail(checked.error);

  const settings = await loadSettings(ctx.db);
  const layout = starterLayout(values.look, checked.name, answers);
  // No stock look has a script today; this keeps it that way if one ever does.
  if (JSON.stringify(layout).includes('"script"') && !(await canScript(ctx.db, u, settings))) return fail("That look needs scripts, which aren't unlocked for you yet. Pick another.");
  const result = await saveProfile(
    { db: ctx.db, keys: await ctx.keys(), contentOrigin: ctx.env.CONTENT_ORIGIN, fetch: ctx.env.FETCH ?? ((url, init) => fetch(url, init)), now: ctx.now },
    u.id,
    { layout },
    { maxScriptBytes: settings.scriptLimits.maxBytes, maxScripts: settings.scriptLimits.maxScripts, embedsOff: settings.embedsOff },
  );
  if (!result.ok) return fail(result.error, result.status);
  await ctx.db.batch([
    ctx.db.prepare("UPDATE users SET display_name = ? WHERE id = ?").bind(checked.name, u.id),
    ctx.db.prepare("UPDATE profiles SET headline = ?, mood = ? WHERE user_id = ?").bind(checked.headline, checked.mood, u.id),
  ]);
  ctx.track("welcome-done");
  return redirect(`/u/${u.username}?welcome=1`);
}

/* ---------------------------------------------------------------- home checklist */

/** How long a new member sees the "Make it yours" checklist on Home. */
export const CHECKLIST_DAYS = 14;

/** "Not now" on the Home nudge hides it for a while, on this browser. */
const LATER_COOKIE = "__Host-ourspace_setup_later";
const LATER_DAYS = 30;

export function laterPost(): Response {
  return redirect("/", { "Set-Cookie": `${LATER_COOKIE}=1; Path=/; Max-Age=${LATER_DAYS * 86400}; HttpOnly; Secure; SameSite=Lax` });
}

/** Whether this member's profile is still a starter (see isStarterProfile). */
export async function starterProfile(ctx: Ctx, u: SessionUser): Promise<boolean> {
  const row = await ctx.db.prepare("SELECT layout_json FROM profiles WHERE user_id = ?").bind(u.id).first<{ layout_json: string | null }>();
  return isStarterProfile(row?.layout_json);
}

interface Progress {
  layout_json: string | null;
  picture: string | null;
  friends: number;
  bulletins: number;
  comments: number;
  joined: number;
}

/** The first-weeks checklist for Home, or nothing once it's all done or the member isn't new. */
export async function makeItYoursPanel(ctx: Ctx, u: SessionUser): Promise<Html> {
  const p = await ctx.db
    .prepare(
      `SELECT
         (SELECT layout_json FROM profiles WHERE user_id = u.id) AS layout_json,
         ${PICTURE("u")} AS picture,
         (SELECT COUNT(*) FROM friends WHERE user_id = u.id AND status = 'accepted') AS friends,
         (SELECT COUNT(*) FROM bulletins WHERE author_id = u.id) AS bulletins,
         (SELECT COUNT(*) FROM comments WHERE author_id = u.id AND profile_id <> u.id) AS comments,
         u.created_at AS joined
       FROM users u WHERE u.id = ?`,
    )
    .bind(u.id)
    .first<Progress>();
  if (!p) return html``;
  const starter = isStarterProfile(p.layout_json);
  if (ctx.now - p.joined > CHECKLIST_DAYS * 86400) {
    // Past the first weeks, only a profile that's still a starter gets a nudge, and "Not now" hides it.
    if (!starter || getCookie(ctx.req, LATER_COOKIE)) return html``;
    return html`<section class="panel make-it-yours"><h1>Make it yours</h1><div class="body">
<p>Your profile still has the starter look. Answer a few questions and we'll fill it in for you. It takes about two minutes.</p>
<form method="post" action="/welcome/later" class="nudge-actions"><a class="button small" href="/welcome">Make it yours</a> <button type="submit" class="small secondary">Not now</button></form>
</div></section>`;
  }
  const steps: [boolean, string, string][] = [
    [!starter, "Set up your profile", "/welcome"],
    [!!p.picture, "Add a profile picture", "/settings/profile"],
    [p.friends >= 2, "Add a friend", "/people"],
    [p.comments > 0, "Leave someone a comment", "/people"],
    [p.bulletins > 0, "Post a bulletin", "/bulletins"],
  ];
  const done = steps.filter(([ok]) => ok).length;
  if (done === steps.length) return html``;
  return html`<section class="panel make-it-yours"><h1>Make it yours</h1><div class="body">
<p>${done ? `${done} of ${steps.length} done. Nice!` : "A few things to get you started:"}</p>
<ul class="checklist">${steps.map(([ok, label, href]) => (ok ? html`<li class="done"><s>${label}</s></li>` : html`<li><a href="${href}">${label}</a></li>`))}</ul>
</div></section>`;
}
