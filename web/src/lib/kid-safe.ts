import { getDb } from "./db";

// Kid-safe mailboxes (0057): mailboxes.hold_unknown = 1 plus the approved
// contacts in sender_allowlist. The email-worker holds inbound mail from anyone
// else (email-worker/src/allowlist.ts); this module is the outbound half. The
// restriction belongs to the mailbox, so it also applies to a parent sending
// from a kid's address.

// One bare address, nothing else. "a@evil.com,b@school.org" or
// "x <a@evil.com>" must not slip past a domain match.
const BARE_ADDRESS = /^[^\s@,;:<>()[\]"\\]+@[a-z0-9.-]+$/;
const PATTERN = /^(?:[a-z0-9._+-]+)?@(?:[a-z0-9-]+\.)+[a-z]{2,}$/;

// Same pattern rules as senderAllowed() in the email-worker: an exact address
// ("nana@example.com") or a whole domain ("@school.org"), no subdomains.
export function recipientAllowed(recipient: string, patterns: readonly string[]): boolean {
  const addr = recipient.trim().toLowerCase();
  if (!BARE_ADDRESS.test(addr)) return false;
  const domain = addr.slice(addr.lastIndexOf("@"));
  return patterns.some(p => (p.startsWith("@") ? p === domain : p === addr));
}

// Recipients this mailbox may not write to. Empty for unrestricted mailboxes.
// Addresses on the family's own domains are always allowed. Throws on a DB
// error, which stops the send: this check must fail closed.
export async function unapprovedRecipients(
  mailboxId: string,
  recipients: readonly string[],
): Promise<string[]> {
  const db = getDb();
  const box = await db
    .prepare("SELECT hold_unknown FROM mailboxes WHERE id = ?")
    .bind(mailboxId)
    .first<{ hold_unknown: number }>();
  if (box?.hold_unknown === 0) return [];

  const { results } = await db
    .prepare(
      `SELECT lower(pattern) AS pattern FROM sender_allowlist WHERE mailbox_id = ?
       UNION SELECT '@' || lower(name) FROM domains`,
    )
    .bind(mailboxId)
    .all<{ pattern: string }>();
  const patterns = (results ?? []).map(r => r.pattern);
  return recipients.filter(r => !recipientAllowed(r, patterns));
}

export function unapprovedMessage(recipients: readonly string[]): string {
  return `This mailbox can only email approved contacts. Ask a parent to approve: ${recipients.join(", ")}`;
}

export interface KidSafeSettings {
  restricted: boolean;
  patterns: string[];
}

export async function getKidSafeSettings(mailboxId: string): Promise<KidSafeSettings | null> {
  const db = getDb();
  const box = await db
    .prepare("SELECT hold_unknown FROM mailboxes WHERE id = ?")
    .bind(mailboxId)
    .first<{ hold_unknown: number }>();
  if (!box) return null;
  const { results } = await db
    .prepare("SELECT pattern FROM sender_allowlist WHERE mailbox_id = ? ORDER BY pattern")
    .bind(mailboxId)
    .all<{ pattern: string }>();
  return { restricted: box.hold_unknown === 1, patterns: (results ?? []).map(r => r.pattern) };
}

// Lowercased, deduplicated patterns, or the first entry that isn't one.
export function parsePatterns(
  raw: readonly unknown[],
): { ok: true; patterns: string[] } | { ok: false; invalid: string } {
  const out = new Set<string>();
  for (const r of raw) {
    const p = String(r).trim().toLowerCase();
    if (!p) continue;
    if (!PATTERN.test(p)) return { ok: false, invalid: p };
    out.add(p);
  }
  return { ok: true, patterns: [...out] };
}

// Inbound holding delivers to the domain's held@ mailbox, and without one it
// lets strangers' mail through. So a mailbox can't be restricted before then.
export async function hasHeldMailbox(mailboxId: string): Promise<boolean> {
  const row = await getDb()
    .prepare(
      `SELECT 1 AS hit FROM mailboxes held
         JOIN mailboxes mb ON mb.domain_id = held.domain_id
        WHERE mb.id = ? AND held.local_part = 'held'`,
    )
    .bind(mailboxId)
    .first();
  return row !== null;
}

export async function saveKidSafeSettings(mailboxId: string, s: KidSafeSettings): Promise<void> {
  const db = getDb();
  await db.batch([
    db
      .prepare("UPDATE mailboxes SET hold_unknown = ? WHERE id = ?")
      .bind(s.restricted ? 1 : 0, mailboxId),
    db.prepare("DELETE FROM sender_allowlist WHERE mailbox_id = ?").bind(mailboxId),
    ...s.patterns.map(p =>
      db.prepare("INSERT INTO sender_allowlist (mailbox_id, pattern) VALUES (?, ?)").bind(mailboxId, p),
    ),
  ]);
}
