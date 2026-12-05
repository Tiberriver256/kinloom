-- Additive migration 0012: persist validated post-login destination on magic_links
-- so mobile in-app browser handoffs land on the intended route after sign-in.
ALTER TABLE magic_links ADD COLUMN next_path TEXT;
