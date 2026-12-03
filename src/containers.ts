/**
 * The container registry: every kind of box a profile can hold.
 *
 * Each type declares its settings as a schema (`props`). The same schema is used to
 *   - validate and normalize settings at save time (compile.ts),
 *   - and, later, to generate the settings panel in the drag-and-drop editor.
 * Adding a new container type = adding one entry here. Nothing else in the pipeline changes.
 *
 * `render` runs per page view. It only ever sees props that were already normalized at save
 * time (HTML sanitized, media re-hosted, links checked), and it must escape all text.
 */
import type { ProfileData, Viewer } from "./model.js";
import type { AssetKind } from "./hooks.js";

export type PropSpec =
  | { key: string; label: string; kind: "text"; maxLength: number; default?: string; pattern?: RegExp; patternHint?: string }
  | { key: string; label: string; kind: "html"; default?: string }
  | { key: string; label: string; kind: "number"; min: number; max: number; default: number }
  | { key: string; label: string; kind: "boolean"; default: boolean }
  | { key: string; label: string; kind: "select"; options: readonly string[]; default: string }
  | { key: string; label: string; kind: "media"; assetKind: AssetKind; required?: boolean }
  | { key: string; label: string; kind: "link" }
  | { key: string; label: string; kind: "links"; max: number };

export interface RenderCtx {
  data: ProfileData;
  viewer: Viewer;
  /** Children already rendered (group containers only). */
  children: string;
}

export interface ContainerType {
  name: string;
  label: string;
  description: string;
  defaultTitle: string;
  props: PropSpec[];
  acceptsChildren?: boolean;
  /** Hide the title bar by default (e.g. the profile header). */
  untitled?: boolean;
  /** Third-party origins this type may frame. Only `embed` has any. */
  frameOrigins?: (props: Record<string, any>) => string[];
  render(props: Record<string, any>, ctx: RenderCtx): string;
}

export function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ---------------------------------------------------------------------------------------------
// Embeds: never a raw iframe src. The user picks a provider and an id; we build the URL.

export interface EmbedProvider {
  label: string;
  kinds: readonly string[];
  idPattern: RegExp;
  origin: string;
  url: (kind: string, id: string) => string;
  height: number;
}

export const EMBED_PROVIDERS: Record<string, EmbedProvider> = {
  youtube: {
    label: "YouTube",
    kinds: ["video"],
    idPattern: /^[A-Za-z0-9_-]{11}$/,
    origin: "https://www.youtube-nocookie.com",
    url: (_k, id) => `https://www.youtube-nocookie.com/embed/${id}`,
    height: 280,
  },
  vimeo: {
    label: "Vimeo",
    kinds: ["video"],
    idPattern: /^\d{1,12}$/,
    origin: "https://player.vimeo.com",
    url: (_k, id) => `https://player.vimeo.com/video/${id}?dnt=1`,
    height: 280,
  },
  spotify: {
    label: "Spotify",
    kinds: ["track", "album", "playlist"],
    idPattern: /^[A-Za-z0-9]{22}$/,
    origin: "https://open.spotify.com",
    url: (k, id) => `https://open.spotify.com/embed/${k}/${id}`,
    height: 152,
  },
  soundcloud: {
    label: "SoundCloud",
    kinds: ["track"],
    idPattern: /^\d{1,15}$/,
    origin: "https://w.soundcloud.com",
    url: (_k, id) => `https://w.soundcloud.com/player/?url=https%3A//api.soundcloud.com/tracks/${id}`,
    height: 166,
  },
  bandcamp: {
    label: "Bandcamp",
    kinds: ["track", "album"],
    idPattern: /^\d{1,15}$/,
    origin: "https://bandcamp.com",
    url: (k, id) => `https://bandcamp.com/EmbeddedPlayer/${k}=${id}/size=large/tracklist=false/artwork=small/`,
    height: 120,
  },
};

// ---------------------------------------------------------------------------------------------

const yes = (b: unknown) => b === true;

