CREATE TABLE blocks (
  blocker_id TEXT NOT NULL REFERENCES users(id),   -- who pressed Block
  blocked_id TEXT NOT NULL REFERENCES users(id),   -- who can't write anymore
  created_at INTEGER NOT NULL,
  PRIMARY KEY (blocker_id, blocked_id)
);

-- who started the chat, so we can count new chats per person
ALTER TABLE chats ADD COLUMN created_by TEXT REFERENCES users(id);

-- these make counting fast
CREATE INDEX chats_by_creator ON chats (created_by, created_at);
CREATE INDEX messages_by_sender ON messages (sender_id, created_at);