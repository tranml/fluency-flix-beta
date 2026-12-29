CREATE TABLE users (
  id TEXT PRIMARY KEY,              -- the Firebase user ID
  username TEXT NOT NULL UNIQUE,    -- always lowercase, without the @
  created_at INTEGER NOT NULL       -- times are in milliseconds, like Date.now()
);

CREATE TABLE chats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('dm', 'group')),
  dm_key TEXT UNIQUE,               -- both user IDs, so two people have only one DM
  created_at INTEGER NOT NULL
);

CREATE TABLE members (
  chat_id INTEGER NOT NULL REFERENCES chats(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  PRIMARY KEY (chat_id, user_id)
);

CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL REFERENCES chats(id),
  sender_id TEXT NOT NULL REFERENCES users(id),
  client_id TEXT NOT NULL,          -- made by the browser, so a retry is not saved twice
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,

  -- where the message was sent from
  source TEXT NOT NULL CHECK (source IN ('chat', 'home', 'watch')),
  source_playlist TEXT,             -- only for 'watch'
  source_video TEXT,                -- only for 'watch'
  source_time INTEGER,              -- seconds into the video, if known

  reply_to_id INTEGER REFERENCES messages(id),
  topic TEXT NOT NULL,              -- 'chat', 'home' or 'watch:<video slug>'

  UNIQUE (sender_id, client_id)
);

CREATE INDEX members_by_user ON members (user_id);
CREATE INDEX messages_by_chat ON messages (chat_id, id);
CREATE INDEX messages_by_topic ON messages (chat_id, topic, id);