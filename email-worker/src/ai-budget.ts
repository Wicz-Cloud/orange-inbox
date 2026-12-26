import type { Env } from "./types";

export const DEFAULT_AI_DAILY_LIMIT = 250;

// Takes one call from today's AI budget, or returns false when it is used up.
// One statement, so concurrent mail can't overshoot. Mirrored in
// web/src/lib/ai-budget.ts; both Workers count in the same row.
//
// The Workers rate limiting binding doesn't fit: it counts per Cloudflare
// location, over at most 60 seconds.
export async function takeAiBudget(env: Env): Promise<boolean> {
  const n = Number(env.AI_DAILY_LIMIT?.trim() || DEFAULT_AI_DAILY_LIMIT);
  const limit = Number.isFinite(n) ? n : DEFAULT_AI_DAILY_LIMIT;
  if (limit <= 0) return false;
  const row = await env.DB
    .prepare(
      `INSERT INTO ai_usage (day, calls) VALUES (date('now'), 1)
       ON CONFLICT (day) DO UPDATE SET calls = calls + 1 WHERE calls < ?
       RETURNING calls`,
    )
    .bind(limit)
    .first<{ calls: number }>();
  if (row?.calls === limit) console.warn(`AI daily limit reached (${limit}); rules only until 00:00 UTC`);
  return row !== null;
}
