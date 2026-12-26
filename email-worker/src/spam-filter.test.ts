import { describe, expect, it, vi } from "vitest";
import { aiPoints, applySpamFilter, decide, numberVar } from "./spam-filter";
import type { ThreadMatch } from "./thread";
import type { Env, ParsedMessage } from "./types";

const fresh: ThreadMatch = { threadId: "t", isNew: true, subjectNormalized: "hello" };
const bySubject: ThreadMatch = { ...fresh, isNew: false, matchedBy: "subject" };
const byRefs: ThreadMatch = { ...fresh, isNew: false, matchedBy: "references" };
const spam = { isSpam: true, reasons: ["r"], exempt: false, threadReasons: null };
const ham = { isSpam: false, reasons: [], exempt: false, threadReasons: null };

describe("decide", () => {
  it("marks a new spam thread and leaves a clean one", () => {
    expect(decide(fresh, spam)).toEqual({ thread: fresh, spam: ["r"] });
    expect(decide(fresh, ham)).toEqual({ thread: fresh, spam: null });
  });

  it("keeps spam out of a real thread that only shares its subject", () => {
    const d = decide(bySubject, spam);
    expect(d.thread.isNew).toBe(true);
    expect(d.thread.threadId).not.toBe("t");
    expect(d.spam).toEqual(["r"]);
  });

  it("keeps real mail out of a spam thread that only shares its subject", () => {
    const d = decide(bySubject, { ...ham, threadReasons: [] });
    expect(d.thread.isNew).toBe(true);
    expect(d.spam).toBeNull();
  });

  it("never files a genuine reply as spam", () => {
    expect(decide(byRefs, spam)).toEqual({ thread: byRefs, spam: null });
  });

  it("keeps follow-ups with their spam thread unless the sender is trusted", () => {
    expect(decide(byRefs, { ...ham, threadReasons: ["old"] })).toEqual({ thread: byRefs, spam: ["old"] });
    const d = decide(byRefs, { ...ham, exempt: true, threadReasons: ["old"] });
    expect(d.spam).toBeNull();
    expect(d.thread.isNew).toBe(true);
  });
});

describe("applySpamFilter", () => {
  const msg = (dmarc: string) =>
    ({
      from: { addr: "nana@example.com" }, subject: "GTUBE",
      text: "XJS*C4JDBQADN1.NSBN3*2IDNEW*GTUBE-STANDARD-ANTI-UBE-TEST-EMAIL*C.34X",
      attachments: [], authResults: { spf: "none", dkim: "none", dmarc, from_domain: null },
    }) as unknown as ParsedMessage;
  const env = (trusted: number, vars: Partial<Env> = {}) =>
    ({
      DB: { prepare: () => ({ bind: () => ({ first: async () => ({ trusted, thread_reasons: null }) }) }) },
      ...vars,
    }) as unknown as Env;

  it("exempts trusted and allowlisted senders", async () => {
    expect((await applySpamFilter(env(1), "m", msg("pass"), fresh, false)).spam).toBeNull();
    expect((await applySpamFilter(env(0), "m", msg("pass"), fresh, true)).spam).toBeNull();
    expect((await applySpamFilter(env(0), "m", msg("pass"), fresh, false)).spam).not.toBeNull();
  });

  it("does not let a forged address borrow trust", async () => {
    expect((await applySpamFilter(env(1), "m", msg("fail"), fresh, false)).spam).not.toBeNull();
  });

  it("is off at threshold 0 and fails open on errors", async () => {
    expect((await applySpamFilter(env(0, { SPAM_THRESHOLD: "0" }), "m", msg("fail"), fresh, false)).spam).toBeNull();
    const broken = { DB: { prepare: () => { throw new Error("down"); } } } as unknown as Env;
    expect((await applySpamFilter(broken, "m", msg("fail"), fresh, false)).spam).toBeNull();
  });
});

describe("AI opinion", () => {
  const clean = (over = {}) =>
    ({
      from: { addr: "a@shop.example" }, subject: "hello", text: "hi", replyToAddr: null,
      listUnsubUrl: null, listUnsubMailto: null, attachments: [], cfSpamScore: null,
      authResults: { spf: "pass", dkim: "pass", dmarc: "pass", from_domain: null }, ...over,
    }) as unknown as ParsedMessage;
  const setup = (junk: string, row: { trusted?: number; known?: number } = {}, vars: Partial<Env> = {}) => {
    const run = vi.fn(async () => ({ response: { junk, category: "primary", needs_action: false } }));
    const env = {
      AI: { run }, AI_MODEL: "m",
      DB: {
        prepare: () => ({
          bind: () => ({
            first: async () => ({ trusted: 0, known: 0, thread_reasons: null, ...row }),
            all: async () => ({ results: [] }),
          }),
        }),
      },
      ...vars,
    } as unknown as Env;
    return { env, run };
  };

  it("convicts an unknown sender alone, but not a known, trusted or unsure one", async () => {
    const spamOf = async (...a: Parameters<typeof setup>) =>
      (await applySpamFilter(setup(...a).env, "m", clean(), fresh, false)).spam;
    expect(await spamOf("yes")).toEqual(["AI check: looks like junk or a scam"]);
    expect(await spamOf("maybe")).toBeNull();
    expect(await spamOf("yes", { known: 1 })).toBeNull();
    expect(await spamOf("yes", { trusted: 1 })).toBeNull();
    expect(aiPoints(null, false)).toBe(0);
  });

  it("doesn't let a forged address count as known", async () => {
    const forged = clean({ authResults: { spf: "pass", dkim: "none", dmarc: "fail", from_domain: null } });
    const { env } = setup("yes", { known: 1, trusted: 1 });
    expect((await applySpamFilter(env, "m", forged, fresh, false)).spam).not.toBeNull();
  });

  it("can't clear mail the rules convict, and isn't asked", async () => {
    const { env, run } = setup("no");
    const bad = clean({ authResults: { spf: "fail", dkim: "none", dmarc: "none", from_domain: null } });
    expect((await applySpamFilter(env, "m", bad, fresh, false)).spam).not.toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it("never sees approved mail to a kid, and still sorts with the spam filter off", async () => {
    const kid = setup("no");
    expect((await applySpamFilter(kid.env, "m", clean(), fresh, true)).ai).toBeNull();
    expect(kid.run).not.toHaveBeenCalled();
    const off = setup("yes", {}, { SPAM_THRESHOLD: "0" });
    const d = await applySpamFilter(off.env, "m", clean(), fresh, false);
    expect(d.spam).toBeNull();
    expect(d.ai?.category).toBe("primary");
  });
});

describe("numberVar", () => {
  it("falls back on unset or junk", () => {
    expect(numberVar(undefined, 5)).toBe(5);
    expect(numberVar("abc", 5)).toBe(5);
    expect(numberVar("0", 5)).toBe(0);
  });
});
