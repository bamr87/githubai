import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { asRecordings, fixtureClient, fixtureFetch, mergeRecordings, type Recordings } from "../src/fixtures";
import { prByNumberQuery, prDetailQuery } from "../src/queries";
import { type GithubError, isGithubError } from "../src/types";
import { TOKEN } from "./helpers";

async function caught(p: Promise<unknown>): Promise<GithubError> {
  try {
    await p;
  } catch (error) {
    if (isGithubError(error)) return error;
    throw error;
  }
  throw new Error("expected a GithubError");
}

const base: Recordings = {
  rest: [
    { path: "/repos/o/r", body: { full_name: "o/r" } },
    { path: "/repos/o/r/issues", body: [{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }, { n: 5 }] },
    { path: "/repos/o/r/issues", query: { state: "closed" }, body: [{ n: 9 }] },
    { path: "/repos/o/r/actions/runs", body: { total_count: 3, workflow_runs: [{ id: 1 }, { id: 2 }, { id: 3 }] } },
    {
      path: "/search/issues",
      query: { q: { $match: "^repo:o/r\\b" } },
      body: { total_count: 0, incomplete_results: false, items: [] },
    },
    { method: "POST", path: "/repos/o/r/actions/runs/1/cancel", status: 202, body: {} },
    { path: "/repos/o/r/labels/good first issue", body: { name: "good first issue" } },
  ],
  graphql: [
    { operation: "Viewer", data: { viewer: { login: "octo" } } },
    { operation: "Repo", variables: { name: "r" }, data: { repository: { name: "r" } } },
    { operation: "Repo", variables: { name: "r", owner: "o" }, data: { repository: { name: "r", exact: true } } },
    { operation: "PrDetail", resolve: "nodes", data: { rateLimit: { cost: 1 } } },
    { operation: "PrByNumber", resolve: "pullRequest", data: {} },
  ],
  nodes: {
    PR_1: { id: "PR_1", number: 7, repository: { nameWithOwner: "o/r" } },
  },
};

