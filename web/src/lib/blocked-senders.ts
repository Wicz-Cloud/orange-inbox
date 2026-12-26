import { getDb } from "./db";
import { getMailDbForThread } from "./mail-db";

// Helpers for the block-sender / report-spam flows (issue #74). Block-sender
// adds a row to blocked_senders so the email-worker can suppress future
// inbound from that (mailbox, addr) pair; report-spam additionally stamps
// `spam_reported_by_user_id` on the offending message so a future classifier
// can treat the corpus as labelled training data.

export interface MessageContext {
  messageId: string;
  threadId: string;
  mailboxId: string;
  fromAddr: string;
}

// Resolves a message id the user is allowed to act on. Returns null if the
// message doesn't exist or the user has no access to its mailbox.
//
// Joins messages (mail-plane) with user_mailbox_access (control-plane) in a
// single SELECT — works for the common single-DB deploy. Overflow-DB
// deploys are an existing limitation across the messages/* routes (see
// web/src/app/api/messages/[id]/raw/route.ts).
export async function lookupMessageForUser(
  userId: string,
  messageId: string,
): Promise<MessageContext | null> {
  const row = await getDb()
    .prepare(
      `SELECT m.id AS message_id, m.thread_id, m.mailbox_id, m.from_addr
         FROM messages m
         INNER JOIN user_mailbox_access uma
                 ON uma.mailbox_id = m.mailbox_id AND uma.user_id = ?
        WHERE m.id = ?
        LIMIT 1`,
    )
    .bind(userId, messageId)
    .first<{
      message_id: string;
      thread_id: string;
      mailbox_id: string;
      from_addr: string;
    }>();
  if (!row) return null;
  return {
    messageId: row.message_id,
    threadId: row.thread_id,
    mailboxId: row.mailbox_id,
    fromAddr: row.from_addr,
  };
}

// Insert a (mailbox, addr) into blocked_senders and archive the thread that
// raised the action. Lowercases addr so the email-worker's case-insensitive
// match works as expected. Idempotent — re-blocking is a no-op.
export async function blockSenderAndArchiveThread(
  ctx: MessageContext,
): Promise<void> {
  const addr = ctx.fromAddr.trim().toLowerCase();
  await getDb().batch([
    getDb()
      .prepare(
        `INSERT INTO blocked_senders (mailbox_id, addr)
         VALUES (?, ?)
         ON CONFLICT (mailbox_id, addr) DO NOTHING`,
      )
      .bind(ctx.mailboxId, addr),
    getDb()
      .prepare("DELETE FROM trusted_senders WHERE mailbox_id = ? AND addr = ?")
      .bind(ctx.mailboxId, addr),
    getDb()
      .prepare("UPDATE threads_index SET archived = 1, unread_count = 0 WHERE thread_id = ?")
      .bind(ctx.threadId),
  ]);
}

// The latest inbound message of a thread the user can open. Its sender is the
// one a spam report is about.
export async function lastInboundForUser(
  userId: string,
  threadId: string,
): Promise<MessageContext | null> {
  const access = await getDb()
    .prepare(
      `SELECT ti.mailbox_id FROM threads_index ti
         JOIN user_mailbox_access uma ON uma.mailbox_id = ti.mailbox_id AND uma.user_id = ?
        WHERE ti.thread_id = ?`,
    )
    .bind(userId, threadId)
    .first<{ mailbox_id: string }>();
  if (!access) return null;
  const mailDb = await getMailDbForThread(threadId);
  const row = await mailDb
    .prepare(
      `SELECT id, from_addr FROM messages
        WHERE thread_id = ? AND direction = 'inbound'
        ORDER BY date DESC LIMIT 1`,
    )
    .bind(threadId)
    .first<{ id: string; from_addr: string }>();
  if (!row) return null;
  return { messageId: row.id, threadId, mailboxId: access.mailbox_id, fromAddr: row.from_addr };
}

// What a report changed, so Undo can put exactly that back.
export interface SpamUndo {
  archived: boolean;
  unblock: boolean;
  retrust: boolean;
}

