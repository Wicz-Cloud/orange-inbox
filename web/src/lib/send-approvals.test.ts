import { describe, expect, it, vi } from "vitest";
import { approvableAddresses } from "./send-approvals";

vi.mock("./send", () => ({
  SendError: class extends Error {},
  RecipientsNotAllowedError: class extends Error {},
}));

describe("approvableAddresses", () => {
  it("returns the exact addresses an approval would add", () => {
    expect(approvableAddresses(["Coach@Club.org", "coach@club.org", "zoe@x.com"])).toEqual([
      "coach@club.org",
      "zoe@x.com",
    ]);
  });
  // A whole domain or a disguised second address must never be approvable.
  it.each([["@gmail.com"], ["a@x.com,b@evil.com"], ["Nana <a@evil.com>"], ["a@x.com\nb@evil.com"], [""]])(
    "refuses %j",
    r => {
      expect(approvableAddresses(["ok@x.com", r].slice(r ? 0 : 1))).toBeNull();
    },
  );
});
