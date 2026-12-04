-- "My boxes": boxes a member saved from the editor to add again later (with their style,
-- children and script). Private to the member; deleted with the account.
CREATE TABLE saved_boxes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  box_json    TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX saved_boxes_by_user ON saved_boxes(user_id, id);
