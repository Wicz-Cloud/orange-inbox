import { beforeEach, expect, it, vi } from "vitest";
import { postApprovalAlert } from "./approval-webhook";

const env = vi.hoisted(() => ({}) as { APPROVAL_WEBHOOK_URL?: string });
vi.mock("./db", () => ({ getEnv: () => env }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "mail.test", "x-forwarded-host": "evil.test" }),
}));
const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

beforeEach(() => {
  fetchMock.mockReset().mockResolvedValue(new Response(null, { status: 204 }));
  env.APPROVAL_WEBHOOK_URL = "https://discord.test/hook";
});

it("posts a generic message that links to this site", async () => {
  await postApprovalAlert();
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
    content: "An email is waiting for your approval: https://mail.test/inbox/approvals",
  });
});

it("does nothing without a webhook", async () => {
  delete env.APPROVAL_WEBHOOK_URL;
  await postApprovalAlert();
  expect(fetchMock).not.toHaveBeenCalled();
});

it("never throws or logs the webhook URL", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  fetchMock.mockRejectedValue(new TypeError("failed: https://discord.test/hook"));
  await expect(postApprovalAlert()).resolves.toBeUndefined();
  expect(JSON.stringify(warn.mock.calls)).not.toContain("discord.test");
});
