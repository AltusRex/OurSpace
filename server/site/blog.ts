/**
 * Blogs: longer posts on a member's own page, each with a title and the mood they were in, like
 * MySpace's blog ("Current mood: accomplished"). Friends and members can comment on an entry.
 *
 * Who can read an entry: anyone who can see the author's profile (see privacy.ts), unless the
 * author marked it "Friends only". Entries, moods and comments go through the anti-hustle filter.
 * Text is plain: no HTML, line breaks kept.
 */
import type { D1Database } from "../shared/d1.js";
import { html, type Html } from "../shared/html.js";
import { readForm, redirect } from "../shared/http.js";
import { hustleCheck } from "../shared/hustle.js";
import { notFound, page, type Ctx } from "./context.js";
import { findUser } from "./friends.js";
import { pictureKey, pictureUrl } from "./photos.js";
import { access, privatePage } from "./privacy.js";
import { loadBlocklist } from "./profile-api.js";
import { BLOCKED_MESSAGE, blockState } from "./safety.js";
import type { SessionUser } from "./session.js";
import { cleanText, when } from "./social.js";
import { page as layout } from "./views.js";

export const MAX_TITLE = 120;
export const MAX_BODY = 20_000;
export const MAX_MOOD = 60;
export const MAX_BLOG_COMMENT = 1000;
export const POSTS_PER_DAY = 10;
export const BLOG_COMMENTS_PER_HOUR = 30;

/** Suggestions for the mood field. Members can type anything. */
export const MOODS = [
  "accomplished", "amused", "angry", "annoyed", "artistic", "bored", "bouncy", "calm", "cheerful", "chill", "confused",
  "contemplative", "crazy", "creative", "crushed", "curious", "devious", "ecstatic", "energetic", "excited", "geeky", "giddy",
  "gloomy", "grateful", "groggy", "happy", "hopeful", "hungry", "hyper", "indescribable", "lazy", "lonely", "loved", "mellow",
  "melancholy", "nerdy", "nostalgic", "okay", "optimistic", "pensive", "rejuvenated", "restless", "sad", "silly", "sleepy",
  "sore", "stressed", "thankful", "tired", "weird", "wired",
] as const;

export type Visibility = "members" | "friends";

interface Owner {
  id: number;
  username: string;
  display_name: string;
}

export interface PostRow {
  id: number;
  author_id: number;
  title: string;
  body: string;
  mood: string;
  visibility: Visibility;
  created_at: number;
  updated_at: number;
  comments: number;
}

interface CommentRow {
  id: number;
  author_id: number;
  username: string;
  display_name: string;
  picture: string | null;
  body: string;
  created_at: number;
}

interface Draft {
  title: string;
  body: string;
  mood: string;
  visibility: Visibility;
}

const panel = (title: string, body: Html, id = "") =>
  html`<section class="panel"${id ? html` id="${id}"` : ""}><h1>${title}</h1><div class="body">${body}</div></section>`;

async function isFriend(db: D1Database, me: number, them: number): Promise<boolean> {
  if (me === them) return true;
  const row = await db.prepare("SELECT 1 AS x FROM friends WHERE user_id = ? AND friend_id = ? AND status = 'accepted'").bind(them, me).first();
  return !!row;
}

/** Entries `viewer` may read on `owner`'s blog, newest first. Call only after access() said "open". */
async function loadPosts(db: D1Database, owner: number, viewer: number, limit = 50): Promise<PostRow[]> {
  const friend = await isFriend(db, viewer, owner);
  const rows = await db
    .prepare(
      `SELECT b.id, b.author_id, b.title, b.body, b.mood, b.visibility, b.created_at, b.updated_at,
         (SELECT COUNT(*) FROM blog_comments c WHERE c.post_id = b.id) AS comments
       FROM blog_posts b WHERE b.author_id = ?1 AND (b.visibility = 'members' OR ?2 = 1)
       ORDER BY b.created_at DESC, b.id DESC LIMIT ?3`,
    )
    .bind(owner, friend ? 1 : 0, limit)
    .all<PostRow>();
  return rows.results;
}

type PostWithAuthor = PostRow & Omit<Owner, "id">;

async function loadPost(db: D1Database, id: number): Promise<PostWithAuthor | null> {
  return db
    .prepare(
      `SELECT b.id, b.author_id, b.title, b.body, b.mood, b.visibility, b.created_at, b.updated_at, 0 AS comments,
         u.username, u.display_name
       FROM blog_posts b JOIN users u ON u.id = b.author_id WHERE b.id = ?`,
    )
    .bind(id)
    .first<PostWithAuthor>();
}

