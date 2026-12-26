import { headers } from "next/headers";
import { getEnv } from "./db";

// Optional second channel for approval requests, for phones without web push.
// APPROVAL_WEBHOOK_URL is a Discord webhook URL, set as a Worker secret. The
// message is deliberately generic: who a kid writes to stays out of Discord.
// Best-effort and never throws, like pushToUsers.
export async function postApprovalAlert(): Promise<void> {
  try {
    const { APPROVAL_WEBHOOK_URL: url } = getEnv() as unknown as { APPROVAL_WEBHOOK_URL?: string };
    if (!url) return;
    // Not x-forwarded-host: the sender could set it and put their own link here.
    const host = (await headers()).get("host");
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        content: `An email is waiting for your approval: https://${host}/inbox/approvals`,
      }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) console.warn(`approval webhook ${res.status}`);
  } catch (e) {
    // The error can include the URL, which is a credential.
    console.warn("approval webhook failed", e instanceof Error ? e.name : "");
  }
}
