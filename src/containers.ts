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
import { SPACE_REF } from "./script/spaces.js";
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
  /** Each kind has its own strict id pattern; the URL is built from kind + id, never taken as typed. */
  kinds: Readonly<Record<string, RegExp>>;
  origin: string;
  url: (kind: string, id: string) => string;
  height: number;
  /**
   * Referrer policy for the player frame. Default "no-referrer". YouTube refuses to play without
   * a referrer (Error 153), so it gets "strict-origin": only the user-content origin is sent,
   * never the profile's path, and only once a visitor clicks play.
   */
  referrer?: "no-referrer" | "strict-origin";
  /**
   * Adds the provider's own autoplay flag to a built player URL. The frame only loads when the
   * visitor clicks the play button, so this makes that one click start the music too.
   */
  autoplay?: (url: string) => string;
}

const addParam = (url: string, param: string) => `${url}${url.includes("?") ? "&" : "?"}${param}`;

const YT_VIDEO = /^[A-Za-z0-9_-]{11}$/;
const YT_LIST = /^(PL|OL|UU|FL|RD|LL|OLAK5uy_)[A-Za-z0-9_-]{8,64}$/;
const NUMERIC = /^\d{1,15}$/;

export const EMBED_PROVIDERS: Record<string, EmbedProvider> = {
  youtube: {
    label: "YouTube",
    kinds: { video: YT_VIDEO, playlist: YT_LIST },
    origin: "https://www.youtube-nocookie.com",
    url: (k, id) => (k === "playlist" ? `https://www.youtube-nocookie.com/embed/videoseries?list=${id}` : `https://www.youtube-nocookie.com/embed/${id}`),
    height: 280,
    referrer: "strict-origin",
    autoplay: (u) => addParam(u, "autoplay=1"),
  },
  vimeo: {
    label: "Vimeo",
    kinds: { video: /^\d{1,12}$/ },
    origin: "https://player.vimeo.com",
    url: (_k, id) => `https://player.vimeo.com/video/${id}?dnt=1`,
    height: 280,
    autoplay: (u) => addParam(u, "autoplay=1"),
  },
  spotify: {
    label: "Spotify",
    kinds: { track: /^[A-Za-z0-9]{22}$/, album: /^[A-Za-z0-9]{22}$/, playlist: /^[A-Za-z0-9]{22}$/ },
    origin: "https://open.spotify.com",
    url: (k, id) => `https://open.spotify.com/embed/${k}/${id}`,
    height: 152,
  },
  soundcloud: {
    label: "SoundCloud",
    kinds: { track: NUMERIC, playlist: NUMERIC },
    origin: "https://w.soundcloud.com",
    url: (k, id) => `https://w.soundcloud.com/player/?url=https%3A//api.soundcloud.com/${k === "playlist" ? "playlists" : "tracks"}/${id}`,
    height: 166,
    autoplay: (u) => addParam(u, "auto_play=true"),
  },
  bandcamp: {
    label: "Bandcamp",
    kinds: { track: NUMERIC, album: NUMERIC },
    origin: "https://bandcamp.com",
    url: (k, id) => `https://bandcamp.com/EmbeddedPlayer/${k}=${id}/size=large/tracklist=false/artwork=small/`,
    height: 120,
  },
  mixcloud: {
    label: "Mixcloud",
    // A show is "user/show-name"; a playlist is "user/playlists/name".
    kinds: { track: /^[A-Za-z0-9_-]{1,64}\/[A-Za-z0-9_-]{1,128}$/, playlist: /^[A-Za-z0-9_-]{1,64}\/playlists\/[A-Za-z0-9_-]{1,128}$/ },
    origin: "https://player-widget.mixcloud.com",
    url: (_k, id) => `https://player-widget.mixcloud.com/widget/iframe/?hide_cover=1&mini=1&feed=${encodeURIComponent(`https://www.mixcloud.com/${id}/`)}`,
    height: 60,
    autoplay: (u) => addParam(u, "autoplay=1"),
  },
  deezer: {
    label: "Deezer",
    kinds: { track: NUMERIC, album: NUMERIC, playlist: NUMERIC },
    origin: "https://widget.deezer.com",
    url: (k, id) => `https://widget.deezer.com/widget/auto/${k}/${id}`,
    height: 300,
    autoplay: (u) => addParam(u, "autoplay=true"),
  },
  tiktok: {
    label: "TikTok",
    kinds: { video: /^\d{15,22}$/ },
    origin: "https://www.tiktok.com",
    url: (_k, id) => `https://www.tiktok.com/player/v1/${id}?rel=0`,
    height: 580,
    autoplay: (u) => addParam(u, "autoplay=1"),
  },
  archive: {
    label: "Internet Archive",
    // An archive.org item identifier: old concerts, radio shows, home videos, net.art.
    kinds: { video: /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/, track: /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/ },
    origin: "https://archive.org",
    url: (_k, id) => `https://archive.org/embed/${id}`,
    height: 280,
    autoplay: (u) => addParam(u, "autoplay=1"),
  },
};

