-- Approval requests from kid-safe mailboxes (0057). When someone writes to a
-- recipient who isn't an approved contact, the message is kept here instead of
-- being refused, and admins are notified. Approving adds the refused addresses
-- to sender_allowlist and copies payload_json into scheduled_messages, whose
-- dispatcher sends it.
--
-- payload_json has the same shape as scheduled_messages.payload_json.
-- recipients_json is the refused addresses only: what an approval would add.

PRAGMA foreign_keys = ON;

CREATE TABLE send_approvals (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mailbox_id      TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
  payload_json    TEXT NOT NULL,
  recipients_json TEXT NOT NULL,
  scheduled_for   INTEGER,              -- requested send time, NULL = right away
  status          TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending','approved','denied','cancelled')),
  created_at      INTEGER NOT NULL DEFAULT (unixepoch()),
  decided_at      INTEGER,
  decided_by      TEXT REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX send_approvals_pending ON send_approvals(created_at) WHERE status = 'pending';
CREATE INDEX send_approvals_user ON send_approvals(user_id, created_at DESC);
