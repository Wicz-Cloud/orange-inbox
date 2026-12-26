-- AI sorting (email-worker/src/ai-classify.ts). Control DB only.
--
--   labels.auto_apply  1 = the classifier may apply this label to new mail it
--                      fits. Only admins can turn it on, because it affects
--                      everyone's mail.
--   ai_usage           Workers AI calls per UTC day, from both Workers. Each
--                      call first takes one from AI_DAILY_LIMIT in a single
--                      statement, so the cap is exact.

ALTER TABLE labels ADD COLUMN auto_apply INTEGER NOT NULL DEFAULT 0;

CREATE TABLE ai_usage (
  day   TEXT PRIMARY KEY,          -- 'YYYY-MM-DD', when Cloudflare's free allowance resets
  calls INTEGER NOT NULL
);
