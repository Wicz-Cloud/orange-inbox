import { expect, it } from "vitest";
import { classify } from "./triage";
import type { ParsedMessage } from "./types";

const advert = {
  from: { addr: "sale@shop.example" }, subject: "Hungry?", text: "Want a steak?",
  listUnsubUrl: "https://shop.example/u", listUnsubMailto: null, authResults: null,
} as unknown as ParsedMessage;
const ctx = { senderDomainInContacts: false, fromAddrIsVip: false, firstContact: false, mailboxIsOwned: true };
const ai = { junk: "no", category: "promotions", needsAction: false, labels: [] } as const;

it("prefers the AI's answer over keyword guesses, but a VIP always needs action", () => {
  expect(classify(advert, ctx)).toEqual({ isMarketing: true, isActionItem: true });
  expect(classify(advert, ctx, { ...ai, labels: [] })).toEqual({ isMarketing: true, isActionItem: false });
  expect(classify(advert, { ...ctx, fromAddrIsVip: true }, { ...ai, labels: [] }).isActionItem).toBe(true);
});