describe("fixtureClient", () => {
  it("answers REST by method, path and the recording's query, preferring the most specific", async () => {
    const gh = fixtureClient(base);
    expect((await gh.rest("GET", "/repos/o/r")).data).toEqual({ full_name: "o/r" });
    expect((await gh.rest<unknown[]>("GET", "/repos/o/r/issues", { query: { state: "open" } })).data).toHaveLength(5);
    expect((await gh.rest<unknown[]>("GET", "/repos/o/r/issues", { query: { state: "closed" } })).data).toEqual([
      { n: 9 },
    ]);
    expect((await gh.rest("GET", "/search/issues", { query: { q: "repo:o/r is:open" } })).status).toBe(200);
    expect((await gh.rest("POST", "/repos/o/r/actions/runs/1/cancel")).status).toBe(202);
    expect((await gh.rest("GET", "/repos/o/r/labels/good%20first%20issue")).data).toEqual({ name: "good first issue" });
  });

  it("answers a miss as GitHub would, and logs every call", async () => {
    const gh = fixtureClient(base);
    expect((await caught(gh.rest("GET", "/repos/o/missing"))).notFound).toBe(true);
    expect((await caught(gh.rest("POST", "/repos/o/r/actions/runs/2/cancel"))).notFound).toBe(true);
    expect((await caught(gh.rest("GET", "/search/issues", { query: { q: "repo:x/y" } }))).notFound).toBe(true);
    expect(gh.calls.map((c) => [c.method, c.path, c.status, c.matched])).toEqual([
      ["GET", "/repos/o/missing", 404, false],
      ["POST", "/repos/o/r/actions/runs/2/cancel", 404, false],
      ["GET", "/search/issues", 404, false],
    ]);
  });

  it("pages list bodies with Link headers, as GitHub does", async () => {
    const gh = fixtureClient(base);
    const issues = await gh.paginate<{ n: number }>("/repos/o/r/issues", { perPage: 2 });
    expect(issues).toMatchObject({ truncated: false, pages: 3 });
    expect(issues.items.map((i) => i.n)).toEqual([1, 2, 3, 4, 5]);
    const runs = await gh.paginate("/repos/o/r/actions/runs", { perPage: 2, itemsKey: "workflow_runs" });
    expect(runs).toMatchObject({ pages: 2, totalCount: 3 });
    const first = await gh.rest<unknown[]>("GET", "/repos/o/r/issues");
    expect(first.data).toHaveLength(5);
    expect(first.headers.link).toBeUndefined();
  });

  it("sends ETags and answers 304, served from the client's cache", async () => {
    const gh = fixtureClient(base);
    const a = await gh.rest("GET", "/repos/o/r");
    expect(a.etag).toMatch(/^W\/"[0-9a-f]{32}"$/);
    const b = await gh.rest("GET", "/repos/o/r");
    expect(b.fromCache).toBe(true);
    expect(gh.calls[1]?.status).toBe(304);
    expect(gh.budget().cacheHits).toBe(1);
  });

  it("reads recordings live, so a test can move a value between two reads", async () => {
    const recordings: Recordings = { rest: [{ path: "/repos/o/r/actions/runs/1", body: { status: "in_progress" } }] };
    const gh = fixtureClient(recordings);
    expect((await gh.rest<{ status: string }>("GET", "/repos/o/r/actions/runs/1")).data.status).toBe("in_progress");
    const rec = recordings.rest?.[0];
    if (rec) rec.body = { status: "completed" };
    const again = await gh.rest<{ status: string }>("GET", "/repos/o/r/actions/runs/1");
    expect(again.fromCache).toBe(false);
    expect(again.data.status).toBe("completed");
  });

  it("answers GraphQL by operation name and variables", async () => {
    const gh = fixtureClient(base);
    expect((await gh.graphql("query Viewer { viewer { login } }")).data).toEqual({ viewer: { login: "octo" } });
    const loose = await gh.graphql("query Repo($name: String!) { x }", { name: "r" });
    expect(loose.data).toEqual({ repository: { name: "r" } });
    const exact = await gh.graphql("query Repo($owner: String!, $name: String!) { x }", { owner: "o", name: "r" });
    expect(exact.data).toEqual({ repository: { name: "r", exact: true } });
    const miss = await caught(gh.graphql("query Unknown { x }"));
    expect(miss.kind).toBe("graphql");
    expect(miss.graphqlErrors[0]?.type).toBe("NOT_FOUND");
    expect(gh.calls[0]).toMatchObject({ path: "/graphql", operation: "Viewer", matched: true });
  });

  it("resolves nodes(ids:) and pullRequest(number:) from the node store", async () => {
    const gh = fixtureClient(base);
    const detail = await gh.graphql<{ nodes: unknown[] }>(prDetailQuery(), { ids: ["PR_1", "PR_404"] });
    expect(detail.data.nodes).toEqual([{ id: "PR_1", number: 7, repository: { nameWithOwner: "o/r" } }, null]);
    expect(detail.errors[0]).toMatchObject({ type: "NOT_FOUND", path: ["nodes", 1] });
    expect(detail.data).toHaveProperty("rateLimit");
    const one = await gh.graphql<{ repository: { pullRequest: { id: string } } }>(prByNumberQuery(), {
      owner: "o",
      name: "r",
      number: 7,
    });
    expect(one.data.repository.pullRequest.id).toBe("PR_1");
    const none = await gh.graphql<{ repository: { pullRequest: null } }>(prByNumberQuery(), {
      owner: "o",
      name: "r",
      number: 8,
    });
    expect(none.data.repository.pullRequest).toBeNull();
    const noRepo = await gh.graphql<{ repository: null }>(prByNumberQuery(), { owner: "o", name: "x", number: 7 });
    expect(noRepo.data.repository).toBeNull();
    expect(noRepo.errors[0]?.message).toContain("Could not resolve to a Repository");
  });

  it("turns recorded refusals into GithubErrors with GitHub's semantics", async () => {
    const gh = fixtureClient({
      rest: [
        { method: "POST", path: "/x", status: 403, body: { message: "Must have admin rights to Repository." } },
        {
          path: "/limited",
          status: 403,
          body: { message: "API rate limit exceeded" },
          headers: { "x-ratelimit-remaining": "0" },
        },
      ],
    });
    expect((await caught(gh.rest("POST", "/x"))).permission).toBe(true);
    const limited = await caught(gh.rest("GET", "/limited"));
    expect(limited.kind).toBe("rate_limited");
    expect(gh.rate()?.remaining).toBe(0);
  });

  it("is anonymous by default and records only a digest of a token it is given", async () => {
    const anon = fixtureClient(base);
    await anon.rest("GET", "/repos/o/r");
    expect(anon.calls[0]?.bearerSha256).toBeNull();
    const authed = fixtureClient(base, { tokenProvider: async () => TOKEN });
    await authed.rest("GET", "/repos/o/r");
    await authed.graphql("query Viewer { viewer { login } }");
    expect(authed.calls[0]?.bearerSha256).toBe(createHash("sha256").update(TOKEN).digest("hex"));
    expect(JSON.stringify(authed.calls)).not.toContain(TOKEN);
  });

  it("tracks a rate per resource and refuses past maxRequests", async () => {
    const gh = fixtureClient(base, { maxRequests: 2 });
    await gh.rest("GET", "/repos/o/r");
    await gh.graphql("query Viewer { viewer { login } }");
    expect(gh.rate("core")).toMatchObject({ limit: 5000, remaining: 4999, used: 1 });
    expect(gh.rate("graphql")).toMatchObject({ remaining: 4999 });
    expect((await caught(gh.rest("GET", "/repos/o/r"))).kind).toBe("budget");
  });

  it("works under a GHES base URL", async () => {
    const gh = fixtureClient(base, { apiUrl: "https://ghe.example.com/api/v3" });
    expect(gh.webUrl).toBe("https://ghe.example.com");
    expect((await gh.rest("GET", "/repos/o/r")).status).toBe(200);
    expect((await gh.graphql("query Viewer { viewer { login } }")).data).toEqual({ viewer: { login: "octo" } });
  });

  it("answers 404 for a URL outside its API base", async () => {
    const fetch = fixtureFetch(base);
    expect((await fetch("https://elsewhere.example/repos/o/r")).status).toBe(404);
  });
});

