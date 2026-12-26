import { beforeEach, describe, expect, it, vi } from "vitest";
import { codeSpan, newMailContent, parseWebhookUrl, postApprovalAlert, postDiscord } from "./discord";

const env = vi.hoisted(() => ({}) as Record<string, string | undefined>);
vi.mock("./db", () => ({ getEnv: () => env, getDb: () => null }));
vi.mock("./mail-db", () => ({ getMailDbForThread: () => null }));
const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);
const HOOK = "https://discord.com/api/webhooks/123/ab-C_d";

beforeEach(() => {
  fetchMock.mockReset().mockResolvedValue(new Response(null, { status: 204 }));
  env.APP_HOST = "mail.test";
  env.APPROVAL_WEBHOOK_URL = HOOK;
});

describe("parseWebhookUrl", () => {
  it("accepts Discord webhooks", () => {
    expect(parseWebhookUrl(` ${HOOK} `)).toBe(HOOK);
  });
  it.each([
    "http://discord.com/api/webhooks/123/abc",
    "https://discord.com.evil.com/api/webhooks/123/abc",
    "https://evil.com/https://discord.com/api/webhooks/123/abc",
    "https://discord.com@evil.com/api/webhooks/123/abc",
    "https://discord.com/api/webhooks/123/abc/../../x",
    "https://discord.com/api/webhooks/123/abc/slack",
    "",
    null,
  ])("rejects %j", u => {
    expect(parseWebhookUrl(u)).toBeNull();
  });
});

it("keeps sender text from becoming links, mentions or formatting", () => {
  expect(codeSpan("a` @everyone\n[x](https://evil.com)`", 80)).toBe("`a @everyone [x](https://evil.com)`");
  expect(codeSpan("```", 80)).toBe("` `");
  expect(codeSpan("x".repeat(50), 10)).toBe(`\`${"x".repeat(9)}…\``);
});

it("describes new mail with a link to it", () => {
  expect(
    newMailContent({
      mailboxId: "mb", threadId: "t", messageId: "m",
      fromAddr: "a@x.com", fromName: "Ann", subject: null,
    }),
  ).toBe("New mail from `Ann <a@x.com>`\n`(no subject)`\nhttps://mail.test/inbox/mb#thread-t");
});

it("keeps approval alerts generic", async () => {
  await postApprovalAlert();
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
    content: "An email is waiting for your approval. https://mail.test/inbox/approvals",
    allowed_mentions: { parse: [] },
  });
  env.APPROVAL_WEBHOOK_URL = undefined;
  await postApprovalAlert();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("never throws or logs the webhook URL", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  fetchMock.mockRejectedValue(new TypeError(`failed: ${HOOK}`));
  expect(await postDiscord(HOOK, "x")).toBeNull();
  expect(JSON.stringify(warn.mock.calls)).not.toContain("webhooks/123");
});
