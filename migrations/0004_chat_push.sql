-- one row for each browser that wants notifications
CREATE TABLE push_devices (
    endpoint TEXT PRIMARY KEY, -- the address at Google, Mozilla or Apple
    user_id TEXT NOT NULL REFERENCES users (id),
    p256dh TEXT NOT NULL, -- two keys from the browser, to encrypt for it
    auth TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE INDEX push_devices_user ON push_devices (user_id, created_at);