/** Can `me` read this entry? Returns the response to send instead when not. */
async function gate(ctx: Ctx, me: SessionUser, post: PostWithAuthor): Promise<Response | null> {
  const a = await access(ctx.db, me.id, post.author_id);
  if (a === "blocked") return notFound(ctx, "That blog entry isn't here any more.");
  if (a === "private") return privatePage(ctx, me, { id: post.author_id, username: post.username, display_name: post.display_name }, pictureUrl(ctx, await pictureKey(ctx.db, post.author_id)));
  if (post.visibility === "friends" && !(await isFriend(ctx.db, me.id, post.author_id))) {
    return page(layout("Friends only", me, panel("Friends only", html`<p>${post.display_name} shared this entry with friends only.</p><p><a href="/u/${post.username}/blog">See ${post.display_name}'s other entries</a></p>`)), 403);
  }
  return null;
}

const moodLine = (mood: string) => (mood ? html`<p class="mood">Current mood: <b>${mood}</b></p>` : "");
const friendsTag = (p: PostRow) => (p.visibility === "friends" ? html` <span class="tag">Friends only</span>` : "");
const edited = (p: PostRow) => (p.updated_at > p.created_at + 60 ? html` · edited` : "");

function entry(p: PostRow, full: boolean): Html {
  const comments = p.comments === 1 ? "1 comment" : `${p.comments} comments`;
  return html`<article class="blog-entry"><h2 class="subject"><a href="/blog/${p.id}">${p.title}</a>${friendsTag(p)}</h2>
<p class="when">${when(p.created_at)}${edited(p)}</p>${moodLine(p.mood)}
<div class="text">${full ? p.body : excerpt(p.body)}</div>
${full ? "" : html`<p class="entry-foot"><a href="/blog/${p.id}">${p.body.length > EXCERPT ? "Read more and comment" : "Comment"}</a> · ${comments}</p>`}</article>`;
}

const EXCERPT = 800;
const excerpt = (s: string) => (s.length > EXCERPT ? `${s.slice(0, EXCERPT).trimEnd()}…` : s);

function composer(action: string, draft: Draft, button: string, error?: string): Html {
  return html`<form method="post" action="${action}" class="blog-form">
${error ? html`<p class="error" role="alert">${error}</p>` : ""}
<label for="blog-title">Title</label>
<input type="text" id="blog-title" name="title" maxlength="${MAX_TITLE}" value="${draft.title}" required>
<label for="blog-mood">Current mood <span class="hint">(optional: pick one or type your own)</span></label>
<input type="text" id="blog-mood" name="mood" maxlength="${MAX_MOOD}" value="${draft.mood}" list="blog-moods" autocomplete="off">
<datalist id="blog-moods">${MOODS.map((m) => html`<option value="${m}">`)}</datalist>
<label for="blog-body">Entry</label>
<textarea id="blog-body" name="body" maxlength="${MAX_BODY}" rows="12" required>${draft.body}</textarea>
<label for="blog-visibility">Who can read it</label>
<select id="blog-visibility" name="visibility">
<option value="members"${draft.visibility === "members" ? html` selected` : ""}>Anyone who can see my profile</option>
<option value="friends"${draft.visibility === "friends" ? html` selected` : ""}>Friends only</option>
</select>
<button type="submit">${button}</button>
</form>`;
}

/* ---------------------------------------------------------------- pages */

