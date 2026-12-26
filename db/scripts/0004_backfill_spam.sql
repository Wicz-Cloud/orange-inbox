-- Move spam that arrived before the filter (0058) into Spam.
--
-- One-shot script, NOT a tracked migration. Run after 0058 is applied:
--   cd web && npx wrangler d1 execute orange-inbox \
--     --remote --file ../db/scripts/0004_backfill_spam.sql
--
-- Uses only the filter's strongest rule: every message in the thread failed
-- SPF, DKIM and DMARC. Skips starred threads, threads someone replied in, and
-- senders who are contacts, VIPs or trusted. Nothing is deleted here, but the
-- normal retention clock (30 days) starts now, so review Spam before then.
-- Safe to re-run.
--
-- To undo right after running it:
--   UPDATE threads_index SET spam_at = NULL, spam_reasons = NULL, archived = 0
--    WHERE spam_reasons = '["Sender failed every authentication check (older mail)"]';
-- (Threads you had archived by hand before the run come back to the inbox too.)

UPDATE threads_index
   SET spam_at = unixepoch(),
       spam_reasons = '["Sender failed every authentication check (older mail)"]',
       archived = 1,
       unread_count = 0
 WHERE spam_at IS NULL
   AND starred = 0
   AND EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = threads_index.thread_id)
   AND NOT EXISTS (
     SELECT 1 FROM messages m
      WHERE m.thread_id = threads_index.thread_id
        AND (m.direction = 'outbound'
             OR m.auth_results IS NULL
             OR json_extract(m.auth_results, '$.spf')   IN ('pass', 'temperror')
             OR json_extract(m.auth_results, '$.dkim')  IN ('pass', 'temperror')
             OR json_extract(m.auth_results, '$.dmarc') IN ('pass', 'temperror')
             OR lower(m.from_addr) IN (SELECT addr FROM vip_senders)
             OR EXISTS (SELECT 1 FROM contacts c
                         WHERE c.mailbox_id = m.mailbox_id AND c.email_lc = lower(m.from_addr))
             OR EXISTS (SELECT 1 FROM trusted_senders t
                         WHERE t.mailbox_id = m.mailbox_id AND t.addr = lower(m.from_addr)))
   );
