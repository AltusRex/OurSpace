/**
 * Connected scripts ("spaces"). A host profile declares a shared space in a script header, and
 * friends' profiles join it with a member script:
 *
 *   --@space starboard board        (on the host: opens a shared board named "starboard")
 *   --@join altusrex/starboard      (on a friend's page: uses AltusRex's board)
 *
 * The header lines are the whole list of what a script may touch. The engine refuses space()
 * calls the header didn't declare, the frame checks again, and the server only accepts writes
 * from paired profiles, attributed to the signed-in visitor who pressed Join. Lua never learns
 * who the visitor is.
 */

/** The space types the platform runs. Phase 1 has the scoreboard only. */
export const SPACE_KINDS = ["board"] as const;
export type SpaceKind = (typeof SPACE_KINDS)[number];

export const SPACE_NAME = /^[a-z][a-z0-9-]{0,31}$/;
export const USER_NAME = /^[a-z0-9_]{3,20}$/;
/** A space as a script names it: "starboard" (the profile's own) or "altusrex/starboard". */
export const SPACE_REF = /^(?:([a-z0-9_]{3,20})\/)?([a-z][a-z0-9-]{0,31})$/;

export interface HostedSpace {
  name: string;
  kind: string;
}

export interface JoinedSpace {
  host: string;
  name: string;
}

export interface SpaceTags {
  /** Spaces this script opens on its own profile (`--@space name kind`). */
  hosts: HostedSpace[];
  /** Spaces on other profiles (or its own, by full name) this script uses (`--@join host/name`). */
  joins: JoinedSpace[];
}

const HOST_TAG = /^\s*--\s*@space[ \t]+(\S+)(?:[ \t]+(\S+))?/gm;
const JOIN_TAG = /^\s*--\s*@join[ \t]+(\S+)/gm;

/** Reads the space tags at the top of one script. Malformed tags are skipped (see spaceTagProblems). */
export function parseSpaceTags(source: string): SpaceTags {
  const hosts: HostedSpace[] = [];
  const joins: JoinedSpace[] = [];
  for (const m of source.matchAll(HOST_TAG)) {
    const name = m[1].toLowerCase();
    if (SPACE_NAME.test(name) && !hosts.some((h) => h.name === name)) hosts.push({ name, kind: (m[2] ?? "board").toLowerCase() });
  }
  for (const m of source.matchAll(JOIN_TAG)) {
    const ref = SPACE_REF.exec(m[1].toLowerCase());
    if (ref?.[1] && !joins.some((j) => j.host === ref[1] && j.name === ref[2])) joins.push({ host: ref[1], name: ref[2] });
  }
  return { hosts, joins };
}

/** Plain-words problems with a script's space tags, for the editor and the save warnings. */
export function spaceTagProblems(source: string): string[] {
  const out: string[] = [];
  for (const m of source.matchAll(HOST_TAG)) {
    if (!SPACE_NAME.test(m[1].toLowerCase())) out.push(`"--@space ${m[1].slice(0, 40)}": a space name is lowercase letters, digits and dashes, starting with a letter.`);
    else if (m[2] && !(SPACE_KINDS as readonly string[]).includes(m[2].toLowerCase())) out.push(`"--@space ${m[1]} ${m[2].slice(0, 20)}": only "board" spaces exist so far.`);
  }
  for (const m of source.matchAll(JOIN_TAG)) {
    const ref = SPACE_REF.exec(m[1].toLowerCase());
    if (!ref?.[1]) out.push(`"--@join ${m[1].slice(0, 60)}": name the host too, like --@join altusrex/starboard.`);
  }
  return out;
}

/** Every name a script may pass to space(): its own spaces by short name, joined ones by full name. */
export function declaredSpaceNames(tags: SpaceTags): Set<string> {
  const names = new Set<string>();
  for (const h of tags.hosts) names.add(h.name);
  for (const j of tags.joins) names.add(`${j.host}/${j.name}`);
  return names;
}

/** All tags across several scripts (the profile script and box scripts), without repeats. */
export function mergeSpaceTags(sources: string[]): SpaceTags {
  const hosts: HostedSpace[] = [];
  const joins: JoinedSpace[] = [];
  for (const src of sources) {
    const t = parseSpaceTags(src);
    for (const h of t.hosts) if (!hosts.some((x) => x.name === h.name)) hosts.push(h);
    for (const j of t.joins) if (!joins.some((x) => x.host === j.host && x.name === j.name)) joins.push(j);
  }
  return { hosts, joins };
}