export async function blogPage(ctx: Ctx, me: SessionUser, name: string, error?: string, draft?: Draft, status = 200): Promise<Response> {
  const owner = await findUser(ctx.db, name);
  if (!owner) return notFound(ctx, "Nobody here goes by that name.");
  if (owner.username !== name) return redirect(`/u/${owner.username}/blog`);
  const a = await access(ctx.db, me.id, owner.id);
  if (a === "blocked") return notFound(ctx, "Nobody here goes by that name.");
  if (a === "private") return privatePage(ctx, me, owner, pictureUrl(ctx, await pictureKey(ctx.db, owner.id)));
  const mine = owner.id === me.id;
  const posts = await loadPosts(ctx.db, owner.id, me.id);
  let write: Html | string = "";
  if (mine) {
    const mood = draft ? draft.mood : ((await ctx.db.prepare("SELECT mood FROM profiles WHERE user_id = ?").bind(me.id).first<{ mood: string }>())?.mood ?? "");
    write = panel("Write a new blog entry", composer("/blog", draft ?? { title: "", body: "", mood, visibility: "members" }, "Post entry", error), "write");
  }
  return page(
    layout(
      `${owner.display_name}'s blog`,
      me,
      html`<p><a href="/u/${owner.username}">&larr; Back to ${owner.display_name}'s profile</a></p>
${write}
${panel(
  `${owner.display_name}'s blog`,
  posts.length
    ? html`${posts.map((p) => entry(p, false))}`
    : html`<p class="muted">${mine ? "You haven't written anything yet. Your first entry can be about anything." : `${owner.display_name} hasn't written anything here yet.`}</p>`,
  "entries",
)}`,
    ),
    status,
  );
}

export async function postPage(ctx: Ctx, me: SessionUser, id: number, error?: string, draft = "", status = 200): Promise<Response> {
  const post = await loadPost(ctx.db, id);
  if (!post) return notFound(ctx, "That blog entry isn't here any more.");
  const stop = await gate(ctx, me, post);
  if (stop) return stop;
  const comments = await ctx.db
    .prepare(
      `SELECT c.id, c.author_id, u.username, u.display_name, pp.object_key AS picture, c.body, c.created_at
       FROM blog_comments c JOIN users u ON u.id = c.author_id LEFT JOIN photos pp ON pp.id = u.picture_photo_id AND pp.user_id = u.id
       WHERE c.post_id = ? ORDER BY c.created_at, c.id LIMIT 500`,
    )
    .bind(id)
    .all<CommentRow>();
  const mine = post.author_id === me.id;
  const canComment = mine || (await blockState(ctx.db, me.id, post.author_id)) === "none";
  const list = comments.results.map((c) => {
    const pic = pictureUrl(ctx, c.picture);
    const canDelete = mine || c.author_id === me.id;
    return html`<article class="comment">${pic ? html`<img class="avatar" src="${pic}" alt="">` : ""}<div><div class="who"><a href="/u/${c.username}">${c.display_name}</a> <span class="when">${when(c.created_at)}</span>${
      canDelete
        ? html` <form method="post" action="/blog/${id}/comments/delete" class="inline"><input type="hidden" name="id" value="${c.id}"><button type="submit" class="small secondary">Delete</button></form>`
        : ""
    }</div><div class="text">${c.body}</div></div></article>`;
  });
  const owner = html`<p><a href="/u/${post.username}/blog">&larr; ${post.display_name}'s blog</a> · <a href="/u/${post.username}">Profile</a></p>`;
  const tools = mine
    ? html`<p class="entry-tools"><a class="button small secondary" href="/blog/${id}/edit">Edit</a> <form method="post" action="/blog/${id}/delete" class="inline"><button type="submit" class="small secondary">Delete</button></form></p>`
    : "";
  return page(
    layout(
      post.title,
      me,
      html`${owner}
<section class="panel"><h1>${post.display_name}'s blog</h1><div class="body">
<article class="blog-entry full"><h2 class="subject">${post.title}${friendsTag(post)}</h2>
<p class="when">${when(post.created_at)}${edited(post)}</p>${moodLine(post.mood)}
<div class="text">${post.body}</div>${tools}</article></div></section>
${panel(
  `Comments (${comments.results.length})`,
  html`${list.length ? list : html`<p class="muted">No comments yet.</p>`}
${
  canComment
    ? html`<form method="post" action="/blog/${id}/comments">
${error ? html`<p class="error" role="alert">${error}</p>` : ""}
<label for="blog-comment">Add a comment</label>
<textarea id="blog-comment" name="body" maxlength="${MAX_BLOG_COMMENT}" required>${draft}</textarea>
<button type="submit">Post comment</button></form>`
    : html`<p class="muted">${BLOCKED_MESSAGE}</p>`
}`,
  "comments",
)}`,
    ),
    status,
  );
}

export async function editPage(ctx: Ctx, me: SessionUser, id: number, error?: string, draft?: Draft, status = 200): Promise<Response> {
  const post = await loadPost(ctx.db, id);
  if (!post || post.author_id !== me.id) return notFound(ctx, "That blog entry isn't here any more.");
  const d = draft ?? { title: post.title, body: post.body, mood: post.mood, visibility: post.visibility };
  return page(
    layout(
      "Edit blog entry",
      me,
      html`<p><a href="/blog/${id}">&larr; Back to the entry</a></p>${panel("Edit blog entry", composer(`/blog/${id}/edit`, d, "Save changes", error))}`,
    ),
    status,
  );
}

/* ---------------------------------------------------------------- actions */

async function readDraft(ctx: Ctx): Promise<Draft | null> {
  const form = await readForm(ctx.req);
  if (!form) return null;
  return {
    title: cleanText(form.get("title") ?? "", MAX_TITLE).replace(/\s+/g, " "),
    body: cleanText(form.get("body") ?? "", MAX_BODY),
    mood: cleanText(form.get("mood") ?? "", MAX_MOOD).replace(/\s+/g, " "),
    visibility: form.get("visibility") === "friends" ? "friends" : "members",
  };
}

async function problem(ctx: Ctx, d: Draft): Promise<string | null> {
  if (!d.title) return "Give your entry a title.";
  if (!d.body) return "Write something first.";
  const hustle = hustleCheck(`${d.title}\n${d.mood}\n${d.body}`, await loadBlocklist(ctx.db));
  if (hustle) {
    ctx.track("blog-hustle");
    return `This entry wasn't saved because it ${hustle}. OurSpace is hustle-free: no selling, tip jars or self-promo.`;
  }
  return null;
}

