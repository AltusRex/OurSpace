-- Inviters: members an admin trusts to invite people themselves (see server/site/invites.ts).
ALTER TABLE users ADD COLUMN can_invite INTEGER NOT NULL DEFAULT 0;

-- Feedback from the site's Feedback page. .github/workflows/testbed-report.yml copies new rows
-- into GitHub issues without the member's name. Deleting the account deletes its rows here.
CREATE TABLE feedback (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT    NOT NULL CHECK (kind IN ('bug', 'idea', 'other')),
  body        TEXT    NOT NULL,
  page        TEXT    NOT NULL DEFAULT '',            -- site path the member came from, like /edit
  created_at  INTEGER NOT NULL,
  exported_at INTEGER,                                -- when it became a GitHub issue
  issue_url   TEXT
);
CREATE INDEX feedback_by_user ON feedback(user_id, created_at);
CREATE INDEX feedback_unexported ON feedback(exported_at, id);

-- In-house analytics: daily counters only, never per-person rows.
-- name is a route like 'view:/u/:name', a status class like 'status:5xx /edit', or an event like 'event:comment'.
CREATE TABLE daily_stats (
  day    TEXT    NOT NULL,                            -- YYYY-MM-DD (UTC)
  name   TEXT    NOT NULL,
  count  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, name)
);