export interface EmbedRef {
  provider: string;
  kind: string;
  id: string;
}

/**
 * Reads a link people copy from their browser or a site's Share/Embed box and returns the
 * provider, kind and id it points at, or null. Only the id is kept: the player address is always
 * rebuilt from EMBED_PROVIDERS, and the id must still pass that kind's pattern.
 */
export function parseEmbedLink(input: string): EmbedRef | null {
  const text = input.trim();
  // A pasted embed code: take the src out of it.
  const src = /src=["']([^"']+)["']/i.exec(text)?.[1] ?? text;
  let u: URL;
  try {
    u = new URL(src.replace(/&amp;/g, "&"));
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.toLowerCase().replace(/^(www|m|music)\./, "");
  const parts = u.pathname.split("/").filter(Boolean);
  const ok = (provider: string, kind: string, id: string | null | undefined): EmbedRef | null =>
    id && EMBED_PROVIDERS[provider].kinds[kind]?.test(id) ? { provider, kind, id } : null;

  if (host === "youtube.com" || host === "youtube-nocookie.com") {
    const list = u.searchParams.get("list");
    if (parts[0] === "playlist" || (parts[0] === "embed" && parts[1] === "videoseries")) return ok("youtube", "playlist", list);
    if (parts[0] === "watch") return ok("youtube", "video", u.searchParams.get("v"));
    if (["embed", "shorts", "live", "v"].includes(parts[0])) return ok("youtube", "video", parts[1]);
    return null;
  }
  if (host === "youtu.be") return ok("youtube", "video", parts[0]);
  if (host === "vimeo.com") return ok("vimeo", "video", parts.find((p) => /^\d+$/.test(p)));
  if (host === "player.vimeo.com" && parts[0] === "video") return ok("vimeo", "video", parts[1]);
  if (host === "open.spotify.com") {
    const at = parts[0]?.startsWith("intl-") ? 1 : 0;
    const off = parts[at] === "embed" ? at + 1 : at;
    return ok("spotify", parts[off], parts[off + 1]);
  }
  if (host === "w.soundcloud.com" || host === "api.soundcloud.com") {
    const inner = host === "w.soundcloud.com" ? u.searchParams.get("url") : u.toString();
    const m = inner ? /api\.soundcloud\.com\/(tracks|playlists)\/(\d+)/.exec(decodeURIComponent(inner)) : null;
    return m ? ok("soundcloud", m[1] === "playlists" ? "playlist" : "track", m[2]) : null;
  }
  if (host === "mixcloud.com" || host === "player-widget.mixcloud.com") {
    const feed = host === "mixcloud.com" ? u.pathname : (() => {
      const f = u.searchParams.get("feed") ?? "";
      try {
        return f.startsWith("http") ? new URL(f).pathname : f;
      } catch {
        return "";
      }
    })();
    const p = feed.split("/").filter(Boolean);
    if (p[1] === "playlists") return ok("mixcloud", "playlist", p.slice(0, 3).join("/"));
    return p.length === 2 ? ok("mixcloud", "track", p.join("/")) : null;
  }
  if (host === "deezer.com" || host === "widget.deezer.com") {
    const i = parts.findIndex((p) => p === "track" || p === "album" || p === "playlist");
    return i >= 0 ? ok("deezer", parts[i], parts[i + 1]) : null;
  }
  if (host === "tiktok.com") {
    if (parts[0] === "player" || parts[0] === "embed") return ok("tiktok", "video", parts[parts.length - 1]);
    if (parts[1] === "video") return ok("tiktok", "video", parts[2]);
    return null;
  }
  if (host === "archive.org" && (parts[0] === "details" || parts[0] === "embed")) {
    return ok("archive", "video", parts[1]);
  }
  if (host === "bandcamp.com" && parts[0] === "EmbeddedPlayer") {
    for (const p of parts) {
      const m = /^(album|track)=(\d+)$/.exec(p);
      if (m) return ok("bandcamp", m[1], m[2]);
    }
  }
  return null;
}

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
      const all = data.friends ?? [];
      // Once the owner has picked a Top 8, show only those picks; until then, the first friends.
      const picked = all.filter((f) => f.top === true);
      const friends = (picked.length ? picked : all).slice(0, p.count);
      const total = typeof data.friendCount === "number" && data.friendCount >= all.length ? Math.floor(data.friendCount) : all.length;
      return `<p class="count">${esc(data.user.name)} has <b>${total}</b> friends.</p><div class="friends-grid">${friends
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
    description: "YouTube, Vimeo, Spotify, SoundCloud, Bandcamp, Mixcloud, Deezer, TikTok or the Internet Archive. Loads only when a visitor clicks play.",
    defaultTitle: "",
    props: [
      { key: "provider", label: "Site", kind: "select", options: Object.keys(EMBED_PROVIDERS), default: "youtube" },
      { key: "kind", label: "Type", kind: "select", options: ["video", "track", "album", "playlist"], default: "video" },
      { key: "id", label: "Link or id (paste the address or the Share/Embed code)", kind: "text", maxLength: 600, default: "" },
      { key: "label", label: "Button text", kind: "text", maxLength: 80, default: "Click to play" },
      { key: "open", label: "Show the player when the profile loads (contacts the site on every visit)", kind: "boolean", default: false },
      { key: "autoplay", label: "Play when the profile loads, for visitors who allow autoplay", kind: "boolean", default: false },
    ],
    frameOrigins: (p) => (p.src ? [EMBED_PROVIDERS[p.provider].origin] : []),
    render: (p, { viewer, data }) => {
      if (!p.src) return `<p class="empty">Nothing to play yet.</p>`;
      if (data.embedsOff?.includes(p.provider)) return `<p class="empty">${esc(EMBED_PROVIDERS[p.provider]?.label ?? "This")} players are switched off on OurSpace right now.</p>`;
      const prov = EMBED_PROVIDERS[p.provider];
      // Closed <details> + loading=lazy: the third-party frame is not fetched until the visitor
      // opens it, so nobody contacts YouTube & co. just by viewing a profile. No script needed.
      // That click is also the visitor's go-ahead, so the player starts playing as soon as it opens
      // (the provider's autoplay flag plus allow="autoplay" for this one frame).
      // The owner can ask for the player to show from the start ("open"). Then the frame loads with
      // the page (so the provider is contacted on every visit) and never gets the autoplay flag:
      // there was no click, so nothing plays until the visitor presses the player's own button.
      // "Play on load" needs both sides: the owner turned it on for this box, and the visitor turned
      // on "Allow autoplay" in their settings. Then the player opens, loads right away and gets the
      // autoplay flag; the browser still decides whether sound may start without a click.
      const autoplay = yes(p.autoplay) && viewer.allowAutoplay === true && !!prov.autoplay;
      const open = yes(p.open) || autoplay;
      const src = (autoplay || !open) && prov.autoplay ? prov.autoplay(p.src) : p.src;
      return `<details class="embed-gate"${open ? " open" : ""}><summary class="play-button">${esc(p.label || "Click to play")}</summary><iframe class="embed-frame" src="${esc(
        src,
      )}" height="${prov.height}" loading="${autoplay ? "eager" : "lazy"}" referrerpolicy="${prov.referrer ?? "no-referrer"}" allow="encrypted-media; picture-in-picture; fullscreen; autoplay" sandbox="allow-scripts allow-same-origin allow-popups allow-presentation" title="${esc(prov.label)} player"></iframe></details>`;
    },
  },

  "high-scores": {
    name: "high-scores",
    label: "High scores",
    description: "The best scores from your profile script's game (scores.submit in your script), or from a board shared with friends.",
    defaultTitle: "High Scores",
    props: [
      { key: "count", label: "Scores shown", kind: "number", min: 1, max: 25, default: 10 },
      {
        key: "space",
        label: "Shared board (optional)",
        kind: "text",
        maxLength: 53,
        default: "",
        pattern: SPACE_REF,
        patternHint: "a board name, like starboard, or a friend's board, like altusrex/starboard",
      },
    ],
    render: (p, { data }) => {
      const want = String(p.space ?? "");
      const shared = want ? data.spaceBoards?.find((b) => (b.kind ?? "board") === "board" && (b.names.includes(want) || b.space === want)) : undefined;
      const rows = (want ? shared?.scores ?? [] : data.scores ?? []).slice(0, p.count);
      const space = want ? ` data-space="${esc(shared?.space ?? want)}"` : "";
      return `<ol class="high-scores" data-count="${esc(p.count)}"${space}>${rows
        .map((r) => `<li><a class="who" href="${esc(r.url)}" target="_top">${esc(r.name)}</a> <span class="score">${esc(r.score)}</span></li>`)
        .join("")}</ol>${rows.length ? "" : `<p class="empty">No scores yet. Be the first!</p>`}`;
    },
  },

  blog: {
    name: "blog",
    label: "Latest blog entries",
    description: "Titles of your newest blog entries, with a link to your whole blog. Friends-only entries aren't listed.",
    defaultTitle: "Latest Blog Entries",
    props: [
      { key: "count", label: "Entries shown", kind: "number", min: 1, max: 10, default: 5 },
      { key: "showMood", label: "Show the mood of each entry", kind: "boolean", default: true },
    ],
    render: (p, { data }) => {
      const rows = (data.blog ?? []).slice(0, p.count);
      const list = rows.length
        ? `<ul class="blog-list">${rows
            .map(
              (r) =>
                `<li><a class="entry" href="${esc(r.url)}" target="_top">${esc(r.title)}</a> <span class="date">${esc(r.date)}</span>${
                  yes(p.showMood) && r.mood ? ` <span class="mood">(${esc(r.mood)})</span>` : ""
                }</li>`,
            )
            .join("")}</ul>`
        : `<p class="empty">No blog entries yet.</p>`;
      return `${list}${data.blogUrl ? `<p class="more"><a href="${esc(data.blogUrl)}" target="_top">View all blog entries</a></p>` : ""}`;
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

// Stock components retain their protected, generated content. Every component without
// an existing HTML field also gets a separate optional, sanitizer-backed region.
export const EXTRA_HTML_KEY = "extraHtml";
for (const type of Object.values(CONTAINER_TYPES)) {
  if (!type.props.some(spec => spec.kind === "html")) {
    type.props.push({ key: EXTRA_HTML_KEY, label: "Additional HTML", kind: "html" });
  }
}

export const CONTAINER_TYPE_NAMES: ReadonlySet<string> = new Set(Object.keys(CONTAINER_TYPES));

/** Look up a box type by name. Only real box types count: a saved layout naming
 * "toString" or "__proto__" must not reach Object.prototype. */
export function containerType(name: unknown): ContainerType | undefined {
  return typeof name === "string" && Object.hasOwn(CONTAINER_TYPES, name) ? CONTAINER_TYPES[name] : undefined;
}
