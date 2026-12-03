/** Stand-in pictures for the playground (the artifact sandbox can't load remote images). */
const svg = (w: number, h: number, body: string) =>
  "data:image/svg+xml;charset=utf-8," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`);

function seeded(seed: number) {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

export function stars(): string {
  const r = seeded(7);
  let dots = "";
  for (let i = 0; i < 60; i++) dots += `<circle cx="${(r() * 200).toFixed(1)}" cy="${(r() * 200).toFixed(1)}" r="${(r() * 1.4 + 0.3).toFixed(2)}" fill="#fff" opacity="${(r() * 0.7 + 0.3).toFixed(2)}"/>`;
  return svg(200, 200, `<rect width="200" height="200" fill="#0a0014"/>${dots}`);
}

export function glitter(color = "#ff66cc"): string {
  const r = seeded(3);
  let g = "";
  for (let i = 0; i < 40; i++) {
    const x = (r() * 80).toFixed(1), y = (r() * 80).toFixed(1), s = (r() * 2.5 + 0.8).toFixed(1);
    g += `<path d="M${x} ${+y - +s * 2}L${+x + +s * 0.5} ${y}L${x} ${+y + +s * 2}L${+x - +s * 0.5} ${y}Z" fill="${i % 3 ? color : "#fff"}" opacity="${(r() * 0.6 + 0.4).toFixed(2)}"/>`;
  }
  return svg(80, 80, `<rect width="80" height="80" fill="#2a0022"/>${g}`);
}

export function face(bg: string, hair: string, label = ""): string {
  return svg(
    120,
    120,
    `<rect width="120" height="120" fill="${bg}"/><circle cx="60" cy="68" r="30" fill="#f2c9a0"/><path d="M28 62C28 30 92 26 94 58C80 44 52 40 28 62Z" fill="${hair}"/><path d="M30 60C34 40 60 34 70 40C58 44 44 54 30 74Z" fill="${hair}"/><circle cx="70" cy="70" r="3" fill="#222"/><path d="M52 84Q60 90 70 84" stroke="#222" stroke-width="2.5" fill="none"/>${
      label ? `<text x="60" y="114" font-family="Verdana" font-size="11" text-anchor="middle" fill="#fff">${label}</text>` : ""
    }`,
  );
}

export function placeholder(text: string): string {
  return svg(160, 100, `<rect width="160" height="100" fill="#ddd"/><path d="M0 0L160 100M160 0L0 100" stroke="#bbb"/><text x="80" y="55" font-family="Verdana" font-size="10" text-anchor="middle" fill="#555">${text}</text>`);
}

const PALETTE = ["#ff66cc", "#33ccff", "#99cc33", "#ff9933", "#9966ff", "#ff3333", "#33cc99", "#ffcc00", "#6699cc", "#cc66ff", "#66cccc", "#ff6699"];
const HAIR = ["#111", "#4a2a12", "#e2b13c", "#b21e1e", "#111", "#6b3fa0", "#111", "#2b2b2b", "#d1d1d1", "#111", "#3a1e0a", "#ff3399"];
export const FRIEND_NAMES = ["Tom", "sk8rgrrl", "~*Jess*~", "BandGeek04", "nightowl", "xKittyx", "drummer_dan", "emo_eli", "pixelpete", "LuLu", "ryan the man", "glitterqueen"];
export const friendPics = FRIEND_NAMES.map((_, i) => face(PALETTE[i % PALETTE.length], HAIR[i % HAIR.length]));
export const me = face("#330033", "#111");

/** `media:<id>` files the playground pretends the user uploaded. */
export const UPLOADS: Record<string, string> = {
  "media:stars": stars(),
  "media:glitter": glitter(),
  "media:glitter-blue": glitter("#33ccff"),
  "media:me": me,
  "media:song": "",
};

/** Names shown in the editor's file picker for the stand-in uploads. */
export const UPLOAD_LABELS: Record<string, string> = {
  "media:me": "My photo",
  "media:stars": "Starry night",
  "media:glitter": "Pink glitter",
  "media:glitter-blue": "Blue glitter",
  "media:song": "My song",
};
