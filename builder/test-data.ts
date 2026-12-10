/**
 * The Test data tab: the pretend member the preview shows, editable as JSON, with ready-made
 * scenarios for the cases layouts tend to break on. Saved in this browser, never in the file.
 */
import type { ProfileData } from "../src/model.js";
import { MEDIA, sampleData } from "../playground/offline.js";

const KEY = "ourspace.builder.testdata";

const comment = (i: number, text: string) => ({
  author: `friend_${i}`,
  authorUrl: `#f${i}`,
  picture: `${MEDIA}/pfp/${i % 12}`,
  date: `Dec ${1 + (i % 28)}, 2026 ${1 + (i % 12)}:0${i % 10} PM`,
  text,
});

export const SCENARIOS: { key: string; label: string; make: () => ProfileData }[] = [
  { key: "sample", label: "Sample member", make: sampleData },
  {
    key: "new",
    label: "Brand new member (nothing yet)",
    make: () => {
      const d = sampleData();
      d.user = { ...d.user, name: "newbie", headline: "", mood: "", status: "", online: false };
      d.friends = [];
      d.comments = [];
      d.blog = [];
      return d;
    },
  },
  {
    key: "busy",
    label: "Popular (40 friends, 100 comments)",
    make: () => {
      const d = sampleData();
      d.friends = Array.from({ length: 40 }, (_, i) => ({ name: `friend_${i + 1}`, url: `#f${i}`, picture: `${MEDIA}/pfp/${i % 12}` }));
      d.comments = Array.from({ length: 100 }, (_, i) => comment(i, i % 7 ? "thanks for the add!!" : "omg this layout. teach me how to do the glitter thing pls"));
      d.blog = Array.from({ length: 10 }, (_, i) => ({ title: `blog post #${10 - i}`, url: `#b${i}`, date: `Nov ${20 - i}, 2026`, mood: i % 2 ? "bored" : "happy" }));
      return d;
    },
  },
  {
    key: "long",
    label: "Long names and long text",
    make: () => {
      const d = sampleData();
      d.user = { ...d.user, name: "xX_TheLongestDisplayNameYouHaveEverSeen_Xx", headline: "a headline that goes on and on ".repeat(4).trim(), status: "is writing a status update that keeps going ".repeat(3).trim() };
      d.friends = d.friends?.map((f, i) => ({ ...f, name: `${f.name}_with_a_really_long_name_${i}` }));
      d.comments = [comment(1, "supercalifragilisticexpialidocious".repeat(4)), comment(2, "line one\nline two\nline three\n".repeat(5))];
      return d;
    },
  },
  {
    key: "spaces",
    label: "Shared spaces with data",
    make: () => {
      const d = sampleData();
      d.spaceBoards = [
        { space: "you/starboard", names: ["starboard", "yourfriend/starboard"], kind: "board", scores: [
          { name: "sk8rgrrl", url: "#", score: 42 }, { name: "Tom", url: "#", score: 30 }, { name: "LuLu", url: "#", score: 12 },
        ] },
        { space: "you/hugs", names: ["hugs", "yourname/hugs"], kind: "counter", scores: [], value: 17 },
        { space: "you/moods", names: ["moods", "yourname/moods"], kind: "store", scores: [], entries: [{ key: "happy", value: 3 }, { key: "sleepy", value: 5 }] },
      ];
      return d;
    },
  },
];

function load(): ProfileData {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const d = JSON.parse(raw);
      if (d && typeof d === "object" && d.user && typeof d.user.name === "string") return d;
    }
  } catch {}
  return sampleData();
}

/** Shapes the preview needs; anything else in the JSON is up to the tester. */
function validate(d: unknown): string | null {
  if (!d || typeof d !== "object") return "It must be a JSON object.";
  const u = (d as ProfileData).user;
  if (!u || typeof u !== "object" || typeof u.name !== "string") return 'It needs "user" with a "name".';
  for (const k of ["friends", "comments", "blog", "actions", "spaceBoards"] as const)
    if ((d as Record<string, unknown>)[k] !== undefined && !Array.isArray((d as Record<string, unknown>)[k])) return `"${k}" must be a list.`;
  return null;
}

export function setupTestData(onChange: (d: ProfileData) => void): { data: () => ProfileData } {
  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const area = $<HTMLTextAreaElement>("data-source");
  const state = $("data-state");
  const pick = $<HTMLSelectElement>("data-scenario");
  let data = load();

  for (const s of SCENARIOS) pick.append(new Option(s.label, s.key));
  const show = () => {
    area.value = JSON.stringify(data, null, 2);
    area.classList.remove("bad");
  };
  const use = (d: ProfileData, msg: string) => {
    data = d;
    try {
      localStorage.setItem(KEY, JSON.stringify(d));
    } catch {}
    show();
    state.textContent = msg;
    onChange(d);
  };
  show();

  pick.addEventListener("change", () => {
    const s = SCENARIOS.find((x) => x.key === pick.value);
    if (s) use(s.make(), `Showing "${s.label}".`);
  });
  $("data-reset").addEventListener("click", () => use(sampleData(), "Back to the sample member."));
  area.addEventListener("input", () => {
    state.textContent = "Changed. Press Apply to see it.";
    area.classList.remove("bad");
  });
  $("data-apply").addEventListener("click", () => {
    let d: unknown;
    try {
      d = JSON.parse(area.value);
    } catch (e) {
      area.classList.add("bad");
      state.textContent = `Not valid JSON: ${(e as Error).message}`;
      return;
    }
    const problem = validate(d);
    if (problem) {
      area.classList.add("bad");
      state.textContent = problem;
      return;
    }
    use(d as ProfileData, "Applied.");
  });
  return { data: () => data };
}
