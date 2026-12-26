-- Automatic spam filter (extends 0015_block_spam).
--
-- Control DB only; mail DBs are untouched, so overflow DBs need no manual step.
--
--   threads_index.spam_at       unix seconds the thread was filed as spam, by
--                               the ingest filter or by "Report spam". NULL =
--                               not spam. The cron purge deletes threads whose
--                               spam_at is older than SPAM_RETENTION_DAYS.
--   threads_index.spam_reasons  JSON array of human-readable reasons.
--   trusted_senders             "Not spam" counterpart of blocked_senders. Mail
--                               from these addresses skips the filter unless
--                               it fails DMARC.
--
-- The backfill moves already-reported threads onto the new column so they stay
-- in the Spam view. Their retention clock starts now, not at report time. It
-- only sees messages in the primary DB: threads in an overflow DB stay archived
-- and drop out of the Spam view.

ALTER TABLE threads_index ADD COLUMN spam_at INTEGER;
ALTER TABLE threads_index ADD COLUMN spam_reasons TEXT;

CREATE INDEX threads_index_spam
  ON threads_index(spam_at)
  WHERE spam_at IS NOT NULL;

CREATE TABLE trusted_senders (
  mailbox_id  TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
  addr        TEXT NOT NULL,
  trusted_at  INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (mailbox_id, addr)
);

UPDATE threads_index
   SET spam_at = unixepoch(), spam_reasons = '["Reported as spam"]'
 WHERE archived = 1
   AND thread_id IN (
     SELECT thread_id FROM messages WHERE spam_reported_by_user_id IS NOT NULL
   );
