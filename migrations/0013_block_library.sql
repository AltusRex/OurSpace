-- The shared block library: boxes members publish for everyone to reuse. A block is a copy of
-- the box as the editor made it (its style, children and script). It is compiled again, like
-- any other box, when someone adds it to their profile and saves.
CREATE TABLE shared_blocks (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  author_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name         TEXT    NOT NULL,
  description  TEXT    NOT NULL DEFAULT '',
  box_json     TEXT    NOT NULL,
  has_script   INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL
);
CREATE INDEX shared_blocks_by_author ON shared_blocks(author_id, created_at);
CREATE INDEX shared_blocks_by_time ON shared_blocks(created_at);

-- Who added which block, so "used by N people" counts each person once. No times are kept.
CREATE TABLE shared_block_uses (
  block_id  INTEGER NOT NULL REFERENCES shared_blocks(id) ON DELETE CASCADE,
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (block_id, user_id)
);
