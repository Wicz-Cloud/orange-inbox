import { stripHtml } from "./parse";
import type { ParsedMessage } from "./types";

// Rule-based spam scorer. Pure: no I/O, no dependencies. Each rule adds points
// and a reason the reader UI shows verbatim; the caller compares the total to a
// threshold. Only one rule reaches the default threshold (5) alone: failing
// SPF, DKIM and DMARC together. In this deployment's own mail that group was
// about half of all inbound and entirely forged-sender spam.

export const DEFAULT_SPAM_THRESHOLD = 5;

export interface SpamScore {
  score: number;
  reasons: string[];
}

// Standard anti-spam test string (GTUBE). Lets you verify a deployment by
// mailing yourself, the same way SpamAssassin is tested.
const GTUBE = "XJS*C4JDBQADN1.NSBN3*2IDNEW*GTUBE-STANDARD-ANTI-UBE-TEST-EMAIL*C.34X";

// Workers Free has a tight CPU budget, so only the head of the body is scanned.
const MAX_TEXT = 20_000;
const MAX_HTML = 60_000;
const MAX_LINKS = 100;
const MAX_PHRASE_POINTS = 5;

const FREEMAIL = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "outlook.com", "hotmail.com",
  "live.com", "aol.com", "icloud.com", "proton.me", "protonmail.com",
  "gmx.com", "gmx.net", "mail.com", "mail.ru", "yandex.com", "yandex.ru",
]);

const RISKY_TLDS = new Set([
  "top", "xyz", "click", "icu", "buzz", "rest", "cam", "cfd", "sbs", "cyou",
  "monster", "quest", "bond", "loan", "win", "bid", "zip", "mov", "tk", "ml",
  "ga", "cf", "gq",
]);

const SHORTENERS = new Set([
  "bit.ly", "tinyurl.com", "goo.gl", "is.gd", "cutt.ly", "rb.gy", "ow.ly", "t.ly", "shorturl.at",
]);

// Distinctive brand names only. Words that are also surnames or everyday words
// ("chase", "apple", "zoom") would misfire on real people. The value is the
// text a genuine sender domain contains.
const BRANDS: ReadonlyArray<[RegExp, string[]]> = [
  [/\bpaypal\b/i, ["paypal"]],
  [/\bamazon\b/i, ["amazon"]],
  [/\bmicrosoft\b/i, ["microsoft"]],
  [/\bnetflix\b/i, ["netflix"]],
  [/\bcoinbase\b/i, ["coinbase"]],
  [/\bmcafee\b/i, ["mcafee"]],
  [/\bnorton\s?(?:lifelock|antivirus|360)\b/i, ["norton"]],
  [/\bgeek squad\b/i, ["geeksquad", "bestbuy"]],
  [/\bdocusign\b/i, ["docusign"]],
  [/\bfedex\b/i, ["fedex"]],
  [/\busps\b/i, ["usps"]],
  [/\bwells fargo\b/i, ["wellsfargo"]],
  [/\bbank of america\b/i, ["bankofamerica", "bofa"]],
  [/\bcloudflare\b/i, ["cloudflare"]],
];

