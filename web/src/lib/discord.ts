import { getDb, getEnv } from "./db";
import { getMailDbForThread } from "./mail-db";

// Alerts to Discord webhooks: approval requests (one shared channel) and
// opt-in new-mail alerts (one webhook per user, 0061).

// Discord's own hosts only: the Worker posts to whatever a user saves here.
const WEBHOOK = /^https:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[\w-]+$/;

export function parseWebhookUrl(raw: unknown): string | null {
  const url = typeof raw === "string" ? raw.trim() : "";
  return WEBHOOK.test(url) ? url : null;
}

// Returns the HTTP status, or null when Discord couldn't be reached. Never
// throws, and never logs the URL.
export async function postDiscord(url: string, content: string): Promise<number | null> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) console.warn(`discord webhook ${res.status}`);
    return res.status;
  } catch (e) {
    console.warn("discord webhook failed", e instanceof Error ? e.name : "");
    return null;
  }
}

function appUrl(path: string): string {
  const { APP_HOST } = getEnv() as unknown as { APP_HOST?: string };
  return APP_HOST ? ` https://${APP_HOST}${path}` : "";
}

// Generic on purpose: who a kid writes to stays out of Discord.
export async function postApprovalAlert(): Promise<void> {
  const { APPROVAL_WEBHOOK_URL: url } = getEnv() as unknown as { APPROVAL_WEBHOOK_URL?: string };
  if (url) await postDiscord(url, `An email is waiting for your approval.${appUrl("/inbox/approvals")}`);
}

export interface NewMail {
  mailboxId: string;
  threadId: string;
  messageId: string;
  fromAddr: string;
  fromName: string | null;
  subject: string | null;
}

// Strangers write the sender name and subject. A code span keeps Discord from
// turning them into links, mentions or formatting.
export function codeSpan(text: string, max: number): string {
  const clean = text.replace(/[`\s\p{Cc}\p{Cf}]+/gu, " ").trim();
  return `\`${clean.length > max ? `${clean.slice(0, max - 1)}…` : clean || " "}\``;
}

export function newMailContent(m: NewMail): string {
  const from = m.fromName?.trim() ? `${m.fromName.trim()} <${m.fromAddr}>` : m.fromAddr;
  const link = appUrl(`/inbox/${m.mailboxId}#thread-${m.threadId}`);
  return `New mail from ${codeSpan(from, 120)}\n${codeSpan(m.subject || "(no subject)", 200)}\n${link.trim()}`;
}

// Mail in the Primary tab or needing action, to owners who opted in. Kid-safe
// mailboxes are skipped: parents own those too, and kids' mail stays private.
export async function alertNewMail(m: NewMail): Promise<void> {
  try {
    const { results } = await getDb()
      .prepare(
        `SELECT DISTINCT u.id, u.discord_webhook_url AS url
           FROM user_mailbox_access uma
           JOIN users u ON u.id = uma.user_id
           JOIN mailboxes mb ON mb.id = uma.mailbox_id
          WHERE uma.mailbox_id = ? AND uma.role = 'owner'
            AND mb.hold_unknown = 0 AND u.discord_webhook_url IS NOT NULL`,
      )
      .bind(m.mailboxId)
      .all<{ id: string; url: string }>();
    if (!results?.length) return;

    const mailDb = await getMailDbForThread(m.threadId);
    const wanted = await mailDb
      .prepare(
        `SELECT 1 AS hit FROM messages
          WHERE id = ? AND (COALESCE(category, 'primary') = 'primary' OR is_action_item = 1)`,
      )
      .bind(m.messageId)
      .first();
    if (!wanted) return;

    const content = newMailContent(m);
    await Promise.all(
      results.map(async ({ id, url }) => {
        // 404: the webhook was deleted in Discord, so stop using it.
        if ((await postDiscord(url, content)) === 404) await saveWebhook(id, null);
      }),
    );
  } catch (e) {
    console.warn("new-mail discord alert failed", e);
  }
}

export async function saveWebhook(userId: string, url: string | null): Promise<void> {
  await getDb()
    .prepare("UPDATE users SET discord_webhook_url = ? WHERE id = ?")
    .bind(url, userId)
    .run();
}

export async function hasWebhook(userId: string): Promise<boolean> {
  const row = await getDb()
    .prepare("SELECT discord_webhook_url IS NOT NULL AS v FROM users WHERE id = ?")
    .bind(userId)
    .first<{ v: number }>();
  return row?.v === 1;
}
