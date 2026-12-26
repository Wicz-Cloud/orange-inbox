import { getDb, getEnv } from "./db";
import { markSubscriptionUsed, pruneSubscription, type PushSubscriptionRow } from "./push-subscriptions";
import { sendPush } from "./web-push";

// Best-effort push to every device of the given users. Never throws: a missed
// notification must not fail the request that caused it.
export async function pushToUsers(userIds: readonly string[], payload: object): Promise<void> {
  try {
    const env = getEnv() as unknown as {
      VAPID_PUBLIC_KEY?: string;
      VAPID_PRIVATE_KEY?: string;
      VAPID_SUBJECT?: string;
    };
    if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || !env.VAPID_SUBJECT) return;
    if (userIds.length === 0) return;
    const vapid = {
      publicKey: env.VAPID_PUBLIC_KEY,
      privateKey: env.VAPID_PRIVATE_KEY,
      subject: env.VAPID_SUBJECT,
    };
    const { results } = await getDb()
      .prepare(
        `SELECT endpoint, p256dh, auth_secret FROM push_subscriptions
          WHERE user_id IN (${userIds.map(() => "?").join(",")})`,
      )
      .bind(...userIds)
      .all<PushSubscriptionRow>();
    await Promise.allSettled(
      (results ?? []).map(async s => {
        const res = await sendPush(s, payload, vapid);
        if (res.status === 404 || res.status === 410) await pruneSubscription(s.endpoint);
        else if (res.ok) await markSubscriptionUsed(s.endpoint);
        else console.warn(`push ${res.status}`);
      }),
    );
  } catch (e) {
    console.warn("push failed", e);
  }
}
