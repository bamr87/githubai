// "Improve this page" files a public issue, so it carries the page's route pattern and source file and nothing about
// where the person is (no address, query, title, repository or organization), and knows when to warn first.
import { describe, expect, it } from "vitest";
import { repo } from "../test/fixtures";
import { FEEDBACK_REPO, feedbackIssue, feedbackPage, privateRepos } from "./Feedback";

describe("feedbackPage", () => {
  it("names a page by its route, never by the values in its path", () => {
    expect(feedbackPage("/repos/acme/secret-thing")).toEqual({
      label: "Repository",
      route: "/repos/:owner/:repo",
      source: "packages/web/src/pages/Repo.tsx",
    });
    expect(feedbackPage("/nowhere/acme")).toEqual({ label: "Not found", route: "(no route)", source: "" });
  });
});

describe("feedbackIssue", () => {
  it("prefills an issue on githubai with the route pattern, the source and the person's words only", () => {
    const issue = feedbackIssue({
      page: feedbackPage("/repos/acme/secret-thing"),
      type: "accessibility",
      text: "the | table\nscrolls sideways",
      version: "0.8.0",
      surface: "vscode",
    });
    const url = new URL(issue.url);
    expect(`${url.origin}${url.pathname}`).toBe(`https://github.com/${FEEDBACK_REPO}/issues/new`);
    expect(issue.title).toBe("[Accessibility issue] Repository");
    expect(issue.labels).toEqual(["page-feedback", "bug", "area:a11y"]);
    expect(url.searchParams.get("body")).toBe(issue.body);
    expect(issue.body).toContain("| **Route** | `/repos/:owner/:repo` |");
    expect(issue.body).toContain("packages/web/src/pages/Repo.tsx");
    expect(issue.body).toContain("| **githubai** | 0.8.0 (VS Code) |");
    expect(issue.body).toContain("the | table\nscrolls sideways");
    expect(issue.body).toContain("<!-- fleet-feedback v1 type=accessibility -->");
    expect(issue.url).not.toMatch(/acme|secret/);
  });

  it("keeps a long description under GitHub's prefilled-URL limit", () => {
    const issue = feedbackIssue({
      page: feedbackPage("/prs"),
      type: "feature",
      text: "x".repeat(20_000),
      surface: "browser",
    });
    expect(issue.url.length).toBeLessThan(7000);
  });
});

describe("privateRepos", () => {
  it("is yes for any private repository, no only for a full list of public ones, and unknown otherwise", () => {
    expect(privateRepos({ items: [repo("a"), repo("b", { private: true })], truncated: false })).toBe("yes");
    expect(privateRepos({ items: [repo("a")], truncated: false })).toBe("no");
    expect(privateRepos({ items: [repo("a")], truncated: true })).toBe("unknown");
    expect(privateRepos(undefined)).toBe("unknown");
  });
});
