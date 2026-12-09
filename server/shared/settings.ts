/**
 * Admin-adjustable site settings, stored in the site_settings table. Anything missing falls back
 * to the defaults here, and every value is clamped, so a bad row can't loosen things past a
 * safe range. The admin page edits them; both Workers read them.
 */
import { DEFAULT_SCRIPT_LIMITS, normalizeLimits, type ScriptLimits } from "../../src/script/limits.js";
import { EMBED_PROVIDERS } from "../../src/containers.js";
import type { D1Database } from "./d1.js";

export interface SettingSpec {
  key: string;
  label: string;
  hint: string;
  kind: "number" | "boolean";
  min: number;
  max: number;
  default: number;
}

export const SCRIPT_SETTINGS: SettingSpec[] = [
  { key: "scripting_enabled", label: "Profile scripts run", hint: "Turn off to stop every Lua script on the site at once.", kind: "boolean", min: 0, max: 1, default: 1 },
  { key: "script_unlock_friends", label: "Friends needed to unlock scripting", hint: "For regular members. Admins and inviters can always script. 0 = everyone.", kind: "number", min: 0, max: 500, default: 0 },
  { key: "script_max_kb", label: "Script space per profile (KB)", hint: "All of a profile's scripts together. Checked when a profile is saved.", kind: "number", min: 1, max: 256, default: DEFAULT_SCRIPT_LIMITS.maxBytes / 1024 },
  { key: "script_max_count", label: "Scripts per profile", hint: "The profile script plus scripts on boxes.", kind: "number", min: 1, max: 100, default: DEFAULT_SCRIPT_LIMITS.maxScripts },
  { key: "script_instructions", label: "Lua steps per callback", hint: "How much work one start-up, timer or click may do before it's stopped.", kind: "number", min: 10_000, max: 5_000_000, default: DEFAULT_SCRIPT_LIMITS.instructionsPerCall },
  { key: "script_strikes", label: "Errors before a script pauses", hint: "Callbacks that may fail or run too long.", kind: "number", min: 1, max: 20, default: DEFAULT_SCRIPT_LIMITS.strikes },
  { key: "script_max_timers", label: "Timers at once", hint: "after() and every() timers waiting at the same time.", kind: "number", min: 1, max: 500, default: DEFAULT_SCRIPT_LIMITS.maxTimers },
  { key: "script_memory_mb", label: "Memory per script (MB)", hint: "What one script may keep in memory on a visitor's device. Past it the script is stopped.", kind: "number", min: 1, max: 256, default: DEFAULT_SCRIPT_LIMITS.maxMemoryMB },
  { key: "script_flashes", label: "Flashes per second per box", hint: "Show/hide and colour changes. Keep this at 3 or less to protect people from strobing.", kind: "number", min: 1, max: 10, default: DEFAULT_SCRIPT_LIMITS.flashesPerSecond },
  { key: "script_sounds_per_second", label: "Script sounds per second", hint: "Per profile. Sounds only play after the visitor clicks or presses a key in the profile. 0 = scripts make no sound.", kind: "number", min: 0, max: 30, default: DEFAULT_SCRIPT_LIMITS.soundsPerSecond },
  { key: "score_submits_per_hour", label: "Score submissions per hour", hint: "Per visitor, per profile, and per shared board.", kind: "number", min: 1, max: 1000, default: 30 },
  { key: "spaces_enabled", label: "Connected scripts run", hint: "Shared boards between friends' profiles (--@space and --@join). Turn off to stop every shared board at once; boards are kept.", kind: "boolean", min: 0, max: 1, default: 1 },
  { key: "spaces_per_profile", label: "Shared boards one profile may host", hint: "--@space lines. Extra ones are ignored with a warning on save.", kind: "number", min: 1, max: 20, default: 3 },
  { key: "space_joins_per_profile", label: "Shared boards one profile may join", hint: "--@join lines. Keeps profiles from turning into link farms.", kind: "number", min: 1, max: 50, default: 5 },
  { key: "space_members_max", label: "Friends' profiles per shared board", hint: "How many other profiles may pair with one board.", kind: "number", min: 2, max: 500, default: 25 },
  { key: "space_writes_per_minute", label: "Shared store and counter writes per minute", hint: "Per visitor, per space. Extra writes are refused until the minute is up.", kind: "number", min: 1, max: 600, default: 30 },
  { key: "space_store_rows", label: "Entries per shared store", hint: "All visitors together. A full store refuses new keys; changing your own entries still works.", kind: "number", min: 10, max: 10000, default: 500 },
  { key: "space_value_bytes", label: "Shared store value size (bytes)", hint: "The longest text one store entry may hold.", kind: "number", min: 64, max: 4096, default: 512 },
  { key: "space_poll_seconds", label: "Seconds between shared space refreshes", hint: "How often an open profile asks for fresh store and counter values. Lower is livelier and costs more requests.", kind: "number", min: 5, max: 300, default: 20 },
];

