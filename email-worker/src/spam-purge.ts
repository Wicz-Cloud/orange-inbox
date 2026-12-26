import { getMailDbForThread } from "./mail-db";
import { numberVar } from "./spam-filter";
import type { Env } from "./types";

const DEFAULT_RETENTION_DAYS = 30;
// About five D1 queries per thread, and Workers Free caps queries per
// invocation at 50, so keep this small. The cron runs it every ten minutes.
const PURGE_BATCH = 5;

// Permanently deletes threads that have been in Spam longer than
// SPAM_RETENTION_DAYS (0 = keep forever). Starred threads are kept.
export async function purgeExpiredSpam(env: Env): Promise<void> {
  const days = numberVar(env.SPAM_RETENTION_DAYS, DEFAULT_RETENTION_DAYS);
  if (days <= 0) return;
  const cutoff = Math.floor(Date.now() / 1000) - days * 86400;
  try {
    const { results } = await env.DB
      .prepare(
        `SELECT thread_id FROM threads_index
          WHERE spam_at IS NOT NULL AND spam_at < ? AND starred = 0
          ORDER BY spam_at ASC LIMIT ?`,
      )
      .bind(cutoff, PURGE_BATCH)
      .all<{ thread_id: string }>();

    let purged = 0;
    for (const { thread_id } of results ?? []) {
      try {
        if (await purgeThread(env, thread_id)) purged++;
      } catch (e) {
        console.error(`cron: spam purge ${thread_id} failed`, e);
      }
    }
    if (purged > 0) console.log(`cron: purged ${purged} expired spam threads`);
  } catch (e) {
    console.error("cron: spam purge failed", e);
  }
}

// Mirrors DELETE /api/threads/:id in the web worker.
async function purgeThread(env: Env, threadId: string): Promise<boolean> {
  const mailDb = await getMailDbForThread(env, threadId);
  const { results: messages } = await mailDb
    .prepare("SELECT direction, raw_r2_key, html_r2_key FROM messages WHERE thread_id = ?")
    .bind(threadId)
    .all<{ direction: string; raw_r2_key: string; html_r2_key: string | null }>();

  // Someone wrote in this thread, so never delete it automatically. Drop the
  // spam mark instead; it stays archived.
  if ((messages ?? []).some(m => m.direction === "outbound")) {
    await env.DB
      .prepare("UPDATE threads_index SET spam_at = NULL, spam_reasons = NULL WHERE thread_id = ?")
      .bind(threadId)
      .run();
    return false;
  }

  const { results: attachments } = await mailDb
    .prepare(
      `SELECT a.r2_key FROM attachments a
         INNER JOIN messages m ON m.id = a.message_id
        WHERE m.thread_id = ?`,
    )
    .bind(threadId)
    .all<{ r2_key: string }>();

  const tombstone = (bucket: "RAW_MAIL" | "ATTACHMENTS", key: string) =>
    env.DB.prepare("INSERT INTO r2_tombstones (bucket, r2_key) VALUES (?, ?)").bind(bucket, key);
  const control = [
    ...(messages ?? []).flatMap(m =>
      [m.raw_r2_key, m.html_r2_key].filter((k): k is string => !!k).map(k => tombstone("RAW_MAIL", k)),
    ),
    ...(attachments ?? []).map(a => tombstone("ATTACHMENTS", a.r2_key)),
    env.DB.prepare("DELETE FROM thread_labels WHERE thread_id = ?").bind(threadId),
    env.DB.prepare("DELETE FROM thread_locations WHERE thread_id = ?").bind(threadId),
    env.DB.prepare("DELETE FROM threads_index WHERE thread_id = ?").bind(threadId),
  ];

  const deleteThread = mailDb.prepare("DELETE FROM threads WHERE id = ?").bind(threadId);
  if (mailDb === env.DB) {
    await env.DB.batch([deleteThread, ...control]);
  } else {
    await deleteThread.run();
    await env.DB.batch(control);
  }
  return true;
}
