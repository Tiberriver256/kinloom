-- Additive per-user nonce for revocable personal podcast RSS feed tokens.
-- Incrementing podcast_token_nonce immediately invalidates previously issued feed and audio URLs.
ALTER TABLE users ADD COLUMN podcast_token_nonce INTEGER NOT NULL DEFAULT 1;
