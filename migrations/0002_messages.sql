-- Private messages between members. Deleting either account removes the conversation's rows
-- from that person (instant delete-everything covers what they sent and received).
CREATE TABLE messages (
  id           INTEGER PRIMARY KEY,
  sender_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body         TEXT    NOT NULL,
  created_at   INTEGER NOT NULL,
  read_at      INTEGER,
  CHECK (sender_id <> recipient_id)
);
CREATE INDEX messages_by_recipient ON messages(recipient_id, read_at, created_at);
CREATE INDEX messages_by_pair ON messages(sender_id, recipient_id, created_at);
