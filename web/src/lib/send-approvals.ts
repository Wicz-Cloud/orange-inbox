import { postApprovalAlert } from "./approval-webhook";
import { getCtx, getDb } from "./db";
import { htmlToText } from "./html-text";
import { findIdentity } from "./identities";
import { parsePatterns } from "./kid-safe";
import { pushToUsers } from "./push-users";
import { RecipientsNotAllowedError, SendError } from "./send";

// Approval requests for kid-safe mailboxes (0060): a message to someone who
// isn't an approved contact waits here until an admin decides.

// Enough for real use, few enough that a kid can't flood a parent's phone.
const MAX_PENDING_PER_USER = 20;

// The /api/messages body, stored verbatim for the scheduled-send dispatcher.
export interface HeldPayload {
  from_mailbox_id?: string;
  send_as_alias_id?: string;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string;
  body?: string;
  reply_to_message_id?: string;
  draft_id?: string;
  attachment_ids?: string[];
  confidential?: { expires_at?: number; passcode?: string | null };
  track_opens?: boolean;
}

interface Requester {
  id: string;
  display_name: string | null;
  email: string;
}

// Exact addresses an approval would add. Null when an entry isn't one bare
// address ("a@x.com,b@y.com", "Nana <n@x.com>"): nobody can approve that, so the
// send is refused and the sender has to fix it.
export function approvableAddresses(refused: readonly string[]): string[] | null {
  const parsed = parsePatterns(refused);
  if (!parsed.ok || parsed.patterns.length === 0) return null;
  return parsed.patterns.some(p => p.startsWith("@")) ? null : parsed.patterns;
}

export async function requestApproval(
  user: Requester,
  payload: HeldPayload,
  err: RecipientsNotAllowedError,
  scheduledFor: number | null,
): Promise<string> {
  const mailboxId = payload.from_mailbox_id ?? "";
  const identity = await findIdentity(user.id, mailboxId);
  if (!identity || identity.role === "reader") {
    throw new SendError("not_authorised", "You can't send from that mailbox.");
  }
  const addresses = approvableAddresses(err.refused);
  if (!addresses) throw err;

  const db = getDb();
  // Sending the same draft again replaces the earlier request, so an approval
  // can't send both copies.
  await db
    .prepare(
      `UPDATE send_approvals SET status = 'cancelled', decided_at = unixepoch()
        WHERE user_id = ? AND status = 'pending'
          AND json_extract(payload_json, '$.draft_id') = ?`,
    )
    .bind(user.id, payload.draft_id ?? null)
    .run();

  const id = crypto.randomUUID();
  const res = await db
    .prepare(
      `INSERT INTO send_approvals (id, user_id, mailbox_id, payload_json, recipients_json, scheduled_for)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6
        WHERE (SELECT COUNT(*) FROM send_approvals WHERE user_id = ?2 AND status = 'pending') < ?7`,
    )
    .bind(
      id,
      user.id,
      mailboxId,
      JSON.stringify(payload),
      JSON.stringify(addresses),
      scheduledFor,
      MAX_PENDING_PER_USER,
    )
    .run();
  if (!res.meta.changes) {
    throw new SendError(
      "too_many_pending",
      "Too many messages are already waiting for a parent. Ask them to look at those first.",
    );
  }

  const { results: admins } = await db
    .prepare("SELECT id FROM users WHERE is_admin = 1")
    .all<{ id: string }>();
  getCtx().waitUntil(
    pushToUsers(
      (admins ?? []).map(a => a.id),
      {
        title: `${user.display_name?.trim() || user.email} wants to email someone new`,
        body: `${addresses.join(", ")}: ${payload.subject || "(no subject)"}`.slice(0, 180),
        url: "/inbox/approvals",
        approvalId: id,
      },
    ),
  );
  getCtx().waitUntil(postApprovalAlert());
  return id;
}

export interface ApprovalRow {
  id: string;
  requester: string;
  mailbox: string;
  // Addresses that approving would add to the mailbox's contacts.
  newContacts: string[];
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  attachments: string[];
  scheduled_for: number | null;
  status: "pending" | "approved" | "denied" | "cancelled";
  created_at: number;
}

const SELECT_APPROVAL = `
  SELECT sa.id, sa.payload_json, sa.recipients_json, sa.scheduled_for, sa.status, sa.created_at,
         COALESCE(NULLIF(u.display_name, ''), u.email) AS requester,
         mb.local_part || '@' || d.name AS mailbox,
         (SELECT json_group_array(COALESCE(tu.filename, 'attachment'))
            FROM json_each(sa.payload_json, '$.attachment_ids') j
            JOIN temp_uploads tu ON tu.id = j.value AND tu.user_id = sa.user_id) AS attachments_json
    FROM send_approvals sa
    JOIN users u ON u.id = sa.user_id
    JOIN mailboxes mb ON mb.id = sa.mailbox_id
    JOIN domains d ON d.id = mb.domain_id`;

