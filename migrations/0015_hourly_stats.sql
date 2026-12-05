-- In-house analytics, hour by hour, split by who made the request.
-- Counters only: no user ids, usernames, IP addresses or user agents are stored.
-- who:  'member' (signed in), 'admin' (signed in as an admin), 'test' (throwaway test accounts),
--       'guest' (signed out, looks like a browser), 'bot' (signed out, looks like a script or crawler).
-- kind: 'view' (GET), 'post' (POST), 'error' (any 4xx/5xx answer), 'event' (actions such as a comment).
-- Rows older than 60 days are pruned when an admin opens /admin.
CREATE TABLE hourly_stats (
  hour   TEXT    NOT NULL,                            -- YYYY-MM-DDTHH (UTC)
  who    TEXT    NOT NULL,
  kind   TEXT    NOT NULL,
  count  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (hour, who, kind)
);
