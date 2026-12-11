/** Files search engines ask for: robots.txt and sitemap.xml. Both list only the public pages. */

/** The one-line summary of the site. Search results and link previews show it. */
export const SITE_DESCRIPTION =
  "OurSpace is an invite-only social site: profiles you design yourself, bulletins, photos and comments. No ads, no algorithms.";

/** Pages anyone can open without an account. The invite links (/join/) stay out on purpose. */
export const PUBLIC_PAGES = ["/", "/login", "/recover", "/privacy", "/terms", "/licenses"];

const trimOrigin = (origin: string) => origin.replace(/\/+$/, "");

export function robotsTxt(origin: string): string {
  // "Allow: /$" allows the home page only; the other lines allow those exact pages.
  const allow = PUBLIC_PAGES.map((p) => `Allow: ${p === "/" ? "/$" : p}\n`).join("");
  return `User-agent: *\n${allow}Disallow: /\nSitemap: ${trimOrigin(origin)}/sitemap.xml\n`;
}

export function sitemapXml(origin: string): string {
  const base = trimOrigin(origin);
  const urls = PUBLIC_PAGES.map((p) => `<url><loc>${base}${p}</loc></url>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}