interface DbRow {
  id: string;
  payload_json: string;
  recipients_json: string;
  scheduled_for: number | null;
  status: ApprovalRow["status"];
  created_at: number;
  requester: string;
  mailbox: string;
  attachments_json: string;
}

// The payload is whatever the sender posted. One odd field must not break the
// page an admin needs to deal with it.
function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.map(String) : v ? [String(v)] : [];
}

function toApproval(r: DbRow): ApprovalRow {
  const p = JSON.parse(r.payload_json) as HeldPayload;
  return {
    id: r.id,
    requester: r.requester,
    mailbox: r.mailbox,
    newContacts: JSON.parse(r.recipients_json) as string[],
    to: strings(p.to),
    cc: strings(p.cc),
    bcc: strings(p.bcc),
    subject: String(p.subject ?? ""),
    text: htmlToText(String(p.body ?? "")),
    attachments: JSON.parse(r.attachments_json) as string[],
    scheduled_for: r.scheduled_for,
    status: r.status,
    created_at: r.created_at,
  };
}

export async function listPendingApprovals(): Promise<ApprovalRow[]> {
  const { results } = await getDb()
    .prepare(`${SELECT_APPROVAL} WHERE sa.status = 'pending' ORDER BY sa.created_at`)
    .all<DbRow>();
  return (results ?? []).map(toApproval);
}

export async function countPendingApprovals(): Promise<number> {
  const row = await getDb()
    .prepare("SELECT COUNT(*) AS n FROM send_approvals WHERE status = 'pending'")
    .first<{ n: number }>();
  return row?.n ?? 0;
}

// The sender's own requests that didn't turn into a send. Approved ones show up
// as ordinary scheduled messages.
export async function listOwnApprovals(userId: string): Promise<ApprovalRow[]> {
  const { results } = await getDb()
    .prepare(
      `${SELECT_APPROVAL} WHERE sa.user_id = ? AND sa.status IN ('pending','denied')
        ORDER BY sa.created_at DESC LIMIT 50`,
    )
    .bind(userId)
    .all<DbRow>();
  return (results ?? []).map(toApproval);
}

// Returns false when the request was already decided or withdrawn. The batch is
// one transaction and every statement requires 'pending', so two admins tapping
// at once can't send the message twice.
export async function decideApproval(
  id: string,
  adminId: string,
  approve: boolean,
): Promise<boolean> {
  const db = getDb();
  const close = db
    .prepare(
      `UPDATE send_approvals SET status = ?, decided_at = unixepoch(), decided_by = ?
        WHERE id = ? AND status = 'pending'`,
    )
    .bind(approve ? "approved" : "denied", adminId, id);
  const results = await db.batch(
    approve
      ? [
          db
            .prepare(
              `INSERT OR IGNORE INTO sender_allowlist (mailbox_id, pattern)
               SELECT sa.mailbox_id, j.value FROM send_approvals sa, json_each(sa.recipients_json) j
                WHERE sa.id = ? AND sa.status = 'pending'`,
            )
            .bind(id),
          db
            .prepare(
              `INSERT INTO scheduled_messages (id, user_id, scheduled_for, payload_json, status, kind)
               SELECT ?, user_id, MAX(COALESCE(scheduled_for, 0), unixepoch()), payload_json, 'pending', 'scheduled'
                 FROM send_approvals WHERE id = ? AND status = 'pending'`,
            )
            .bind(crypto.randomUUID(), id),
          close,
        ]
      : [close],
  );
  if (!results[results.length - 1].meta.changes) return false;

  const row = await db
    .prepare("SELECT user_id, recipients_json FROM send_approvals WHERE id = ?")
    .bind(id)
    .first<{ user_id: string; recipients_json: string }>();
  if (row) {
    const who = (JSON.parse(row.recipients_json) as string[]).join(", ");
    getCtx().waitUntil(
      pushToUsers([row.user_id], {
        title: approve ? "Your email was approved" : "Your email wasn't approved",
        body: approve ? `You can now email ${who}` : `It was not sent to ${who}`,
        url: "/inbox/scheduled",
        approvalId: id,
      }),
    );
  }
  return true;
}

export async function cancelApproval(id: string, userId: string): Promise<boolean> {
  const res = await getDb()
    .prepare(
      `UPDATE send_approvals SET status = 'cancelled', decided_at = unixepoch()
        WHERE id = ? AND user_id = ? AND status = 'pending'`,
    )
    .bind(id, userId)
    .run();
  return res.meta.changes > 0;
}
