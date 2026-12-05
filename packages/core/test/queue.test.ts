/**
 * The PR queue's reader on a workspace too large for one request (FR18, NFR6, NFR7): 812 open pull requests, a search
 * page that takes 2.5 s and a detail batch 1.5 s on a fake clock, against the default 20 s budget. The search gets its
 * own share and is kept between requests (going on from where the budget stopped it), the detail of the most recently
 * updated pull requests is read first in what is left, and each answer is partial with the unread count, never a
 * page of rows all unread and never a green it did not read. Also the detail read's check contexts (F3).
 */
import { DEFAULT_POLICY, type Policy, policyOf } from "@bamr87/githubai-engine";
import type { GithubClient, GraphqlResult } from "@bamr87/githubai-github";
import { describe, expect, it } from "vitest";
import { detailCache, detailOf, readQueue, searchCache } from "../src/queue";

const N = 812;
const BASE = Date.parse("2026-12-02T09:00:00Z");

/** Pull request i: the search returns them in an order that is not the update order, as a busy org's may be. */
const updatedOf = (i: number) => new Date(BASE - ((i * 37) % N) * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z");
const node = (i: number) => ({
  __typename: "PullRequest",
  id: `PR_${i}`,
  number: i + 1,
  title: `change ${i}`,
  url: `https://github.example/acme/r${i % 40}/pull/${i + 1}`,
  createdAt: "2026-11-01T00:00:00Z",
  updatedAt: updatedOf(i),
  isDraft: false,
  baseRefName: "main",
  headRefName: `feat/${i}`,
  author: { login: "renovate", __typename: "Bot" },
  repository: { nameWithOwner: `acme/r${i % 40}`, isPrivate: false, isArchived: false },
  labels: { nodes: [] },
});
const green = (id: string) => ({
  id,
  mergeable: "MERGEABLE",
  mergeStateStatus: "CLEAN",
  repository: { mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false, isPrivate: false },
  files: { totalCount: 1, nodes: [{ path: "docs/a.md", changeType: "MODIFIED" }] },
  commits: {
    nodes: [
      {
        commit: {
          oid: "a".repeat(40),
          statusCheckRollup: {
            state: "SUCCESS",
            contexts: {
              totalCount: 1,
              pageInfo: { hasNextPage: false },
              nodes: [{ __typename: "CheckRun", name: "ci", status: "COMPLETED", conclusion: "SUCCESS" }],
            },
          },
        },
      },
    ],
  },
});

/** A GitHub that answers PrSearch and PrDetail from the 812, advancing a fake clock per request. */
function slowGithub(clock: { t: number }, searchMs = 2500, detailMs = 1500) {
  const searches: (string | null)[] = [];
  const detailed: string[] = [];
  const all = Array.from({ length: N }, (_, i) => node(i));
  const github = {
    async graphql(query: string, vars: Record<string, unknown> = {}): Promise<GraphqlResult<unknown>> {
      if (query.includes("query PrSearch")) {
        clock.t += searchMs;
        const after = (vars.after as string | null) ?? null;
        searches.push(after);
        const start = after ? Number(after.slice(1)) : 0;
        const nodes = all.slice(start, start + Number(vars.n));
        const end = start + nodes.length;
        return {
          data: { search: { issueCount: N, pageInfo: { hasNextPage: end < N, endCursor: `c${end}` }, nodes } },
          errors: [],
          rate: null,
        };
      }
      clock.t += detailMs;
      const ids = vars.ids as string[];
      detailed.push(...ids);
      return { data: { nodes: ids.map(green) }, errors: [], rate: null };
    },
  } as unknown as GithubClient;
  return { github, searches, detailed };
}

describe("a workspace with 812 open pull requests", () => {
  it("lists them over a few requests and reads the newest detail first, each answer partial with what is unread", async () => {
    const clock = { t: 0 };
    const gh = slowGithub(clock);
    const cache = detailCache();
    const searches = searchCache();
    let wall = Date.parse("2026-12-02T10:00:00Z");
    const ask = () => {
      wall += 1000;
      return readQueue({
        github: gh.github,
        workspace: "acme",
        kind: "org",
        policy: DEFAULT_POLICY,
        now: new Date(wall),
        clock: () => clock.t,
        cache,
        searches,
        digest: "digest-a",
      });
    };

    // 1. The search gets 12 s of the 20: four pages (10 s), not a fifth it could not finish. The detail of the 35
    // most recently updated of those 400 is read in the rest; the answer says how many are not read yet.
    const first = await ask();
    expect(gh.searches).toEqual([null, "c100", "c200", "c300"]);
    expect(first.status).toBe("partial");
    expect([first.counts.total, first.counts.unread, first.detail.read]).toEqual([400, 365, 35]);
    expect(first.elapsed_s).toBeLessThanOrEqual(first.budget_s + 1.5);
    const listed = first.rows.map((r) => ({ key: r.key, at: r.updated_at ?? "" }));
    const newest = [...listed].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, 35);
    expect(new Set(first.rows.filter((r) => r.read).map((r) => r.key))).toEqual(new Set(newest.map((r) => r.key)));
    expect(first.rows.filter((r) => !r.read).every((r) => r.checks.state !== "green")).toBe(true);
    expect(first.warnings).toEqual([
      "400 of 812 open pull request(s) are listed so far: ask again to list the rest",
      "365 of 400 pull request(s) have not been read yet (the most recently updated are read first): ask again to read more",
    ]);
    expect(first.errors.map((e) => [e.stage, e.kind])).toEqual([
      ["search", "budget"],
      ["budget", "budget"],
    ]);

    // 2. The search goes on from its cursor, never from the first page again.
    const second = await ask();
    expect(gh.searches.slice(4)).toEqual(["c400", "c500", "c600", "c700"]);
    expect([second.counts.total, second.counts.unread]).toEqual([800, 730]);

    // 3. The last page; then the kept search is reused and the whole budget goes to detail, until every one is read.
    const third = await ask();
    expect(gh.searches.slice(8)).toEqual(["c800"]);
    expect(third.counts.total).toBe(N);
    let unread = third.counts.unread;
    let last = third;
    for (let i = 0; i < 20 && last.status !== "ok"; i += 1) {
      last = await ask();
      expect(last.counts.unread).toBeLessThan(unread);
      // The whole 20 s on detail: 14 batches of 5 at 1.5 s each, or what is left.
      expect(last.detail.read).toBe(Math.min(70, unread));
      unread = last.counts.unread;
    }
    expect(gh.searches).toHaveLength(9);
    expect(last).toMatchObject({ status: "ok", complete: true, warnings: [], errors: [] });
    expect(last.counts.unread).toBe(0);
    expect(new Set(gh.detailed).size).toBe(N);
  });

  it("searches again once the search is a minute old, and never shares one token's search with another", async () => {
    const clock = { t: 0 };
    const gh = slowGithub(clock, 10, 10);
    const searches = searchCache();
    const at = (wallMs: number, digest: string) =>
      readQueue({
        github: gh.github,
        workspace: "acme",
        kind: "org",
        policy: policyOf({ prs: { detail_batch: 20, concurrency: 16 } }),
        now: new Date(wallMs),
        clock: () => clock.t,
        cache: detailCache(),
        searches,
        digest,
      });
    const t = Date.parse("2026-12-02T10:00:00Z");
    await at(t, "digest-a");
    expect(gh.searches).toHaveLength(9);
    await at(t + 30_000, "digest-a");
    expect(gh.searches).toHaveLength(9);
    await at(t + 30_000, "digest-b");
    expect(gh.searches).toHaveLength(18);
    await at(t + 61_000, "digest-a");
    expect(gh.searches).toHaveLength(27);
    expect(gh.searches[18]).toBeNull();
  });

  it("finishes a search over requests close enough together, however long the whole takes", async () => {
    const clock = { t: 0 };
    const gh = slowGithub(clock);
    const searches = searchCache();
    const t = Date.parse("2026-12-02T10:00:00Z");
    for (const s of [0, 50, 100]) {
      await readQueue({
        github: gh.github,
        workspace: "acme",
        kind: "org",
        policy: DEFAULT_POLICY,
        now: new Date(t + s * 1000),
        clock: () => clock.t,
        cache: detailCache(),
        searches,
        digest: "digest-a",
      });
    }
    // 4 pages, 4 more from the cursor, the last: never the first page again.
    expect(gh.searches.filter((c) => c === null)).toHaveLength(1);
    expect(gh.searches).toHaveLength(9);
  });

  it("says GitHub's 1,000-result ceiling once, and again on each answer from the kept search", async () => {
    const clock = { t: 0 };
    const github = {
      async graphql(query: string) {
        if (!query.includes("query PrSearch")) return { data: { nodes: [] }, errors: [], rate: null };
        const search = { issueCount: 1500, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [node(0)] };
        return { data: { search }, errors: [], rate: null };
      },
    } as unknown as GithubClient;
    const searches = searchCache();
    const ask = () =>
      readQueue({
        github,
        workspace: "acme",
        kind: "org",
        policy: DEFAULT_POLICY,
        now: new Date("2026-12-02T10:00:00Z"),
        clock: () => clock.t,
        cache: detailCache(),
        searches,
        digest: "digest-a",
      });
    for (const doc of [await ask(), await ask()]) {
      expect(doc.status).toBe("partial");
      expect(doc.errors.filter((e) => e.kind === "truncated")).toHaveLength(1);
    }
  });

  it("reads one round of detail even when a single search page used the whole budget", async () => {
    const clock = { t: 0 };
    const gh = slowGithub(clock, 25_000, 100);
    const policy: Policy = DEFAULT_POLICY;
    const doc = await readQueue({
      github: gh.github,
      workspace: "acme",
      kind: "org",
      policy,
      now: new Date("2026-12-02T10:00:00Z"),
      clock: () => clock.t,
      cache: detailCache(),
      searches: searchCache(),
      digest: "digest-a",
    });
    expect(gh.searches).toHaveLength(1);
    // One round: a batch for each worker, the most recently updated first.
    expect(doc.detail.read).toBe(policy.prs.concurrency * policy.prs.detail_batch);
    expect(doc.status).toBe("partial");
  });
});