const PHRASES: ReadonlyArray<[RegExp, number, string]> = [
  [/\b(?:viagra|cialis|levitra|penis enlargement|erectile dysfunction)\b/i, 3, "Pharmacy spam wording"],
  [/\b(?:next of kin|unclaimed (?:funds?|inheritance)|beneficiary of .{0,40}(?:fund|estate)|million (?:us )?dollars .{0,60}(?:transfer|claim|donat))/i, 3, "Advance-fee scam wording"],
  [/\b(?:recorded you|your webcam|adult (?:web)?sites?)\b.{0,400}\b(?:bitcoin|btc|wallet)\b/is, 4, "Sextortion wording"],
  [/\b(?:you(?:'ve| have) (?:won|been selected)|claim your (?:prize|reward|gift)|lottery winner)\b/i, 2, "Prize or reward wording"],
  [/\baccount (?:has been |is |will be )?(?:suspended|limited|locked|deactivated|terminated|restricted)\b/i, 2, "Threatens account suspension"],
  [/\b(?:verify|confirm|update) your (?:account|identity|password|payment|billing|wallet)\b/i, 1.5, "Asks you to verify an account"],
  [/\bwithin (?:the next )?(?:12|24|48) hours\b|\bimmediate action required\b/i, 1, "Pressures you to act quickly"],
  [/\b(?:guest post|backlinks?|domain authority|first page of google|seo services?)\b/i, 2, "Unsolicited SEO pitch"],
  [/\b(?:guaranteed (?:returns?|profits?)|double your (?:money|bitcoin|investment)|crypto(?:currency)? (?:giveaway|airdrop))\b/i, 2.5, "Investment scam wording"],
  [/\b(?:storage (?:is |almost |limit )?(?:full|reached)|(?:storage|cloud) (?:plan|subscription|storage).{0,30}expired|run out of space)\b/i, 2.5, "Fake storage or subscription alert"],
  [/\b(?:revers(?:e|es|ing|ed) (?:memory loss|alzheimer|diabetes|dementia)|alzheimer.{0,3}s reversed|stop taking [a-z]{4,20}:|melts? stubborn fat|(?:second|minute) (?:ritual|trick))/i, 3, "Miracle-cure wording"],
  [/\b(?:free|complimentary|your|claim) (?:medicare|car emergency|dental) kit\b|\bfree spins\b|\bchosen to participate in our loyalty\b/i, 2.5, "Fake giveaway wording"],
  [/\b(?:pre-?approved (?:loan|credit)|no credit check)\b/i, 2, "Loan offer wording"],
];

export function scoreSpam(msg: ParsedMessage): SpamScore {
  const reasons: string[] = [];
  let score = 0;
  const hit = (points: number, reason: string) => {
    score += points;
    if (!reasons.includes(reason)) reasons.push(reason);
  };

  const text = (msg.text || stripHtml((msg.html ?? "").slice(0, MAX_HTML))).slice(0, MAX_TEXT);
  if (text.includes(GTUBE)) return { score: 100, reasons: ["GTUBE test message"] };

  const fromDomain = domainOf(msg.from.addr);
  const isList = msg.hasListHeaders;

  // ── Receiver verdicts ──
  // A missing Authentication-Results header is NOT evidence: Cloudflare does
  // not always hand one to Workers. Only score verdicts actually present.
  const auth = msg.authResults;
  if (auth) {
    const verdicts = [auth.spf, auth.dkim, auth.dmarc];
    if (!verdicts.includes("pass")) {
      // temperror is a DNS hiccup on the checking side, so don't convict on it.
      hit(verdicts.includes("temperror") ? 3 : 5, "Sender failed every authentication check");
    } else if (auth.dmarc === "fail") {
      hit(3, "Sender failed DMARC");
    }
  }
  // Cloudflare's own score. Undocumented, so a supporting signal only.
  if (msg.cfSpamScore !== null) {
    if (msg.cfSpamScore >= 5) hit(3, "Cloudflare rated it likely spam");
    else if (msg.cfSpamScore >= 4) hit(1.5, "Cloudflare rated it suspicious");
  }

  // ── Sender identity ──
  if (!fromDomain) hit(3, "No valid sender address");
  const name = msg.from.name ?? "";
  const nameAddr = name.match(/[a-z0-9._+-]{1,64}@([a-z0-9.-]{1,190}\.[a-z]{2,24})/i);
  if (nameAddr && !isList && !sameOrg(nameAddr[1].toLowerCase(), fromDomain)) {
    hit(3, "Sender name shows a different email address");
  }
  for (const [re, domains] of BRANDS) {
    if (re.test(name) && !domains.some(d => fromDomain.includes(d))) {
      hit(3, "Sender name claims a brand its address doesn't match");
      break;
    }
  }
  if (RISKY_TLDS.has(tldOf(fromDomain))) hit(1.5, `Sender uses a high-abuse domain (.${tldOf(fromDomain)})`);
  const replyDomain = domainOf(msg.replyToAddr ?? "");
  if (replyDomain && !isList && FREEMAIL.has(replyDomain) && !sameOrg(replyDomain, fromDomain)) {
    hit(2, "Replies go to an unrelated free email account");
  }

  // ── Subject ──
  const letters = msg.subject.replace(/[^\p{L}]/gu, "");
  if (letters.length >= 12 && letters === letters.toUpperCase() && letters !== letters.toLowerCase()) {
    hit(1, "Subject is all capitals");
  }
  if (hasMixedScriptWord(msg.subject) || hasMixedScriptWord(name)) {
    hit(2.5, "Disguises words with lookalike letters");
  }

  // ── Content ──
  let phrasePoints = 0;
  const body = `${msg.subject}\n${text}`;
  for (const [re, points, reason] of PHRASES) {
    if (phrasePoints >= MAX_PHRASE_POINTS || !re.test(body)) continue;
    const p = Math.min(points, MAX_PHRASE_POINTS - phrasePoints);
    phrasePoints += p;
    hit(p, reason);
  }
  scoreLinks(msg, text, hit);

  // ── Attachments ──
  if (msg.attachments.some(a => a.isExecutable)) hit(3, "Carries an executable attachment");
  if (msg.attachments.some(a => /\.x?html?$/i.test(a.filename ?? ""))) hit(2, "Carries an HTML file attachment");

  return { score, reasons };
}

function scoreLinks(
  msg: ParsedMessage,
  text: string,
  hit: (points: number, reason: string) => void,
): void {
  const hosts = new Set<string>();
  let mismatch = false;
  let n = 0;
  const html = (msg.html ?? "").slice(0, MAX_HTML);
  // Excluding "<" inside the tag keeps this linear on hostile input.
  for (const m of html.matchAll(/<a\s([^<>]*)>([^<]*)/gi)) {
    if (++n > MAX_LINKS) break;
    const href = m[1].match(/href\s*=\s*["']?(https?:\/\/[^"'\s]+)/i);
    const host = href && hostOf(href[1]);
    if (!host) continue;
    hosts.add(host);
    const shown = m[2].slice(0, 300).trim().match(/^(?:https?:\/\/)?((?:[a-z0-9-]{1,63}\.){1,5}[a-z]{2,24})(?:[/?#]\S*)?$/i);
    if (shown && !sameOrg(shown[1].toLowerCase(), host)) mismatch = true;
  }
  n = 0;
  for (const m of text.matchAll(/https?:\/\/[^\s<>"')\]]{1,2000}/gi)) {
    if (++n > MAX_LINKS) break;
    const host = hostOf(m[0]);
    if (host) hosts.add(host);
  }

  const all = [...hosts];
  if (all.some(h => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(h))) hit(2.5, "Links to a bare IP address");
  // Newsletters route visible URLs through click trackers, so skip list mail.
  if (mismatch && !msg.hasListHeaders) hit(2, "Link text hides where the link really goes");
  if (all.some(h => SHORTENERS.has(h))) hit(1, "Uses a link shortener");
  if (all.some(h => RISKY_TLDS.has(tldOf(h)))) hit(1.5, "Links to a high-abuse domain");
}

function domainOf(addr: string): string {
  const at = addr.lastIndexOf("@");
  return at < 1 ? "" : addr.slice(at + 1).trim().toLowerCase();
}

function tldOf(domain: string): string {
  return domain.slice(domain.lastIndexOf(".") + 1);
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

// Same registrable domain, approximately: last two labels. Without a public
// suffix list, "a.co.uk" and "b.co.uk" count as the same, which only ever
// misses a signal and never invents one.
function sameOrg(a: string, b: string): boolean {
  const apex = (d: string) => d.split(".").slice(-2).join(".");
  return apex(a) === apex(b);
}

function hasMixedScriptWord(s: string): boolean {
  return s
    .split(/[^\p{L}]+/u)
    .some(w => /\p{Script=Latin}/u.test(w) && /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(w));
}
