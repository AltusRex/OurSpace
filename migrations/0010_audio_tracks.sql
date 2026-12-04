CREATE TABLE audio_tracks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  object_key TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK(bytes > 0),
  created_at INTEGER NOT NULL,
  ready INTEGER NOT NULL DEFAULT 0 CHECK(ready IN (0,1))
);
CREATE INDEX audio_tracks_owner ON audio_tracks(user_id, created_at);