describe("recordings documents", () => {
  it("merges sets, the earlier winning a tie", async () => {
    const override: Recordings = {
      rest: [{ path: "/repos/o/r", body: { full_name: "override" } }],
      nodes: { PR_1: { id: "new" } },
    };
    const merged = mergeRecordings(override, base);
    expect(merged.rest?.length).toBe((base.rest?.length ?? 0) + 1);
    expect(merged.nodes?.PR_1).toEqual({ id: "new" });
    expect((await fixtureClient(merged).rest("GET", "/repos/o/r")).data).toEqual({ full_name: "override" });
  });

  it("checks a document and names the bad entry", () => {
    expect(asRecordings(base)).toBe(base);
    expect(() => asRecordings([])).toThrow(/must be an object/);
    expect(() => asRecordings({ rest: [{ path: "repos/o/r" }] })).toThrow(/rest\[0\]\.path/);
    expect(() => asRecordings({ rest: [{ path: "/x?y=1" }] })).toThrow(/rest\[0\]\.path/);
    expect(() => asRecordings({ rest: [{ path: "/x", method: "GRAB" }] })).toThrow(/method/);
    expect(() => asRecordings({ rest: [{ path: "/x", status: 99 }] })).toThrow(/status/);
    expect(() => asRecordings({ rest: [{ path: "/x", query: { a: [1] } }] })).toThrow(/query\.a/);
    expect(() => asRecordings({ rest: [{ path: "/x", headers: { a: 1 } }] })).toThrow(/headers/);
    expect(() => asRecordings({ graphql: [{ operation: "not a name" }] })).toThrow(/operation/);
    expect(() => asRecordings({ graphql: [{ operation: "A", resolve: "everything" }] })).toThrow(/resolve/);
    expect(() => asRecordings({ graphql: [{ operation: "A", data: [] }] })).toThrow(/data/);
    expect(() => asRecordings({ nodes: { a: 1 } })).toThrow(/nodes\.a/);
  });
});
