-- the name of a group; empty for a DM
ALTER TABLE chats ADD COLUMN title TEXT;

-- made by the browser, so a retry doesn't create the group twice
ALTER TABLE chats ADD COLUMN client_id TEXT;

CREATE UNIQUE INDEX chats_by_client ON chats (created_by, client_id);