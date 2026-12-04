-- Batch 2 of the MySpace-era features: photo albums, photo comments and profile pictures.
-- The files themselves are in R2 (bucket ourspace-photos); object_key is the R2 key. Deleting an
-- account removes these rows by cascade, and the delete handler removes the R2 objects first.

CREATE TABLE albums (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       TEXT    NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX albums_by_user ON albums(user_id, created_at);

CREATE TABLE photos (
  id            INTEGER PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  album_id      INTEGER REFERENCES albums(id) ON DELETE SET NULL,   -- NULL = not in an album
  object_key    TEXT    NOT NULL UNIQUE,                            -- photos/<random>.<ext>
  content_type  TEXT    NOT NULL,
  bytes         INTEGER NOT NULL,
  caption       TEXT    NOT NULL DEFAULT '',
  -- The fingerprint written into the file (server/shared/fingerprint.ts): it names the account that
  -- first uploaded this picture to OurSpace, which may be someone else if it was re-uploaded.
  fingerprint   TEXT    NOT NULL DEFAULT '',
  created_at    INTEGER NOT NULL
);
CREATE INDEX photos_by_user ON photos(user_id, created_at);
CREATE INDEX photos_by_album ON photos(album_id, created_at);
-- Admin tracing lists every copy of a picture by its fingerprint.
CREATE INDEX photos_by_fingerprint ON photos(fingerprint);

CREATE TABLE photo_comments (
  id          INTEGER PRIMARY KEY,
  photo_id    INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  author_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body        TEXT    NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX photo_comments_by_photo ON photo_comments(photo_id, created_at);
CREATE INDEX photo_comments_by_author ON photo_comments(author_id);

-- The member's profile picture: one of their own photos.
ALTER TABLE users ADD COLUMN picture_photo_id INTEGER REFERENCES photos(id) ON DELETE SET NULL;
