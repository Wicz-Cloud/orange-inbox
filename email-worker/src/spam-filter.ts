import { DEFAULT_SPAM_THRESHOLD, scoreSpam } from "./spam";
import type { ThreadMatch } from "./thread";
import type { Env, ParsedMessage } from "./types";

export interface SpamDecision {
  thread: ThreadMatch;
  // Reasons when the message is filed as spam, null when it isn't.
  spam: string[] | null;
}

// Decides whether an inbound message is spam and which thread it belongs in.
//
// Threading matters because findOrCreateThread falls back to matching by
// subject. Without the split below, a real "Hello" could join a spam thread and
// be purged with it, or spam could join a real conversation.
//
// `allowlisted` is the kid-safe allowlist verdict from resolveHold.
export async function applySpamFilter(
  env: Env,
  mailboxId: string,
  parsed: ParsedMessage,
  thread: ThreadMatch,
  allowlisted: boolean,
): Promise<SpamDecision> {
  const threshold = numberVar(env.SPAM_THRESHOLD, DEFAULT_SPAM_THRESHOLD);
  if (threshold <= 0) return { thread, spam: null };

  try {
    const { trusted, threadReasons } = await loadContext(env, mailboxId, parsed, thread);
    // A forged From must not inherit the real sender's trust.
    const exempt = (allowlisted || trusted) && parsed.authResults?.dmarc !== "fail";
    const { score, reasons } = exempt ? { score: 0, reasons: [] } : scoreSpam(parsed);
    return decide(thread, { isSpam: score >= threshold, reasons, exempt, threadReasons });
  } catch (err) {
    // Fail open: a filter problem must never cost a message.
    console.error("spam filter failed", err);
    return { thread, spam: null };
  }
}

export function decide(
  thread: ThreadMatch,
  v: { isSpam: boolean; reasons: string[]; exempt: boolean; threadReasons: string[] | null },
): SpamDecision {
  const fresh = (): ThreadMatch => ({
    threadId: crypto.randomUUID(),
    isNew: true,
    subjectNormalized: thread.subjectNormalized,
  });
  const threadIsSpam = v.threadReasons !== null;

  if (thread.isNew) return { thread, spam: v.isSpam ? v.reasons : null };

  if (thread.matchedBy === "references") {
    // Follow-up to spam stays with it, unless the sender is now trusted.
    if (threadIsSpam) {
      return v.exempt ? { thread: fresh(), spam: null } : { thread, spam: v.threadReasons };
    }
    // A reply that cites a Message-ID from a real conversation is not spam.
    return { thread, spam: null };
  }

  // Subject-only match: spam never shares a thread with anything else.
  if (v.isSpam) return { thread: fresh(), spam: v.reasons };
  return { thread: threadIsSpam ? fresh() : thread, spam: null };
}

// One round-trip: Workers Free caps D1 queries per invocation.
async function loadContext(
  env: Env,
  mailboxId: string,
  parsed: ParsedMessage,
  thread: ThreadMatch,
): Promise<{ trusted: boolean; threadReasons: string[] | null }> {
  // Contacts are only created by hand or by sending to someone, so a contact
  // row means the user knows this address.
  const row = await env.DB
    .prepare(
      `SELECT
         (EXISTS (SELECT 1 FROM trusted_senders WHERE mailbox_id = ?1 AND addr = ?2)
          OR EXISTS (SELECT 1 FROM contacts WHERE mailbox_id = ?1 AND email_lc = ?2)
          OR EXISTS (SELECT 1 FROM vip_senders v
                       JOIN user_mailbox_access uma
                         ON uma.user_id = v.user_id AND uma.mailbox_id = ?1
                      WHERE v.addr = ?2)) AS trusted,
         (SELECT COALESCE(spam_reasons, '[]') FROM threads_index
           WHERE thread_id = ?3 AND spam_at IS NOT NULL) AS thread_reasons`,
    )
    .bind(mailboxId, parsed.from.addr.trim().toLowerCase(), thread.threadId)
    .first<{ trusted: number; thread_reasons: string | null }>();
  return {
    trusted: row?.trusted === 1,
    threadReasons: row?.thread_reasons ? (JSON.parse(row.thread_reasons) as string[]) : null,
  };
}

export function numberVar(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}
