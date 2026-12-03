/**
 * The anti-hustle link checker. Follows every redirect (so shorteners can't hide a store or tip
 * jar) and checks each hop against the blocklist: built-in defaults plus the admin-editable
 * `link_blocklist` table. Sharing your own work and your other socials is fine; storefronts,
 * donation pages and affiliate links are not. One degree of separation is allowed, so link hubs
 * (Linktree and the like) pass even if they link onward to a shop.
 */
import type { LinkVerdict } from "../../src/hooks.js";

/** Stores and payment/donation platforms. Bandcamp is deliberately allowed (owner's call). */
export const DEFAULT_BLOCKED_DOMAINS = [
  "cash.app", "venmo.com", "paypal.me", "paypal.com", "patreon.com", "ko-fi.com", "buymeacoffee.com",
  "onlyfans.com", "fansly.com", "etsy.com", "gumroad.com", "shopify.com", "myshopify.com", "redbubble.com",
  "teespring.com", "spring.com", "amazon.com", "amzn.to", "a.co", "ebay.com", "depop.com", "poshmark.com",
  "kickstarter.com", "indiegogo.com", "gofundme.com", "streamlabs.com", "streamelements.com", "throne.com",
  "stan.store", "subscribestar.com", "fourthwall.com", "bonfire.com", "bigcartel.com",
  "squareup.com", "square.site", "buy.stripe.com", "donate.stripe.com", "tiltify.com", "liberapay.com", "opencollective.com",
];

const AFFILIATE_PARAMS = /^(tag|ref|aff|affiliate|affid|aff_id|referral|ref_id|irclickid|clickid)$/i;

export function hostBlocked(host: string, blocked: Set<string>): string | null {
  const h = host.toLowerCase().replace(/\.$/, "");
  const parts = h.split(".");
  for (let i = 0; i < parts.length - 1; i++) {
    const suffix = parts.slice(i).join(".");
    if (blocked.has(suffix)) return suffix;
  }
  // amazon.co.uk, amazon.de, ...
  if (/(^|\.)amazon\.[a-z.]+$/.test(h)) return "amazon";
  return null;
}

export interface LinkCheckOptions {
  blocked: Set<string>;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** Shared across one save: every hop costs one. Workers allow 50 subrequests per request. */
  budget: { left: number };
  maxHops?: number;
  /** Filled in with the last host looked at (the blocked one, when a link is refused). */
  trace?: { host?: string };
}

export async function checkLink(url: string, opts: LinkCheckOptions): Promise<LinkVerdict> {
  let current = url;
  for (let hop = 0; hop <= (opts.maxHops ?? 6); hop++) {
    let u: URL;
    try {
      u = new URL(current);
    } catch {
      return { ok: false, reason: "isn't a valid web address" };
    }
    if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, reason: "isn't a web link" };
    if (opts.trace) opts.trace.host = u.hostname.toLowerCase();
    const hit = hostBlocked(u.hostname, opts.blocked);
    if (hit) return { ok: false, reason: `goes to ${hit}, a store or payment page${hop ? " (after following redirects)" : ""}` };
    for (const k of u.searchParams.keys()) if (AFFILIATE_PARAMS.test(k)) return { ok: false, reason: "is an affiliate or referral link" };
    if (opts.budget.left <= 0) return { ok: false, reason: "couldn't be checked (too many links in one save)" };
    opts.budget.left--;
    let res: Response;
    try {
      res = await opts.fetch(current, { method: "GET", redirect: "manual", headers: { "User-Agent": "OurSpace-LinkCheck/1.0", Accept: "text/html,*/*" }, signal: AbortSignal.timeout(6000) });
    } catch {
      // Unreachable sites aren't hustle; let the link through as typed.
      return { ok: true, finalUrl: current };
    }
    await res.body?.cancel().catch(() => {});
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("Location") : null;
    if (!location) return { ok: true, finalUrl: current };
    current = new URL(location, current).toString();
  }
  return { ok: false, reason: "redirects too many times" };
}
