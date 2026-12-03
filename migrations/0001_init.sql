-- OurSpace testbed schema, version 1.
--
-- Deleting a row from `users` must remove everything that person owns, instantly (one of the
-- platform's promises). D1 enforces foreign keys, so every table that holds personal data
-- references users(id) with ON DELETE CASCADE. Media objects in R2 are removed by the delete
-- handler itself (stage 4), using the `media` rows before they cascade away.

CREATE TABLE users (
  id            INTEGER PRIMARY KEY,
  username      TEXT    NOT NULL UNIQUE,          -- lowercase [a-z0-9_]{3,20}; also the password salt input
  display_name  TEXT    NOT NULL,
  pw_scheme     INTEGER NOT NULL,                 -- see server/shared/passwords.ts
  pw_salt       TEXT    NOT NULL,                 -- hex, random per user
  pw_hash       TEXT    NOT NULL,                 -- hex HMAC(pepper, salt || client key)
  totp_secret   TEXT,                             -- AES-GCM encrypted; NULL = no recovery set up
  totp_last_step INTEGER NOT NULL DEFAULT 0,      -- last accepted TOTP time step (blocks code replay)
  is_admin      INTEGER NOT NULL DEFAULT 0,
  invited_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at    INTEGER NOT NULL                  -- unix seconds, like every *_at column
);

CREATE TABLE sessions (
  token_hash  TEXT    PRIMARY KEY,                -- hex SHA-256 of the cookie value; the raw token is never stored
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);
CREATE INDEX sessions_by_user ON sessions(user_id);

CREATE TABLE invites (
  id          INTEGER PRIMARY KEY,
  token_hash  TEXT    NOT NULL UNIQUE,            -- hex SHA-256 of the token in the /join link
  created_by  INTEGER REFERENCES users(id) ON DELETE CASCADE,
  note        TEXT    NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  used_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  used_at     INTEGER
);

CREATE TABLE profiles (
  user_id       INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  headline      TEXT NOT NULL DEFAULT '',
  mood          TEXT NOT NULL DEFAULT '',
  layout_json   TEXT,                             -- the editable Layout document (src/model.ts)
  compiled_json TEXT,                             -- compileLayout() output, rendered by the content Worker
  updated_at    INTEGER NOT NULL
);

CREATE TABLE friends (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  friend_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status     TEXT    NOT NULL CHECK (status IN ('pending', 'accepted')),
  top_rank   INTEGER CHECK (top_rank BETWEEN 1 AND 8),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, friend_id),
  CHECK (user_id <> friend_id)
);
CREATE INDEX friends_by_friend ON friends(friend_id);

CREATE TABLE comments (
  id          INTEGER PRIMARY KEY,
  profile_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  author_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body        TEXT    NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX comments_by_profile ON comments(profile_id, created_at);
CREATE INDEX comments_by_author ON comments(author_id);

CREATE TABLE media (
  key          TEXT    PRIMARY KEY,               -- R2 object key
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content_type TEXT    NOT NULL,
  bytes        INTEGER NOT NULL,
  created_at   INTEGER NOT NULL
);
CREATE INDEX media_by_user ON media(user_id);

-- In-house link analytics. Deliberately holds no user ids: daily counts per domain only.
CREATE TABLE link_stats (
  day     TEXT    NOT NULL,                       -- YYYY-MM-DD (UTC)
  domain  TEXT    NOT NULL,
  action  TEXT    NOT NULL CHECK (action IN ('posted', 'clicked', 'blocked')),
  count   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, domain, action)
);

-- Admin-editable blocklist for the link filter (storefronts, donation platforms, ...).
CREATE TABLE link_blocklist (
  domain    TEXT PRIMARY KEY,
  reason    TEXT NOT NULL DEFAULT '',
  added_at  INTEGER NOT NULL
);

-- Failed sign-in and recovery attempts, keyed by "login:<user>", "ip:<addr>", ...
CREATE TABLE auth_throttle (
  key          TEXT    PRIMARY KEY,
  fails        INTEGER NOT NULL,
  window_start INTEGER NOT NULL,
  locked_until INTEGER NOT NULL DEFAULT 0
);
