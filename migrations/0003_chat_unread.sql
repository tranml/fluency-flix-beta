-- the bookmark: the last message this person read in this chat
ALTER TABLE members
ADD COLUMN last_read_id INTEGER NOT NULL DEFAULT 0;

-- start with everything read, or all old messages would suddenly be "new"
UPDATE members
SET
    last_read_id = COALESCE(
        (
            SELECT MAX(id)
            FROM messages
            WHERE
                chat_id = members.chat_id
        ),
        0
    );