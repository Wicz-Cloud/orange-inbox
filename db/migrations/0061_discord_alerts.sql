-- Opt-in new-mail alerts to a Discord channel. One webhook per user, set in
-- Settings. NULL = off. The URL is a credential (anyone holding it can post to
-- the channel), so the API only ever says whether one is set.

ALTER TABLE users ADD COLUMN discord_webhook_url TEXT;
