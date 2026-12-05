-- Connected scripts ("spaces"): a host profile's shared board that friends' profiles join.
-- See src/script/spaces.ts. Deleting the host removes its spaces and everything in them;
-- deleting a member or a player removes their pairing and their rows.

-- A space a profile hosts, declared by `--@space name kind` in one of its scripts. Removing the
-- line closes it (closed_at) but keeps the board, so putting the line back reopens it.
CREATE TABLE spaces (
  id          INTEGER PRIMARY KEY,
  owner_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT    NOT NULL,
  kind        TEXT    NOT NULL,
  created_at  INTEGER NOT NULL,
  closed_at   INTEGER,
  UNIQUE (owner_id, name)
);

-- A friend's profile paired with a space by `--@join host/name` in one of its scripts.
CREATE TABLE space_members (
  space_id    INTEGER NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  member_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at   INTEGER NOT NULL,
  PRIMARY KEY (space_id, member_id)
);
CREATE INDEX space_members_by_member ON space_members(member_id);

-- A visitor who pressed Join on a space, and their best score on its board (NULL until the
-- first score). The row is their consent: nothing is saved for a visitor without one.
CREATE TABLE space_players (
  space_id    INTEGER NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at   INTEGER NOT NULL,
  best        INTEGER,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (space_id, user_id)
);
CREATE INDEX space_players_by_board ON space_players(space_id, best DESC);
CREATE INDEX space_players_by_user ON space_players(user_id);
