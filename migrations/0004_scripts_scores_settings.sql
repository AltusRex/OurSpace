-- Best score per visitor on each profile's script game (High scores box). Deleting either
-- account removes the row.
CREATE TABLE scores (
  profile_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  score       INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (profile_id, user_id)
);
CREATE INDEX scores_by_profile ON scores(profile_id, score DESC);

-- Admin-adjustable settings (see server/shared/settings.ts for the keys and defaults).
CREATE TABLE site_settings (
  key         TEXT    PRIMARY KEY,
  value       TEXT    NOT NULL,
  updated_at  INTEGER NOT NULL
);