export async function createPost(ctx: Ctx, me: SessionUser): Promise<Response> {
  const d = await readDraft(ctx);
  if (!d) return blogPage(ctx, me, me.username, "That form didn't come through. Try again.", undefined, 400);
  const why = await problem(ctx, d);
  if (why) return blogPage(ctx, me, me.username, why, d, 400);
  const recent = await ctx.db.prepare("SELECT COUNT(*) AS n FROM blog_posts WHERE author_id = ? AND created_at > ?").bind(me.id, ctx.now - 86400).first<{ n: number }>();
  if ((recent?.n ?? 0) >= POSTS_PER_DAY) return blogPage(ctx, me, me.username, `That's ${POSTS_PER_DAY} entries today. Save some for tomorrow!`, d, 429);
  const r = await ctx.db
    .prepare("INSERT INTO blog_posts (author_id, title, body, mood, visibility, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(me.id, d.title, d.body, d.mood, d.visibility, ctx.now, ctx.now)
    .run();
  ctx.track("blog-post");
  return redirect(`/blog/${r.meta.last_row_id}`);
}

export async function editPost(ctx: Ctx, me: SessionUser, id: number): Promise<Response> {
  const post = await loadPost(ctx.db, id);
  if (!post || post.author_id !== me.id) return notFound(ctx, "That blog entry isn't here any more.");
  const d = await readDraft(ctx);
  if (!d) return editPage(ctx, me, id, "That form didn't come through. Try again.", undefined, 400);
  const why = await problem(ctx, d);
  if (why) return editPage(ctx, me, id, why, d, 400);
  await ctx.db
    .prepare("UPDATE blog_posts SET title = ?, body = ?, mood = ?, visibility = ?, updated_at = ? WHERE id = ? AND author_id = ?")
    .bind(d.title, d.body, d.mood, d.visibility, ctx.now, id, me.id)
    .run();
  return redirect(`/blog/${id}`);
}

export async function deletePost(ctx: Ctx, me: SessionUser, id: number): Promise<Response> {
  await readForm(ctx.req);
  await ctx.db.prepare("DELETE FROM blog_posts WHERE id = ? AND author_id = ?").bind(id, me.id).run();
  return redirect(`/u/${me.username}/blog`);
}

export async function commentPost(ctx: Ctx, me: SessionUser, id: number): Promise<Response> {
  const post = await loadPost(ctx.db, id);
  if (!post) return notFound(ctx, "That blog entry isn't here any more.");
  const stop = await gate(ctx, me, post);
  if (stop) return stop;
  const form = await readForm(ctx.req);
  const body = cleanText(form?.get("body") ?? "", MAX_BLOG_COMMENT);
  if (!body) return postPage(ctx, me, id, "Write something first.", "", 400);
  if ((await blockState(ctx.db, me.id, post.author_id)) !== "none") return postPage(ctx, me, id, BLOCKED_MESSAGE, "", 403);
  const hustle = hustleCheck(body, await loadBlocklist(ctx.db));
  if (hustle) {
    ctx.track("comment-hustle");
    return postPage(ctx, me, id, `This comment wasn't posted because it ${hustle}. OurSpace is hustle-free.`, body, 400);
  }
  const recent = await ctx.db.prepare("SELECT COUNT(*) AS n FROM blog_comments WHERE author_id = ? AND created_at > ?").bind(me.id, ctx.now - 3600).first<{ n: number }>();
  if ((recent?.n ?? 0) >= BLOG_COMMENTS_PER_HOUR) return postPage(ctx, me, id, "That's a lot of comments for one hour. Take a breather and try again later.", body, 429);
  await ctx.db.prepare("INSERT INTO blog_comments (post_id, author_id, body, created_at) VALUES (?, ?, ?, ?)").bind(id, me.id, body, ctx.now).run();
  ctx.track("blog-comment");
  return redirect(`/blog/${id}#comments`);
}

/** The comment's author or the entry's author can delete a comment. */
export async function commentDeletePost(ctx: Ctx, me: SessionUser, id: number): Promise<Response> {
  const form = await readForm(ctx.req);
  const cid = Number(form?.get("id"));
  if (Number.isInteger(cid)) {
    await ctx.db
      .prepare("DELETE FROM blog_comments WHERE id = ?1 AND post_id = ?2 AND (author_id = ?3 OR EXISTS (SELECT 1 FROM blog_posts b WHERE b.id = ?2 AND b.author_id = ?3))")
      .bind(cid, id, me.id)
      .run();
  }
  return redirect(`/blog/${id}#comments`);
}
