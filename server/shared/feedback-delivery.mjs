/** Stable delivery marker and GitHub client shared by the Worker and recovery workflow. */
export const FEEDBACK_REPO = "AltusRex/OurSpace";
export const CLAIM_SECONDS = 600;
export const keyOk = key => typeof key === "string" && /^[a-f0-9]{32}$/.test(key);
export const issueUrlOk = url => typeof url === "string" && /^https:\/\/github\.com\/AltusRex\/OurSpace\/issues\/\d+$/.test(url);
export function marker(key) {
  if (!keyOk(key)) throw new Error("Invalid feedback delivery key");
  return "<!-- ourspace-feedback:" + key + " -->";
}
export async function deliverIssue(row, issue, token, fetcher = fetch) {
  const tag = marker(row.export_key);
  const endpoint = "https://api.github.com/repos/" + FEEDBACK_REPO;
  const headers = { Authorization: "Bearer " + token, Accept: "application/vnd.github+json", "Content-Type": "application/json", "User-Agent": "ourspace-feedback", "X-GitHub-Api-Version": "2022-11-28" };
  const request = async (path, method = "GET", body) => {
    // Cloudflare Workers reject redirect: "error" outright (TypeError before any request is
    // sent), which silently broke every live push. "manual" works in Workers and Node; a 3xx
    // then fails the ok check below, so redirects are still never followed.
    const response = await fetcher(endpoint + path, { method, headers, ...(body ? {body: JSON.stringify(body)} : {}), redirect: "manual", signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error("GitHub feedback HTTP " + response.status);
    return response.json();
  };
  // A previous POST may have succeeded even if its response or D1 acknowledgement failed.
  // Search actual issue bodies (not the eventually consistent search index). Fail closed
  // if the scan is incomplete; never post a second issue just because lookup failed.
  if (row.retry) {
    const since = encodeURIComponent(new Date(row.created_at * 1000).toISOString());
    for (let page = 1; page <= 10; page++) {
      const items = await request("/issues?state=all&since=" + since + "&per_page=100&page=" + page);
      if (!Array.isArray(items)) throw new Error("Invalid issue listing");
      const found = items.find(i => !i.pull_request && typeof i.body === "string" && i.body.endsWith("\n" + tag) && issueUrlOk(i.html_url));
      if (found) return found.html_url;
      if (items.length < 100) break;
      if (page === 10) throw new Error("Feedback recovery scan limit reached");
    }
  }
  const result = await request("/issues", "POST", {...issue, body: issue.body + "\n" + tag});
  if (!issueUrlOk(result?.html_url)) throw new Error("Invalid issue response");
  return result.html_url;
}
