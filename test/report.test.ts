import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS helper used by a GitHub workflow
import { feedbackIssue, fence, flags, markExportedSql, reportIssue, safeTitle } from "../scripts/testbed-report-lib.mjs";

describe("feedback issues", () => {
  it("keeps member text inside a code fence it can't close", () => {
    const body = "nice\n```\n@AltusRex ![x](https://evil.test/p.png) <img src=x>\n````";
    const f = fence(body);
    expect(f.startsWith("`````text\n")).toBe(true);
    expect(f.endsWith("\n`````")).toBe(true);
    expect(f.slice(10, -6)).toBe(body);
  });

  it("makes titles without mentions, refs, links or markup", () => {
    expect(safeTitle("@everyone see #12 [here](http://x) `code` <b>hi</b>\nsecond line")).toBe("everyone see 12 herehttp://x code bhi/b");
    expect(safeTitle("a‮b")).toBe("ab");
    expect(safeTitle("x".repeat(100))).toHaveLength(70);
    expect(safeTitle("   ")).toBe("(no text)");
  });

  it("builds an issue with labels and no name", () => {
    const issue = feedbackIssue({ id: 3, kind: "bug", body: "Save button gone", page: "/edit", created_at: 1796000000 });
    expect(issue.title).toBe("[Bug] Save button gone");
    expect(issue.labels).toEqual(["feedback", "bug"]);
    expect(issue.body).toContain("while on `/edit`");
    expect(feedbackIssue({ kind: "x", body: "y", page: "`/evil`", created_at: 0 }).labels).toEqual(["feedback", "other"]);
    expect(feedbackIssue({ kind: "x", body: "y", page: "`/evil`", created_at: 0 }).body).not.toContain("evil");
  });

  it("only writes checked values back to the database", () => {
    expect(markExportedSql(4, "https://github.com/AltusRex/OurSpace/issues/12", 100)).toBe(
      "UPDATE feedback SET exported_at = 100, issue_url = 'https://github.com/AltusRex/OurSpace/issues/12' WHERE id = 4 AND exported_at IS NULL",
    );
    expect(() => markExportedSql(4, "https://github.com/a/b/issues/1'; DROP TABLE users; --", 100)).toThrow();
    expect(() => markExportedSql("4 OR 1=1", "https://github.com/a/b/issues/1", 100)).toThrow();
  });
});

describe("weekly report", () => {
  const members = { total: 6, new7: 2, active7: 4 };
  it("uses the combined request denominator when failures are not method-specific", () => {
    const week = [{ name: "view:/api/profile", count: 30 }, { name: "post:/api/profile", count: 20 }, { name: "status:4xx /api/profile", count: 12 }];
    const found = flags(week, [], members).filter((f: string) => f.includes("/api/profile"));
    expect(found).toEqual(["24% of requests to `/api/profile` failed (12 of 50). People may be hitting a confusing error."]);
  });
  it("flags errors, friction and unused features", () => {
    const week = [
      { name: "view:/edit", count: 30 },
      { name: "post:/api/profile", count: 20 },
      { name: "status:4xx /api/profile", count: 8 },
      { name: "status:5xx /u/:name", count: 2 },
      { name: "view:/messages", count: 5 },
      { name: "view:/friends", count: 5 },
      { name: "event:comment", count: 2 },
      { name: "event:comment-hustle", count: 4 },
      { name: "event:profile-saved", count: 12 },
      { name: "event:profile-rejected", count: 8 },
    ];
    const found = flags(week, [{ name: "view:/", count: 200 }], members);
    expect(found).toEqual([
      "Server errors: 2 on `/u/:name`. Check the Worker logs.",
      "40% of form posts to `/api/profile` failed (8 of 20). People may be hitting a confusing error.",
      "The hustle filter stopped 4 of 6 comments. It may be too strict; check for false positives.",
      "8 of 20 profile saves were rejected. The editor may need clearer limits or messages.",
      "Nobody opened the feedback page (`/feedback`) this week.",
      "Page views fell by 80% from last week (200 to 40).",
    ]);
  });

  it("says when nothing is unusual and renders tables", () => {
    const week = ["/edit", "/messages", "/friends", "/feedback"].map((r) => ({ name: `view:${r}`, count: 3 }));
    const issue = reportIssue({ endDay: "2026-12-07", week, prev: [], members, feedback: { week: 1, open: 0 }, blockedLinks: [{ domain: "etsy.com", count: 2 }] });
    expect(issue.title).toBe("Testbed report: week ending 2026-12-07");
    expect(issue.body).toContain("- Nothing unusual this week.");
    expect(issue.body).toContain("| `/edit` | 3 |");
    expect(issue.body).toContain("| `etsy.com` | 2 |");
  });
});
