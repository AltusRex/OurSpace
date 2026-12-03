/** Integration points the platform provides. All network access happens here, at save time. */

export type AssetKind = "image" | "font" | "audio" | "cursor";

export type LinkVerdict =
  | { ok: true; finalUrl: string }
  | { ok: false; reason: string };

export interface Hooks {
  /**
   * Fetch a remote asset ONCE at save time, scan it, store it on the platform media host and
   * return the internal URL (which must start with `mediaOrigin`). Return null to reject.
   * Also receives internal references of the form `media:<id>` for files the user uploaded.
   */
  rehostAsset(url: string, kind: AssetKind): Promise<string | null>;
  /**
   * Fully resolve a link (follow shorteners and redirects to the final page) and apply the
   * anti-hustle link rules to the FINAL destination.
   */
  checkLink(url: string): Promise<LinkVerdict>;
}

/**
 * Collect-then-apply cache. Compilation code is synchronous; on the first pass every lookup
 * is recorded and answered with `undefined` (pending). `flush()` resolves everything in
 * parallel, and the second pass gets real answers. This keeps the compiler free of async
 * plumbing while guaranteeing every URL went through the hooks.
 */
export class ResolveCache {
  private assets = new Map<string, string | null>();
  private links = new Map<string, LinkVerdict>();
  private pendingAssets = new Map<string, { url: string; kind: AssetKind }>();
  private pendingLinks = new Set<string>();

  constructor(private hooks: Hooks, private mediaOrigin: string) {}

  asset(url: string, kind: AssetKind): string | null | undefined {
    const key = kind + "\u0000" + url;
    if (this.assets.has(key)) return this.assets.get(key)!;
    this.pendingAssets.set(key, { url, kind });
    return undefined;
  }

  link(url: string): LinkVerdict | undefined {
    if (this.links.has(url)) return this.links.get(url)!;
    this.pendingLinks.add(url);
    return undefined;
  }

  get hasPending(): boolean {
    return this.pendingAssets.size > 0 || this.pendingLinks.size > 0;
  }

  async flush(): Promise<void> {
    const assetJobs = [...this.pendingAssets].map(async ([key, { url, kind }]) => {
      let out: string | null = null;
      try {
        out = await this.hooks.rehostAsset(url, kind);
      } catch {
        out = null;
      }
      // Fail closed: a hook that returns a foreign URL is treated as a rejection.
      if (out !== null && !isInternal(out, this.mediaOrigin)) out = null;
      this.assets.set(key, out);
    });
    const linkJobs = [...this.pendingLinks].map(async (url) => {
      let v: LinkVerdict;
      try {
        v = await this.hooks.checkLink(url);
      } catch {
        v = { ok: false, reason: "link could not be checked" };
      }
      if (v.ok && !/^https?:\/\//i.test(v.finalUrl)) v = { ok: false, reason: "unsupported link type" };
      this.links.set(url, v);
    });
    this.pendingAssets.clear();
    this.pendingLinks.clear();
    await Promise.all([...assetJobs, ...linkJobs]);
  }
}

export function isInternal(url: string, mediaOrigin: string): boolean {
  const origin = mediaOrigin.endsWith("/") ? mediaOrigin : mediaOrigin + "/";
  return url.startsWith(origin);
}
