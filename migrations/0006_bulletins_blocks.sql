-- Batch 1 of the MySpace-era features: blocking, comment approval, bulletins and the
-- "new for you" strip. Everything here belongs to a user and cascades when they delete their account.

-- One row per block. Either direction stops friend requests, comments and messages between the two.
CREATE TABLE blocks (
  blocker_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);
CREATE INDEX blocks_by_blocked ON blocks(blocked_id);

-- Comment approval: when a profile owner turns it on, other people's comments wait (pending = 1)
-- until the owner approves them. Pending comments never reach the profile frame.
ALTER TABLE profiles ADD COLUMN approve_comments INTEGER NOT NULL DEFAULT 0;
ALTER TABLE comments ADD COLUMN pending INTEGER NOT NULL DEFAULT 0;

-- When the member last looked at their own profile's comments and at the bulletin board,
-- so the home page can say what's new. Unix seconds; 0 = never.
ALTER TABLE users ADD COLUMN comments_seen_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN bulletins_seen_at INTEGER NOT NULL DEFAULT 0;

-- Bulletins: a short post to all of your friends. Shown newest first, never ranked, and gone
-- after 10 days (old rows are deleted whenever someone posts).
CREATE TABLE bulletins (
  id          INTEGER PRIMARY KEY,
  author_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject     TEXT    NOT NULL DEFAULT '',
  body        TEXT    NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX bulletins_by_author ON bulletins(author_id, created_at);
CREATE INDEX bulletins_by_time ON bulletins(created_at);
