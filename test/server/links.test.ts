import { describe, expect, it } from "vitest";
import { checkLink, DEFAULT_BLOCKED_DOMAINS, hostBlocked } from "../../server/shared/links.js";

const blocked = new Set(DEFAULT_BLOCKED_DOMAINS);
const hops: Record<string, string> = {
  "https://short.test/a": "https://short.test/b",
  "https://short.test/b": "https://www.paypal.me/someone",
  "https://loop.test/": "https://loop.test/",
};
const fetch = async (url: string) =>
  hops[url] ? new Response(null, { status: 301, headers: { Location: hops[url] } }) : new Response("ok", { status: 200 });

describe("link checker", () => {
  it("matches blocked domains and their subdomains, not lookalikes", () => {
    expect(hostBlocked("www.etsy.com", blocked)).toBe("etsy.com");
    expect(hostBlocked("someone.myshopify.com", blocked)).toBe("myshopify.com");
    expect(hostBlocked("amazon.co.uk", blocked)).toBe("amazon");
    expect(hostBlocked("notetsy.com", blocked)).toBeNull();
    expect(hostBlocked("bandcamp.com", blocked)).toBeNull();
    expect(hostBlocked("linktr.ee", blocked)).toBeNull();
  });

  it("follows every redirect before deciding", async () => {
    const v = await checkLink("https://short.test/a", { blocked, fetch, budget: { left: 10 } });
    expect(v).toEqual({ ok: false, reason: "goes to paypal.me, a store or payment page (after following redirects)" });
  });

  it("refuses affiliate links, redirect loops and non-web links", async () => {
    expect((await checkLink("https://shop.test/x?tag=me-20", { blocked, fetch, budget: { left: 10 } })).ok).toBe(false);
    expect(await checkLink("https://loop.test/", { blocked, fetch, budget: { left: 50 } })).toEqual({ ok: false, reason: "redirects too many times" });
    expect((await checkLink("javascript:alert(1)", { blocked, fetch, budget: { left: 10 } })).ok).toBe(false);
  });

  it("stops at the subrequest budget instead of failing the save", async () => {
    const budget = { left: 1 };
    const v = await checkLink("https://short.test/a", { blocked, fetch, budget });
    expect(v.ok).toBe(false);
    expect(budget.left).toBe(0);
  });

  it("lets unreachable sites through as typed", async () => {
    const v = await checkLink("https://down.test/", { blocked, fetch: async () => { throw new Error("offline"); }, budget: { left: 5 } });
    expect(v).toEqual({ ok: true, finalUrl: "https://down.test/" });
  });
});