describe("the detail read's check contexts", () => {
  it("says when GitHub had more checks than it returned, so a first page under a red rollup is never green", () => {
    const pr = green("PR_1");
    const commit = pr.commits.nodes[0]?.commit as Record<string, unknown>;
    const many = Array.from({ length: 100 }, (_, i) => ({
      __typename: "CheckRun",
      name: `job-${i}`,
      status: "COMPLETED",
      conclusion: "SUCCESS",
    }));
    commit.statusCheckRollup = {
      state: "FAILURE",
      contexts: { totalCount: 130, pageInfo: { hasNextPage: true }, nodes: many },
    };
    const d = detailOf(pr, "2026-12-02T10:00:00Z", DEFAULT_POLICY);
    expect([d.contexts?.length, d.contexts_complete, d.contexts_total, d.rollup]).toEqual([100, false, 130, "FAILURE"]);
    // Every check read, as GitHub says: complete. A page with no next page but a larger count is not.
    commit.statusCheckRollup = {
      state: "SUCCESS",
      contexts: { totalCount: 100, pageInfo: { hasNextPage: false }, nodes: many },
    };
    expect(detailOf(pr, "x", DEFAULT_POLICY).contexts_complete).toBe(true);
    commit.statusCheckRollup = {
      state: "SUCCESS",
      contexts: { totalCount: 101, pageInfo: { hasNextPage: false }, nodes: many },
    };
    expect(detailOf(pr, "x", DEFAULT_POLICY).contexts_complete).toBe(false);
    // A read that does not say whether there is more is not proof of every check; no rollup means no checks.
    commit.statusCheckRollup = { state: "SUCCESS", contexts: { nodes: many } };
    expect(detailOf(pr, "x", DEFAULT_POLICY).contexts_complete).toBe(false);
    commit.statusCheckRollup = null;
    expect(detailOf(pr, "x", DEFAULT_POLICY).contexts_complete).toBe(true);
  });

  it("builds the review's case: 100 green checks read of 130 with GitHub's rollup FAILURE is failing, not ready", async () => {
    const clock = { t: 0 };
    const many = Array.from({ length: 100 }, (_, i) => ({
      __typename: "CheckRun",
      name: `job-${i}`,
      status: "COMPLETED",
      conclusion: "SUCCESS",
    }));
    const github = {
      async graphql(query: string, vars: Record<string, unknown> = {}) {
        if (query.includes("query PrSearch")) {
          const search = { issueCount: 1, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [node(0)] };
          return { data: { search }, errors: [], rate: null };
        }
        const pr = green((vars.ids as string[])[0] as string);
        (pr.commits.nodes[0]?.commit as Record<string, unknown>).statusCheckRollup = {
          state: "FAILURE",
          contexts: { totalCount: 130, pageInfo: { hasNextPage: true }, nodes: many },
        };
        return { data: { nodes: [pr] }, errors: [], rate: null };
      },
    } as unknown as GithubClient;
    const doc = await readQueue({
      github,
      workspace: "acme",
      kind: "org",
      policy: policyOf({ prs: { detail_batch: 1 } }),
      now: new Date("2026-12-02T10:00:00Z"),
      clock: () => clock.t,
      cache: detailCache(),
      digest: "digest-a",
    });
    const row = doc.rows[0];
    expect(row?.checks).toMatchObject({ state: "failing", false_red: false, incomplete: true, contexts_total: 130 });
    expect([row?.readiness.verdict, row?.auto_merge.ok, row?.group]).toEqual(["not-ready", false, "fix-checks"]);
    expect(JSON.stringify(row?.readiness)).not.toContain("superseded");
    expect(row?.checks.failing).toEqual(["30 check(s) past the 100 read (GitHub's rollup: FAILURE)"]);
  });
});
