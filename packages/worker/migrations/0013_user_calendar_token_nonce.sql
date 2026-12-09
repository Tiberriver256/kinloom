-- Per-user rotatable calendar feed token nonce for tokenized ICS subscriptions.
-- Incrementing calendar_token_nonce immediately invalidates previously issued feed URLs.
ALTER TABLE users ADD COLUMN calendar_token_nonce INTEGER NOT NULL DEFAULT 1;
