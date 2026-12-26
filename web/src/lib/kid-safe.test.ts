import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parsePatterns, recipientAllowed, unapprovedRecipients } from "./kid-safe";

const state = vi.hoisted(() => ({ box: { hold_unknown: 1 } as { hold_unknown: number } | null }));
vi.mock("./db", () => ({
  getDb: () => ({
    prepare: () => ({
      bind: () => ({
        first: async () => state.box,
        all: async () => ({
          results: [{ pattern: "nana@example.com" }, { pattern: "@school.org" }, { pattern: "@family.test" }],
        }),
      }),
    }),
  }),
}));

describe("recipientAllowed", () => {
  const list = ["nana@example.com", "@school.org"];

  it("matches exact addresses and whole domains, ignoring case", () => {
    expect(recipientAllowed(" Nana@Example.com ", list)).toBe(true);
    expect(recipientAllowed("teacher@school.org", list)).toBe(true);
    expect(recipientAllowed("other@example.com", list)).toBe(false);
    expect(recipientAllowed("x@sub.school.org", list)).toBe(false);
    expect(recipientAllowed("x@notschool.org", list)).toBe(false);
  });

  it.each([
    "a@evil.com,b@school.org",
    "a@evil.com b@school.org",
    "a@evil.com\r\nBcc: b@school.org",
    '"a@evil.com"@school.org',
    "Teacher <a@evil.com>",
    "<a@evil.com>b@school.org",
    "a@evil.com;b@school.org",
    "a@evil.com@school.org",
    "@school.org",
    "",
  ])("refuses anything but one bare address: %j", addr => {
    expect(recipientAllowed(addr, list)).toBe(false);
  });
});

describe("unapprovedRecipients", () => {
  beforeEach(() => {
    state.box = { hold_unknown: 1 };
  });
  const all = ["nana@example.com", "dad@family.test", "stranger@evil.com"];

  it("names only the recipients that aren't approved", async () => {
    expect(await unapprovedRecipients("m", all)).toEqual(["stranger@evil.com"]);
  });
  it("leaves unrestricted mailboxes alone", async () => {
    state.box = { hold_unknown: 0 };
    expect(await unapprovedRecipients("m", all)).toEqual([]);
  });
  it("still checks when the mailbox can't be found", async () => {
    state.box = null;
    expect(await unapprovedRecipients("m", all)).toEqual(["stranger@evil.com"]);
  });
});

describe("parsePatterns", () => {
  it("normalises and deduplicates", () => {
    expect(parsePatterns([" Nana@Example.com", "nana@example.com", "", "@School.org"])).toEqual({
      ok: true,
      patterns: ["nana@example.com", "@school.org"],
    });
  });
  it.each(["example.com", "@", "@com", "a b@example.com", "*"])("rejects %j", p => {
    expect(parsePatterns([p])).toEqual({ ok: false, invalid: p });
  });
});

// A new send path that forgets the check would silently reopen outbound mail.
it("every file that sends mail checks the recipients", () => {
  const src = join(import.meta.dirname, "..");
  // Admin-only: tells a new member they were given access to a mailbox.
  const exempt = new Set([join("lib", "invitations.ts")]);
  const senders = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter(f => /(?<!\.test)\.tsx?$/.test(f) && !exempt.has(f))
    .map(f => ({ f, code: readFileSync(join(src, f), "utf8").replace(/^\s*\/\/.*$/gm, "") }))
    .filter(({ code }) => /\bEMAIL\s*\.send\(/.test(code));
  expect(senders.length).toBeGreaterThanOrEqual(4);
  expect(senders.filter(({ code }) => !/await unapprovedRecipients\(/.test(code)).map(({ f }) => f)).toEqual([]);
});
