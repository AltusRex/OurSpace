/** Checks for the profile details a member types in: display name, headline and mood. */
import type { D1Database } from "../shared/d1.js";
import { hustleCheck } from "../shared/hustle.js";
import { loadBlocklist } from "./profile-api.js";

export const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

export function cleanDisplayName(raw: string): string | null {
  const name = raw.replace(CONTROL_CHARS, "").replace(/\s+/g, " ").trim();
  return name.length >= 1 && [...name].length <= 40 ? name : null;
}

/** One line of plain text: control characters out, runs of spaces folded. */
export const cleanLine = (s: string) => s.replace(CONTROL_CHARS, "").replace(/\s+/g, " ").trim();

export type DetailsCheck = { ok: true; name: string; headline: string; mood: string } | { ok: false; error: string };

export async function checkDetails(db: D1Database, draft: { displayName: string; headline: string; mood: string }): Promise<DetailsCheck> {
  const name = cleanDisplayName(draft.displayName);
  if (!name) return { ok: false, error: "Choose a display name of 1 to 40 characters." };
  const headline = cleanLine(draft.headline), mood = cleanLine(draft.mood);
  if ([...headline].length > 160 || [...mood].length > 60) return { ok: false, error: "Headlines can have up to 160 characters and moods up to 60." };
  const blocked = await loadBlocklist(db);
  for (const [label, value] of [["Display name", name], ["Headline", headline], ["Mood", mood]]) {
    const why = hustleCheck(value, blocked);
    if (why) return { ok: false, error: `${label} ${why}. OurSpace is hustle-free.` };
  }
  return { ok: true, name, headline, mood };
}
