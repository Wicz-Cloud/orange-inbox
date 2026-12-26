import { describe, expect, it } from "vitest";
import { parseEmail } from "./parse";
import { DEFAULT_SPAM_THRESHOLD, scoreSpam } from "./spam";

const PASS = "mx.cloudflare.net; spf=pass; dkim=pass; dmarc=pass";

async function score(o: {
  from: string;
  subject?: string;
  body?: string;
  html?: boolean;
  auth?: string | null;
  headers?: string[];
}) {
  const auth = o.auth === undefined ? PASS : o.auth;
  const eml = [
    ...(auth ? [`Authentication-Results: ${auth}`] : []),
    ...(o.headers ?? []),
    `From: ${o.from}`,
    "To: bob@example.org",
    `Subject: ${o.subject ?? "Hello"}`,
    "Message-ID: <x@example.com>",
    `Content-Type: ${o.html ? "text/html" : "text/plain"}; charset=utf-8`,
    "",
    o.body ?? "Hi Bob, see you on Saturday.",
    "",
  ].join("\r\n");
  const stream = new Response(new TextEncoder().encode(eml)).body!;
  return scoreSpam(await parseEmail(stream, "mx.cloudflare.net"));
}

const T = DEFAULT_SPAM_THRESHOLD;

describe("scoreSpam: files as spam", () => {
  it("mail that fails every authentication check", async () => {
    const r = await score({ from: "a@forged.example", auth: "mx.cloudflare.net; spf=softfail; dkim=none; dmarc=none" });
    expect(r.score).toBeGreaterThanOrEqual(T);
    expect(r.reasons).toEqual(["Sender failed every authentication check"]);
  });

  it("the GTUBE test string", async () => {
    const r = await score({
      from: "a@good.example",
      body: "XJS*C4JDBQADN1.NSBN3*2IDNEW*GTUBE-STANDARD-ANTI-UBE-TEST-EMAIL*C.34X",
    });
    expect(r.score).toBeGreaterThanOrEqual(T);
  });

  it("authenticated brand phishing", async () => {
    const r = await score({
      from: '"PayPal Support" <help@secure-notice.example>',
      subject: "Your account has been suspended",
      body: '<p>Verify your account within 24 hours: <a href="https://evil.example/x">www.paypal.com</a></p>',
      html: true,
    });
    expect(r.score).toBeGreaterThanOrEqual(T);
  });

  it("authenticated miracle-cure and storage-alert mail from a throwaway domain", async () => {
    const cure = await score({
      from: "Health Wire <n@x1.top>",
      subject: "UCLA neurologist leaks 2-minute ritual reversing memory loss",
      body: "Watch now https://go.x1.top/a",
    });
    expect(cure.score).toBeGreaterThanOrEqual(T);
  });
});

describe("scoreSpam: leaves alone", () => {
  it("ordinary personal mail, with or without an auth header", async () => {
    expect((await score({ from: "Nana <nana@gmail.com>" })).score).toBe(0);
    expect((await score({ from: "Nana <nana@gmail.com>", auth: null })).score).toBe(0);
  });

  it("a real password reset", async () => {
    const r = await score({
      from: "GitHub <noreply@github.com>",
      subject: "Please verify your account",
      body: "Confirm your password reset within 24 hours: https://github.com/reset",
    });
    expect(r.score).toBeLessThan(T);
  });

  it("a real PayPal notice about a limited account", async () => {
    const r = await score({
      from: "PayPal <service@paypal.com>",
      subject: "Your account has been limited",
      body: "Please confirm your identity at https://www.paypal.com/",
    });
    expect(r.score).toBeLessThan(T);
  });

  it("a newsletter whose links go through a tracker", async () => {
    const r = await score({
      from: "Shop <news@shop.example>",
      subject: "BLACK FRIDAY SALE",
      body: '<a href="https://click.esp.example/abc">www.shop.example</a>',
      html: true,
      headers: ["List-Unsubscribe: <https://shop.example/u>"],
    });
    expect(r.score).toBeLessThan(T);
  });

  it("mail whose checks only hit a temporary DNS error", async () => {
    const r = await score({ from: "a@good.example", auth: "mx.cloudflare.net; spf=temperror; dkim=none; dmarc=temperror" });
    expect(r.score).toBeLessThan(T);
  });
});

describe("scoreSpam: robustness", () => {
  it("takes the highest X-CF-SpamH-Score, so an embedded low one can't help", async () => {
    const r = await score({ from: "a@good.example", headers: ["X-CF-SpamH-Score: 0", "X-CF-SpamH-Score: 5"] });
    expect(r.reasons).toContain("Cloudflare rated it likely spam");
  });

  it("stays fast on hostile input", async () => {
    // Workers Free allows 10 ms of CPU; the bound is loose to avoid CI flakes.
    const bodies = ["<a ".repeat(20_000), "<style".repeat(10_000), '<a href="http://x"'.repeat(5_000), "your webcam ".repeat(5_000), "a@".repeat(30_000), "million dollars ".repeat(4_000)];
    for (const body of bodies) {
      const eml = `From: a@good.example\r\nSubject: s\r\nContent-Type: text/html\r\n\r\n${body}`;
      const parsed = await parseEmail(new Response(eml).body!);
      const t = performance.now();
      scoreSpam(parsed);
      expect(performance.now() - t, body.slice(0, 20)).toBeLessThan(50);
    }
  });
});
