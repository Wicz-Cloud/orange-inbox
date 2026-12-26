import { classifyWithAi, type AiVerdict } from "./ai-classify";
import { DEFAULT_SPAM_THRESHOLD, scoreSpam } from "./spam";
import type { ThreadMatch } from "./thread";
import type { Env, ParsedMessage } from "./types";

export interface SpamDecision {
  thread: ThreadMatch;
  // Reasons when the message is filed as spam, null when it isn't.
  spam: string[] | null;
}

// Points for the AI's opinion, on the same scale as spam.ts. Only a sender this
// mailbox has never had wanted mail from can be convicted by AI alone (5). For
// a known sender it takes the rules' agreement too, so a misjudged newsletter
// or relative doesn't vanish into Spam.
export function aiPoints(ai: AiVerdict | null, knownSender: boolean): number {
  if (ai?.junk === "yes") return knownSender ? 2 : 5;
  if (ai?.junk === "maybe") return knownSender ? 0 : 2;
  return 0;
}

// Decides whether an inbound message is spam and which thread it belongs in.
//
// Threading matters because findOrCreateThread falls back to matching by
// subject. Without the split below, a real "Hello" could join a spam thread and
// be purged with it, or spam could join a real conversation.
//
// `allowlisted` is the kid-safe allowlist verdict from resolveHold. Approved mail
// to a kid's mailbox is never sent to the AI model.
export async function applySpamFilter(
  env: Env,
  mailboxId: string,
  parsed: ParsedMessage,
  thread: ThreadMatch,
  allowlisted: boolean,
): Promise<SpamDecision & { ai: AiVerdict | null }> {
  const classify = async () => (allowlisted ? null : classifyWithAi(env, mailboxId, parsed));
  const threshold = numberVar(env.SPAM_THRESHOLD, DEFAULT_SPAM_THRESHOLD);
  if (threshold <= 0) return { thread, spam: null, ai: await classify() };

  try {
    const { trusted, known, threadReasons } = await loadContext(env, mailboxId, parsed, thread);
    // A forged From must not inherit the real sender's trust.
    const forged = parsed.authResults?.dmarc === "fail";
    const exempt = (allowlisted || trusted) && !forged;
    const rules = exempt ? { score: 0, reasons: [] } : scoreSpam(parsed);
    // Mail the rules already convict doesn't need a model.
    const ai = rules.score >= threshold ? null : await classify();
    const extra = exempt ? 0 : aiPoints(ai, known && !forged);
    const isSpam = rules.score + extra >= threshold;
    const reasons = extra > 0 ? [...rules.reasons, "AI check: looks like junk or a scam"] : rules.reasons;
    return { ...decide(thread, { isSpam, reasons, exempt, threadReasons }), ai };
  } catch (err) {
    // Fail open: a filter problem must never cost a message.
    console.error("spam filter failed", err);
    return { thread, spam: null, ai: null };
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

async function loadContext(
  env: Env,
  mailboxId: string,
  parsed: ParsedMessage,
  thread: ThreadMatch,
): Promise<{ trusted: boolean; known: boolean; threadReasons: string[] | null }> {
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
         EXISTS (SELECT 1 FROM threads_index
                  WHERE mailbox_id = ?1 AND lower(last_from_addr) = ?2
                    AND spam_at IS NULL) AS known,
         (SELECT COALESCE(spam_reasons, '[]') FROM threads_index
           WHERE thread_id = ?3 AND spam_at IS NOT NULL) AS thread_reasons`,
    )
    .bind(mailboxId, parsed.from.addr.trim().toLowerCase(), thread.threadId)
    .first<{ trusted: number; known: number; thread_reasons: string | null }>();
  return {
    trusted: row?.trusted === 1,
    known: row?.known === 1,
    threadReasons: row?.thread_reasons ? (JSON.parse(row.thread_reasons) as string[]) : null,
  };
}

export function numberVar(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}