export const CONTAINER_TYPES: Record<string, ContainerType> = {
  header: {
    name: "header",
    label: "Profile header",
    description: "Your name, picture, headline, mood and online status.",
    defaultTitle: "",
    untitled: true,
    props: [{ key: "showMood", label: "Show mood", kind: "boolean", default: true }],
    render: (p, { data }) => {
      const u = data.user;
      return `<div class="profile-pic">${u.picture ? `<img src="${esc(u.picture)}" alt="${esc(u.name)}">` : ""}</div>
<div class="profile-info"><h1 class="name">${esc(u.name)}</h1>${u.headline ? `<p class="headline">${esc(u.headline)}</p>` : ""}${
        yes(p.showMood) && u.mood ? `<p class="mood"><b>Mood:</b> ${esc(u.mood)}</p>` : ""
      }${u.status ? `<p class="status">${esc(u.status)}</p>` : ""}${u.online ? `<p class="online">Online now!</p>` : ""}</div>`;
    },
  },

  contact: {
    name: "contact",
    label: "Contact box",
    description: "Add friend, send message and other platform actions.",
    defaultTitle: "Contacting {name}",
    props: [],
    render: (_p, { data }) =>
      `<ul class="actions">${(data.actions ?? []).map((a) => `<li><a href="${esc(a.url)}" target="_top">${esc(a.label)}</a></li>`).join("")}</ul>`,
  },

  blurbs: {
    name: "blurbs",
    label: "Blurbs",
    description: "About me and who I'd like to meet.",
    defaultTitle: "{name}'s Blurbs",
    props: [
      { key: "aboutMe", label: "About me", kind: "html", default: "" },
      { key: "meet", label: "Who I'd like to meet", kind: "html", default: "" },
    ],
    render: (p) =>
      `<h3 class="subtitle">About me:</h3><div class="about-me">${p.aboutMe ?? ""}</div><h3 class="subtitle">Who I'd like to meet:</h3><div class="meet">${p.meet ?? ""}</div>`,
  },

  interests: {
    name: "interests",
    label: "Interests",
    description: "General, music, movies, TV, books, heroes.",
    defaultTitle: "{name}'s Interests",
    props: (["general", "music", "movies", "television", "books", "heroes"] as const).map((k) => ({
      key: k,
      label: k[0].toUpperCase() + k.slice(1),
      kind: "text" as const,
      maxLength: 2000,
      default: "",
    })),
    render: (p) =>
      `<table class="interests-table">${["general", "music", "movies", "television", "books", "heroes"]
        .filter((k) => p[k])
        .map((k) => `<tr><td class="label">${esc(k[0].toUpperCase() + k.slice(1))}</td><td>${esc(p[k])}</td></tr>`)
        .join("")}</table>`,
  },

  top8: {
    name: "top8",
    label: "Top friends",
    description: "Your Top 8 (or Top anything up to 40).",
    defaultTitle: "{name}'s Friend Space",
    props: [{ key: "count", label: "How many friends", kind: "number", min: 1, max: 40, default: 8 }],
    render: (p, { data }) => {
      const friends = (data.friends ?? []).slice(0, p.count);
      return `<p class="count">${esc(data.user.name)} has <b>${(data.friends ?? []).length}</b> friends.</p><div class="friends-grid">${friends
        .map(
          (f) =>
            `<a class="friend" href="${esc(f.url)}" target="_top">${f.picture ? `<img src="${esc(f.picture)}" alt="">` : ""}<span class="friend-name">${esc(f.name)}</span></a>`,
        )
        .join("")}</div>`;
    },
  },

  comments: {
    name: "comments",
    label: "Comments",
    description: "Friends' comments on your profile.",
    defaultTitle: "{name}'s Friends Comments",
    props: [{ key: "count", label: "Comments shown", kind: "number", min: 1, max: 100, default: 20 }],
    render: (p, { data }) =>
      `<table class="comments-table">${(data.comments ?? [])
        .slice(0, p.count)
        .map(
          (c) =>
            `<tr class="comment"><td class="comment-author"><a href="${esc(c.authorUrl)}" target="_top">${esc(c.author)}${
              c.picture ? `<br><img src="${esc(c.picture)}" alt="">` : ""
            }</a></td><td class="comment-body"><p class="comment-date">${esc(c.date)}</p><p>${esc(c.text)}</p></td></tr>`,
        )
        .join("")}</table>`,
  },

  "music-player": {
    name: "music-player",
    label: "Music player",
    description: "Play a song you uploaded. Visitors who muted profiles never get autoplay.",
    defaultTitle: "Now playing",
    props: [
      { key: "track", label: "Song file", kind: "media", assetKind: "audio", required: true },
      { key: "song", label: "Song title", kind: "text", maxLength: 120, default: "" },
      { key: "artist", label: "Artist", kind: "text", maxLength: 120, default: "" },
      { key: "autoplay", label: "Autoplay", kind: "boolean", default: false },
      { key: "loop", label: "Loop", kind: "boolean", default: true },
    ],
    render: (p, { viewer }) => {
      if (!p.track) return `<p class="empty">No song picked yet.</p>`;
      const auto = yes(p.autoplay) && viewer.allowAutoplay === true ? " autoplay" : "";
      return `<p class="track"><span class="song">${esc(p.song)}</span>${p.artist ? ` <span class="by">by</span> <span class="artist">${esc(p.artist)}</span>` : ""}</p><audio controls preload="none"${auto}${
        yes(p.loop) ? " loop" : ""
      } src="${esc(p.track)}"></audio>`;
    },
  },

  embed: {
    name: "embed",
    label: "Video or music embed",
    description: "YouTube, Vimeo, Spotify, SoundCloud or Bandcamp. Loads only when a visitor clicks play.",
    defaultTitle: "",
    props: [
      { key: "provider", label: "Site", kind: "select", options: Object.keys(EMBED_PROVIDERS), default: "youtube" },
      { key: "kind", label: "Type", kind: "select", options: ["video", "track", "album", "playlist"], default: "video" },
      { key: "id", label: "Video or track id", kind: "text", maxLength: 64, default: "" },
      { key: "label", label: "Button text", kind: "text", maxLength: 80, default: "Click to play" },
    ],
    frameOrigins: (p) => (p.src ? [EMBED_PROVIDERS[p.provider].origin] : []),
    render: (p) => {
      if (!p.src) return `<p class="empty">Nothing to play yet.</p>`;
      const prov = EMBED_PROVIDERS[p.provider];
      // Closed <details> + loading=lazy: the third-party frame is not fetched until the visitor
      // opens it, so nobody contacts YouTube & co. just by viewing a profile. No script needed.
      return `<details class="embed-gate"><summary class="play-button">${esc(p.label || "Click to play")}</summary><iframe class="embed-frame" src="${esc(
        p.src,
      )}" height="${prov.height}" loading="lazy" referrerpolicy="no-referrer" allow="encrypted-media; picture-in-picture; fullscreen" sandbox="allow-scripts allow-same-origin allow-popups allow-presentation" title="${esc(
        prov.label,
      )} player"></iframe></details>`;
    },
  },

  image: {
    name: "image",
    label: "Picture",
    description: "A picture, optionally linking somewhere.",
    defaultTitle: "",
    props: [
      { key: "src", label: "Picture", kind: "media", assetKind: "image", required: true },
      { key: "alt", label: "Description", kind: "text", maxLength: 300, default: "" },
      { key: "href", label: "Link (optional)", kind: "link" },
    ],
    render: (p) => {
      if (!p.src) return "";
      const img = `<img class="picture" src="${esc(p.src)}" alt="${esc(p.alt)}">`;
      return p.href ? `<a href="${esc(p.href)}" target="_blank" rel="nofollow noopener noreferrer ugc">${img}</a>` : img;
    },
  },

  box: {
    name: "box",
    label: "Custom box",
    description: "A box with your own title and HTML. Make it anything.",
    defaultTitle: "",
    props: [{ key: "html", label: "Content", kind: "html", default: "" }],
    render: (p) => p.html ?? "",
  },

  links: {
    name: "links",
    label: "My other spaces",
    description: "Links to your other social profiles. Stores and donation pages are removed.",
    defaultTitle: "Find me elsewhere",
    props: [{ key: "items", label: "Links", kind: "links", max: 20 }],
    render: (p) =>
      `<ul class="link-list">${(p.items ?? [])
        .map((l: { label: string; href: string }) => `<li><a href="${esc(l.href)}" target="_blank" rel="nofollow noopener noreferrer ugc">${esc(l.label)}</a></li>`)
        .join("")}</ul>`,
  },

  marquee: {
    name: "marquee",
    label: "Scrolling text",
    description: "Old-school scrolling marquee text.",
    defaultTitle: "",
    untitled: true,
    props: [
      { key: "text", label: "Text", kind: "text", maxLength: 500, default: "" },
      { key: "direction", label: "Direction", kind: "select", options: ["left", "right", "up", "down"], default: "left" },
      { key: "speed", label: "Speed", kind: "number", min: 1, max: 30, default: 6 },
    ],
    render: (p) => `<marquee class="scroller" direction="${esc(p.direction)}" scrollamount="${Number(p.speed)}">${esc(p.text)}</marquee>`,
  },

  group: {
    name: "group",
    label: "Group",
    description: "Holds other boxes side by side or stacked, so you can build your own sections.",
    defaultTitle: "",
    acceptsChildren: true,
    untitled: true,
    props: [
      { key: "direction", label: "Arrange", kind: "select", options: ["row", "column"], default: "column" },
      { key: "gap", label: "Space between (px)", kind: "number", min: 0, max: 64, default: 8 },
    ],
    render: (_p, { children }) => `<div class="group-inner">${children}</div>`,
  },
};

export const CONTAINER_TYPE_NAMES: ReadonlySet<string> = new Set(Object.keys(CONTAINER_TYPES));
