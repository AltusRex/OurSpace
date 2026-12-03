import { compileStylesheet, compileDeclarations, DEFAULT_LIMITS, type CssEnv } from "../src/css.js";
import { Diagnostics } from "../src/diagnostics.js";
import { CONTAINER_TYPE_NAMES } from "../src/containers.js";
import type { Hooks } from "../src/hooks.js";

export const MEDIA = "https://media.test";

/** Fake re-host: anything with "blocked" in the URL is refused; everything else is "copied". */
export function rehost(url: string, kind: string): string | null {
  if (/blocked/.test(url)) return null;
  return `${MEDIA}/${kind}/${encodeURIComponent(url)}`;
}

/** Fake link checker: resolves bit.ly to a store, blocks known store and donation domains. */
export const fakeHooks: Hooks & { assetCalls: string[]; linkCalls: string[] } = {
  assetCalls: [],
  linkCalls: [],
  async rehostAsset(url, kind) {
    this.assetCalls.push(url);
    return rehost(url, kind);
  },
  async checkLink(url) {
    this.linkCalls.push(url);
    const final = url.replace("https://bit.ly/shop", "https://cash.app/$someone");
    if (/cash\.app|ko-fi\.com|etsy\.com|patreon\.com/.test(final)) return { ok: false, reason: "goes to a payment or store page" };
    return { ok: true, finalUrl: final };
  },
};

export function css(source: string) {
  const diagnostics = new Diagnostics();
  const env: CssEnv = {
    asset: (u, k) => rehost(u, k),
    mediaOrigin: MEDIA,
    containerTypes: CONTAINER_TYPE_NAMES,
    limits: DEFAULT_LIMITS,
    diagnostics,
    source: "test",
  };
  return { ...compileStylesheet(source, env), diagnostics: diagnostics.items, decls: (s: string) => compileDeclarations(s, env).css };
}

/** Every url(...) in compiled CSS must be on the media host (or a #fragment). */
export function externalUrls(compiled: string): string[] {
  const urls = [...compiled.matchAll(/url\(\s*["']?([^"')]*)/gi)].map((m) => m[1]);
  return urls.filter((u) => !u.startsWith(MEDIA + "/") && !u.startsWith("#"));
}
