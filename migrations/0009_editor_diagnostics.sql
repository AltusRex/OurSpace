-- Anonymous, bounded, daily groups: no user IDs, URLs, exception text, or profile data.
CREATE TABLE editor_diagnostics (
  day TEXT NOT NULL,
  build TEXT NOT NULL,
  stage TEXT NOT NULL,
  kind TEXT NOT NULL,
  line INTEGER NOT NULL,
  col INTEGER NOT NULL,
  status INTEGER NOT NULL,
  duration INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (day, build, stage, kind, line, col, status, duration)
);
