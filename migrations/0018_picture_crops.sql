-- Cropped profile pictures. A member's profile picture is still one of their own photos
-- (users.picture_photo_id); this table holds the square crop of it they chose, saved as its own
-- small file in R2 (photos/<random>.<ext>, served like any photo). The crop carries the source
-- photo's fingerprint, so tracing it names whoever first uploaded the picture.
-- At most one crop per member. It goes when the source photo or the account goes.

CREATE TABLE picture_crops (
  user_id       INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  photo_id      INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  object_key    TEXT    NOT NULL UNIQUE,
  content_type  TEXT    NOT NULL,
  bytes         INTEGER NOT NULL,
  fingerprint   TEXT    NOT NULL DEFAULT '',
  -- A small daily allowance of re-crops: crops saved since window_start.
  saves         INTEGER NOT NULL DEFAULT 1,
  window_start  INTEGER NOT NULL,
  created_at    INTEGER NOT NULL
);
CREATE INDEX picture_crops_by_photo ON picture_crops(photo_id);
CREATE INDEX picture_crops_by_fingerprint ON picture_crops(fingerprint);
