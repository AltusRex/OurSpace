/**
 * The Privacy Policy, Terms of Service and third-party licenses, served at /privacy, /terms and
 * /licenses. The text lives in docs/PRIVACY.md, docs/TERMS.md and THIRD_PARTY_NOTICES.md, so
 * the copy on GitHub and the copy on the site can't drift apart. Wrangler bundles the .md files
 * as text (see the [[rules]] in wrangler.toml).
 *
 * The renderer below only understands the little Markdown those two files use: # headings,
 * paragraphs, "- " lists, **bold** and [links](url). Everything is escaped first.
 */
import privacyMd from "../../docs/PRIVACY.md";
import termsMd from "../../docs/TERMS.md";
import noticesMd from "../../THIRD_PARTY_NOTICES.md";
import { escapeHtml, trusted, type Html } from "../shared/html.js";

/** Links between the documents point at the .md files on GitHub; on the site they go to its pages. */
const SITE_LINKS: Record<string, string> = {
  "PRIVACY.md": "/privacy",
  "TERMS.md": "/terms",
  "../THIRD_PARTY_NOTICES.md": "/licenses",
};

function linkHref(raw: string): string | null {
  if (SITE_LINKS[raw]) return SITE_LINKS[raw];
  return /^https:\/\/[^\s"'<>]+$/.test(raw) ? raw : null;
}

function inline(text: string): string {
  // Escaping first is safe here: none of the Markdown we handle uses & < > " ' or `.
  let s = escapeHtml(text);
  s = s.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (whole, label: string, url: string) => {
    const href = linkHref(url.replace(/&#38;/g, "&"));
    if (!href) return label;
    const external = href.startsWith("https://");
    return `<a href="${escapeHtml(href)}"${external ? ' rel="noopener noreferrer"' : ""}>${label}</a>`;
  });
  return s;
}

/** Renders one of our own Markdown documents. Returns its title (the # line) and the body. */
export function renderLegalMarkdown(md: string): { title: string; body: Html } {
  let title = "";
  const out: string[] = [];
  let para: string[] = [];
  let list: string[] = [];
  const flush = () => {
    if (para.length) out.push(`<p>${inline(para.join(" "))}</p>`);
    if (list.length) out.push(`<ul>${list.map((li) => `<li>${inline(li)}</li>`).join("")}</ul>`);
    para = [];
    list = [];
  };
  for (const line of md.replace(/\r\n/g, "\n").split("\n")) {
    const heading = /^(#{1,3}) (.+)$/.exec(line);
    if (heading) {
      flush();
      if (heading[1] === "#" && !title) title = heading[2].trim();
      else out.push(`<h${heading[1].length}>${inline(heading[2].trim())}</h${heading[1].length}>`);
    } else if (line.startsWith("- ")) {
      if (para.length) flush();
      list.push(line.slice(2).trim());
    } else if (line.trim() === "") {
      flush();
    } else if (list.length && /^\s+\S/.test(line)) {
      list[list.length - 1] += " " + line.trim();
    } else {
      if (list.length) flush();
      para.push(line.trim());
    }
  }
  flush();
  return { title, body: trusted(out.join("\n")) };
}

export const privacy = renderLegalMarkdown(privacyMd);
export const terms = renderLegalMarkdown(termsMd);
/** The third-party licenses, served as plain text: they're mostly license files in code blocks. */
export const noticesText = noticesMd;