export const MEDIA_SETTINGS: SettingSpec[] = [
  { key: "audio_uploads_enabled", label: "Audio uploads enabled", hint: "Stops new uploads; existing tracks remain playable and removable.", kind: "boolean", min: 0, max: 1, default: 1 },
  { key: "audio_max_tracks", label: "Tracks per member", hint: "Includes pending reservations. Reducing the limit never deletes tracks.", kind: "number", min: 1, max: 20, default: 5 },
  { key: "audio_max_mib", label: "Maximum MP3 upload (MiB)", hint: "Maximum original file size, before metadata removal. Hard ceiling: 16 MiB.", kind: "number", min: 1, max: 16, default: 8 },
  { key: "audio_budget_mib", label: "Shared audio storage budget (MiB)", hint: "Includes pending reservations. Hard ceiling: 2048 MiB; photos share the R2 bucket but have separate limits.", kind: "number", min: 1, max: 2048, default: 512 },
];
/** One on/off switch per embed site. Off hides that site's players on every profile at once. */
export const EMBED_SETTINGS: SettingSpec[] = Object.entries(EMBED_PROVIDERS).map(([name, p]) => ({
  key: `embed_${name}`,
  label: p.label,
  hint: `Players from ${new URL(p.origin).hostname}.`,
  kind: "boolean",
  min: 0,
  max: 1,
  default: 1,
}));
export const SETTINGS = [...SCRIPT_SETTINGS, ...MEDIA_SETTINGS, ...EMBED_SETTINGS];

/** Embed sites switched off in these raw settings. */
export function embedsOffFrom(raw: Record<string, number>): string[] {
  return Object.keys(EMBED_PROVIDERS).filter((name) => raw[`embed_${name}`] === 0);
}

/** frameOrigins without the origins of switched-off embed sites (for the CSP and sandbox). */
export function allowedFrameOrigins(frameOrigins: readonly string[], embedsOff: readonly string[]): string[] {
  if (!embedsOff.length) return [...frameOrigins];
  const on = new Set(Object.entries(EMBED_PROVIDERS).filter(([n]) => !embedsOff.includes(n)).map(([, p]) => p.origin));
  const off = new Set(embedsOff.map((n) => EMBED_PROVIDERS[n]?.origin).filter((o) => o && !on.has(o)));
  return frameOrigins.filter((o) => !off.has(o));
}

export interface SpaceSettings { enabled: boolean; perProfile: number; joinsPerProfile: number; membersMax: number; writesPerMinute: number; storeRows: number; valueBytes: number; pollSeconds: number }

export interface AudioSettings { enabled: boolean; maxTracks: number; maxMiB: number; budgetMiB: number; maxBytes: number; budgetBytes: number }

export interface SiteSettings {
  scriptingEnabled: boolean;
  scriptUnlockFriends: number;
  scriptLimits: ScriptLimits;
  scoreSubmitsPerHour: number;
  spaces: SpaceSettings;
  audio: AudioSettings;
  /** Embed sites an admin switched off. */
  embedsOff: string[];
  raw: Record<string, number>;
}

export function clampSetting(spec: SettingSpec, value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return spec.default;
  return Math.min(spec.max, Math.max(spec.min, spec.kind === "boolean" ? (n ? 1 : 0) : Math.round(n)));
}

export async function loadSettings(db: D1Database, strict = false): Promise<SiteSettings> {
  let rows: { key: string; value: string }[] = [];
  try {
    rows = (await db.prepare("SELECT key, value FROM site_settings").all<{ key: string; value: string }>()).results;
  } catch (error) {
    if (strict) throw error;
    // Before migration 0004 runs, everything is at its default.
  }
  const stored = new Map(rows.map((r) => [r.key, r.value]));
  const raw: Record<string, number> = {};
  for (const spec of SETTINGS) raw[spec.key] = stored.has(spec.key) ? clampSetting(spec, stored.get(spec.key)) : spec.default;
  return {
    scriptingEnabled: raw.scripting_enabled === 1,
    scriptUnlockFriends: raw.script_unlock_friends,
    scriptLimits: normalizeLimits({
      maxBytes: raw.script_max_kb * 1024,
      maxScripts: raw.script_max_count,
      instructionsPerCall: raw.script_instructions,
      strikes: raw.script_strikes,
      maxTimers: raw.script_max_timers,
      flashesPerSecond: raw.script_flashes,
      soundsPerSecond: raw.script_sounds_per_second,
      maxMemoryMB: raw.script_memory_mb,
    }),
    scoreSubmitsPerHour: raw.score_submits_per_hour,
    spaces: { enabled: raw.spaces_enabled === 1, perProfile: raw.spaces_per_profile, joinsPerProfile: raw.space_joins_per_profile, membersMax: raw.space_members_max, writesPerMinute: raw.space_writes_per_minute, storeRows: raw.space_store_rows, valueBytes: raw.space_value_bytes, pollSeconds: raw.space_poll_seconds },
    audio: { enabled: raw.audio_uploads_enabled === 1, maxTracks: raw.audio_max_tracks, maxMiB: raw.audio_max_mib, budgetMiB: raw.audio_budget_mib, maxBytes: raw.audio_max_mib * 1024 * 1024, budgetBytes: raw.audio_budget_mib * 1024 * 1024 },
    embedsOff: embedsOffFrom(raw),
    raw,
  };
}

export async function saveSettings(db: D1Database, values: Record<string, unknown>, now: number): Promise<void> {
  const statements = SETTINGS.filter((s) => s.key in values).map((s) =>
    db
      .prepare("INSERT INTO site_settings (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = ?2, updated_at = ?3")
      .bind(s.key, String(clampSetting(s, values[s.key])), now),
  );
  if (statements.length) await db.batch(statements);
}

/** Whether this member may save a profile script. */
export async function canScript(db: D1Database, user: { id: number; is_admin: number; can_invite: number }, settings: SiteSettings): Promise<boolean> {
  if (user.is_admin || user.can_invite || settings.scriptUnlockFriends <= 0) return true;
  const row = await db.prepare("SELECT COUNT(*) AS n FROM friends WHERE user_id = ? AND status = 'accepted'").bind(user.id).first<{ n: number }>();
  return (row?.n ?? 0) >= settings.scriptUnlockFriends;
}
