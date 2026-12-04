/**
 * The anti-hustle filter for public text (profile comments). It only looks for selling,
 * begging and clout-chasing, never for "appropriateness": swearing, opinions and weirdness are
 * all fine. Links are checked against the same blocklist as the link checker (no redirects are
 * followed here, so it costs no network calls).
 */
import { hostBlocked } from "./links.js";

const PHRASES: [RegExp, string][] = [
  [/\b(buy|purchase|order|shop)\s+(my|our)\b/i, "asks people to buy something"],
  [/\b(donate|donations?|tip\s*jar|send\s+(me\s+)?tips?|support\s+me\s+on|sponsor\s+me)\b/i, "asks for money"],
  [/\b(cash\s*app|venmo|paypal|zelle|ko-?fi|patreon|onlyfans|gofundme)\b/i, "mentions a payment or donation platform"],
  [/\b(promo|discount|coupon|referral|affiliate)\s+code\b/i, "advertises a discount or referral code"],
  [/\buse\s+(my\s+)?code\b/i, "advertises a discount or referral code"],
  [/\b(link\s+in\s+(my\s+)?bio|check\s+out\s+my\s+(store|shop|merch))\b/i, "is self-promotion"],
  [/\b(follow\s+for\s+follow|f4f|sub\s*4\s*sub|like\s+for\s+like|l4l)\b/i, "is clout-chasing"],
  [/\b(dm|message)\s+me\s+(for|to)\s+(prices?|rates?|commissions?|collab|promo)\b/i, "is selling"],
];

const URLISH = /\b((?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,24})(?:[/?#][^\s<>"']*)?/gi;

export function hustleCheck(text: string, blocked: Set<string>): string | null {
  for (const [re, why] of PHRASES) if (re.test(text)) return why;
  for (const m of text.matchAll(URLISH)) {
    const host = m[1].replace(/^https?:\/\//i, "");
    const hit = hostBlocked(host, blocked);
    if (hit) return `links to ${hit}, a store or payment site`;
  }
  return null;
}