// File the thread in Spam and block its sender. Spam often forges the family's
// own addresses; blocking one would hide real mail from that person, so those
// are filed without a block.
export async function reportSpam(ctx: MessageContext, userId: string): Promise<SpamUndo> {
  const addr = ctx.fromAddr.trim().toLowerCase();
  const before = await getDb()
    .prepare(
      `SELECT
         (SELECT archived FROM threads_index WHERE thread_id = ?1) AS archived,
         EXISTS (SELECT 1 FROM blocked_senders WHERE mailbox_id = ?2 AND addr = ?3) AS blocked,
         EXISTS (SELECT 1 FROM trusted_senders WHERE mailbox_id = ?2 AND addr = ?3) AS trusted,
         EXISTS (SELECT 1 FROM mailboxes m JOIN domains d ON d.id = m.domain_id
                  WHERE lower(m.local_part || '@' || d.name) = ?3) AS own`,
    )
    .bind(ctx.threadId, ctx.mailboxId, addr)
    .first<{ archived: number; blocked: number; trusted: number; own: number }>();
  const own = before?.own === 1;

  await flagMessageAsSpamReported(ctx, userId);
  if (!own) await blockSenderAndArchiveThread(ctx);
  await fileThreadAsSpam(ctx.threadId);

  return {
    archived: before?.archived === 1,
    unblock: !own && before?.blocked !== 1,
    retrust: !own && before?.trusted === 1,
  };
}

// Unlike markNotSpam, this doesn't start trusting the sender: a mis-click says
// nothing about them.
export async function undoReportSpam(ctx: MessageContext, undo: SpamUndo): Promise<void> {
  const addr = ctx.fromAddr.trim().toLowerCase();
  const db = getDb();
  const mailDb = await getMailDbForThread(ctx.threadId);
  await mailDb
    .prepare("UPDATE messages SET spam_reported_by_user_id = NULL WHERE id = ?")
    .bind(ctx.messageId)
    .run();
  const statements = [
    db
      .prepare(
        "UPDATE threads_index SET spam_at = NULL, spam_reasons = NULL, archived = ? WHERE thread_id = ?",
      )
      .bind(undo.archived ? 1 : 0, ctx.threadId),
  ];
  if (undo.unblock) {
    statements.push(
      db
        .prepare("DELETE FROM blocked_senders WHERE mailbox_id = ? AND addr = ?")
        .bind(ctx.mailboxId, addr),
    );
  }
  if (undo.retrust) {
    statements.push(
      db
        .prepare(
          `INSERT INTO trusted_senders (mailbox_id, addr) VALUES (?, ?)
           ON CONFLICT (mailbox_id, addr) DO NOTHING`,
        )
        .bind(ctx.mailboxId, addr),
    );
  }
  await db.batch(statements);
}

// File the thread in Spam, which also starts its retention clock.
export async function fileThreadAsSpam(threadId: string): Promise<void> {
  await getDb()
    .prepare(
      `UPDATE threads_index
          SET spam_at = unixepoch(), spam_reasons = ?, archived = 1, unread_count = 0
        WHERE thread_id = ?`,
    )
    .bind(JSON.stringify(["Reported as spam"]), threadId)
    .run();
}

// "Not spam": move the thread back to the inbox and trust its sender, undoing
// any earlier block or report so the next message isn't filed again.
export async function markNotSpam(ctx: MessageContext): Promise<void> {
  const addr = ctx.fromAddr.trim().toLowerCase();
  const db = getDb();
  const mailDb = await getMailDbForThread(ctx.threadId);
  await mailDb
    .prepare("UPDATE messages SET spam_reported_by_user_id = NULL WHERE thread_id = ?")
    .bind(ctx.threadId)
    .run();
  await db.batch([
    db
      .prepare("DELETE FROM blocked_senders WHERE mailbox_id = ? AND addr = ?")
      .bind(ctx.mailboxId, addr),
    db
      .prepare(
        `INSERT INTO trusted_senders (mailbox_id, addr) VALUES (?, ?)
         ON CONFLICT (mailbox_id, addr) DO NOTHING`,
      )
      .bind(ctx.mailboxId, addr),
    db
      .prepare(
        `UPDATE threads_index SET spam_at = NULL, spam_reasons = NULL, archived = 0
          WHERE thread_id = ?`,
      )
      .bind(ctx.threadId),
  ]);
}

// Set `messages.spam_reported_by_user_id` on a single message. Lives in the
// mail DB the message's thread is pinned to.
export async function flagMessageAsSpamReported(
  ctx: MessageContext,
  userId: string,
): Promise<void> {
  const mailDb = await getMailDbForThread(ctx.threadId);
  await mailDb
    .prepare("UPDATE messages SET spam_reported_by_user_id = ? WHERE id = ?")
    .bind(userId, ctx.messageId)
    .run();
}
