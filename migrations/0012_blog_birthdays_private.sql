-- Batch 3 of the MySpace-era features: a blog with mood, birthdays and private profiles.
-- Everything here belongs to a user and cascades when they delete their account.

-- Blog entries. `visibility` is who may read one: 'members' (anyone who can see the profile)
-- or 'friends'. On a private profile every entry is friends-only, whatever this says.
CREATE TABLE blog_posts (
  id          INTEGER PRIMARY KEY,
  author_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       TEXT    NOT NULL,
  body        TEXT    NOT NULL,
  mood        TEXT    NOT NULL DEFAULT '',
  visibility  TEXT    NOT NULL DEFAULT 'members' CHECK (visibility IN ('members', 'friends')),
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX blog_posts_by_author ON blog_posts(author_id, created_at);

CREATE TABLE blog_comments (
  id          INTEGER PRIMARY KEY,
  post_id     INTEGER NOT NULL REFERENCES blog_posts(id) ON DELETE CASCADE,
  author_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body        TEXT    NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX blog_comments_by_post ON blog_comments(post_id, created_at);
CREATE INDEX blog_comments_by_author ON blog_comments(author_id);

-- Birthday: month and day only (never the year). NULL = not set. Only friends ever see it.
ALTER TABLE users ADD COLUMN birth_month INTEGER CHECK (birth_month BETWEEN 1 AND 12);
ALTER TABLE users ADD COLUMN birth_day INTEGER CHECK (birth_day BETWEEN 1 AND 31);

-- Private profile: only the owner and their friends can open the profile, its comments, photos,
-- friends list and blog. Everyone else sees the name, picture and an Add to Friends button.
ALTER TABLE profiles ADD COLUMN private INTEGER NOT NULL DEFAULT 0;
