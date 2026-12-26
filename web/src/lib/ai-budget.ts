import { getDb, getEnv } from "./db";

const DEFAULT_AI_DAILY_LIMIT = 250;

// Takes one call from today's AI budget, shared with the email-worker (see
// email-worker/src/ai-budget.ts). False when it is used up, or when the check
// itself fails: no budget check, no paid call.
export async function takeAiBudget(): Promise<boolean> {
  const { AI_DAILY_LIMIT } = getEnv() as unknown as { AI_DAILY_LIMIT?: string };
  const n = Number(AI_DAILY_LIMIT?.trim() || DEFAULT_AI_DAILY_LIMIT);
  const limit = Number.isFinite(n) ? n : DEFAULT_AI_DAILY_LIMIT;
  if (limit <= 0) return false;
  try {
    const row = await getDb()
      .prepare(
        `INSERT INTO ai_usage (day, calls) VALUES (date('now'), 1)
         ON CONFLICT (day) DO UPDATE SET calls = calls + 1 WHERE calls < ?
         RETURNING calls`,
      )
      .bind(limit)
      .first<{ calls: number }>();
    return row !== null;
  } catch (err) {
    console.error("AI budget check failed", err);
    return false;
  }
}
