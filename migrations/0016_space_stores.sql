-- Connected scripts, phase 2: shared stores and counters (see src/script/spaces.ts).

-- A counter space's one shared number. Boards and stores leave it at 0.
ALTER TABLE spaces ADD COLUMN counter INTEGER NOT NULL DEFAULT 0;

-- A store space's entries. Each visitor writes only their own rows (one per key), so nobody can
-- overwrite anyone else's. Visitors join first (space_players), like boards. Deleting the
-- space, or the visitor's account, removes their rows; so does leaving the space.
CREATE TABLE space_entries (
  space_id    INTEGER NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key         TEXT    NOT NULL,
  value       TEXT    NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (space_id, user_id, key)
);
CREATE INDEX space_entries_by_space ON space_entries(space_id, updated_at DESC);
CREATE INDEX space_entries_by_user ON space_entries(user_id);
