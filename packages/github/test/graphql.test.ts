import { LOGIN_PATTERN } from "@bamr87/githubai-engine";
import { describe, expect, it } from "vitest";
import { createGithubClient } from "../src/client";
import { graphqlPages, inHalves, operationName } from "../src/graphql";
import { PR_SEARCH_QUERY, prByNumberQuery, prDetailQuery, SEARCH_LOGIN_RX, workspacePrSearch } from "../src/queries";
import { GithubError } from "../src/types";
import { fakeFetch, json, TOKEN } from "./helpers";

const client = (handler: Parameters<typeof fakeFetch>[0]) => {
  const fake = fakeFetch(handler);
  return { gh: createGithubClient({ tokenProvider: async () => TOKEN, fetch: fake.fetch }), seen: fake.seen };
};
const vars = (body: string | null) => (JSON.parse(body ?? "{}") as { variables: Record<string, unknown> }).variables;
const searchPage = (nodes: unknown[], total: number, next: string | null) =>
  json(200, {
    data: {
      search: { issueCount: total, pageInfo: { hasNextPage: next !== null, endCursor: next }, nodes },
      rateLimit: { cost: 1, remaining: 4990, resetAt: "2026-12-02T12:00:00Z" },
    },
  });
const search = (data: Record<string, unknown>) => data.search;

describe("operationName", () => {
  it("reads the name of a named query or mutation", () => {
    expect(operationName("query PrSearch($q: String!) { x }")).toBe("PrSearch");
    expect(operationName("  # a comment\n mutation AddLabel { x }")).toBe("AddLabel");
    expect(operationName("query { x }")).toBeNull();
    expect(operationName("{ x }")).toBeNull();
    expect(operationName(PR_SEARCH_QUERY)).toBe("PrSearch");
    expect(operationName(prDetailQuery())).toBe("PrDetail");
    expect(operationName(prByNumberQuery({ gateLabel: true }))).toBe("PrByNumber");
  });

  it("declares the gate label variable only when asked", () => {
    expect(prDetailQuery()).not.toContain("$gateLabel");
    expect(prDetailQuery({ gateLabel: true })).toContain("gateLabel: label(name: $gateLabel)");
    expect(prDetailQuery({ gateLabel: true })).toContain("$gateLabel: String!");
  });

  it("builds a workspace search and refuses a login that is not one", () => {
    expect(workspacePrSearch("acme", "org")).toBe("is:pr is:open archived:false org:acme sort:updated-desc");
    expect(workspacePrSearch("octo-demo", "user")).toContain(" user:octo-demo ");
    expect(() => workspacePrSearch("acme org:other", "org")).toThrow(TypeError);
  });

  it("searches an Enterprise Managed User's own workspace, with the engine's login rule", () => {
    expect(SEARCH_LOGIN_RX.source).toBe(LOGIN_PATTERN.source);
    expect(workspacePrSearch("mona-cat_octo", "user")).toContain(" user:mona-cat_octo ");
    expect(workspacePrSearch("octo_admin", "user")).toContain(" user:octo_admin ");
    for (const bad of ["octo_", "_octo", "a_b_c", "octo_ad-min", "octo_admin org:x", `${"a".repeat(36)}_abc`]) {
      expect(() => workspacePrSearch(bad, "user"), bad).toThrow(TypeError);
    }
  });
});

describe("graphqlPages (hub decision_index.py search_all)", () => {
  it("follows cursors until the last page and is complete", async () => {
    const { gh, seen } = client((req) =>
      vars(req.body).after === null
        ? searchPage([{ id: 1 }, {}], 3, "c1")
        : searchPage([{ id: 2 }, { id: 3 }], 3, null),
    );
    const res = await graphqlPages(gh, PR_SEARCH_QUERY, { q: "org:acme" }, { connection: search });
    expect(res).toMatchObject({ complete: true, total: 3, pages: 2, error: null });
    expect(res.nodes).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
    expect(vars(seen[0]?.body ?? null)).toEqual({ q: "org:acme", n: 100, after: null });
    expect(vars(seen[1]?.body ?? null)).toMatchObject({ after: "c1" });
  });

  it("stops before a page its time share cannot pay for, says budget, and goes on later from its cursor", async () => {
    // Each page costs 2.5 s of a fake clock; the share is 6 s: two pages fit, a third would not.
    let clock = 0;
    const pages: Record<string, [number[], string | null]> = {
      first: [[1, 2], "c1"],
      c1: [[3, 4], "c2"],
      c2: [[5], null],
    };
    const { gh, seen } = client((req) => {
      clock += 2500;
      const [ids, next] = pages[String(vars(req.body).after ?? "first")] ?? [[], null];
      return searchPage(
        ids.map((id) => ({ id })),
        5,
        next,
      );
    });
    const left = () => 6000 - clock;
    const one = await graphqlPages(gh, PR_SEARCH_QUERY, { q: "x" }, { connection: search, left });
    expect(one).toMatchObject({ complete: false, pages: 2, next: "c2", error: { kind: "budget" } });
    expect(one.nodes).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }]);
    expect(seen).toHaveLength(2);
    // A later call with a fresh share goes on from the cursor and knows what the earlier one held.
    clock = 0;
    const two = await graphqlPages(
      gh,
      PR_SEARCH_QUERY,
      { q: "x" },
      { connection: search, left, after: "c2", offset: 4 },
    );
    expect(two).toMatchObject({ complete: true, next: null, error: null, total: 5, nodes: [{ id: 5 }] });
    expect(vars(seen[2]?.body ?? null)).toMatchObject({ after: "c2" });
    // No time at all: nothing is sent.
    const none = await graphqlPages(gh, PR_SEARCH_QUERY, { q: "x" }, { connection: search, left: () => 0 });
    expect([none.pages, none.error?.kind, seen.length]).toEqual([0, "budget", 3]);
  });

  it("halves the page on a 502 or a GraphQL time-out and asks again", async () => {
    const { gh, seen } = client((req) => {
      const n = vars(req.body).n;
      if (n === 100) return json(502, { message: "Server Error" });
      if (n === 50) return json(200, { errors: [{ message: "Timeout on validation of query" }] });
      return searchPage([{ id: 1 }], 1, null);
    });
    const res = await graphqlPages(gh, PR_SEARCH_QUERY, { q: "x" }, { connection: search });
    expect(res.complete).toBe(true);
    expect(seen.map((s) => vars(s.body).n)).toEqual([100, 50, 25]);
  });

  it("keeps the pages read when a later page fails, and says why", async () => {
    const { gh } = client((req) =>
      vars(req.body).after === null ? searchPage([{ id: 1 }], 2, "c1") : json(401, { message: "Bad credentials" }),
    );
    const res = await graphqlPages(gh, PR_SEARCH_QUERY, { q: "x" }, { connection: search });
    expect(res).toMatchObject({ complete: false, nodes: [{ id: 1 }], error: { kind: "unauthorized" } });
  });

  it("says truncated when GitHub stops before the total, cap at maxNodes, bad_response without a connection", async () => {
    const short = client(() => searchPage([{ id: 1 }], 1500, null));
    expect((await graphqlPages(short.gh, PR_SEARCH_QUERY, {}, { connection: search })).error?.kind).toBe("truncated");
    const many = client(() => searchPage([{ id: 1 }, { id: 2 }], 10, "next"));
    const capped = await graphqlPages(many.gh, PR_SEARCH_QUERY, {}, { connection: search, maxNodes: 2 });
    expect(capped).toMatchObject({ complete: false, error: { kind: "cap" } });
    expect(many.seen).toHaveLength(1);
    const empty = client(() => json(200, { data: { search: null } }));
    expect((await graphqlPages(empty.gh, PR_SEARCH_QUERY, {}, { connection: search })).error?.kind).toBe(
      "bad_response",
    );
  });

  it("keeps partial errors GitHub sent beside data", async () => {
    const { gh } = client(() =>
      json(200, {
        data: { search: { issueCount: 1, pageInfo: { hasNextPage: false }, nodes: [{ id: 1 }] } },
        errors: [{ type: "FORBIDDEN", message: "Resource not accessible" }],
      }),
    );
    const res = await graphqlPages(gh, PR_SEARCH_QUERY, {}, { connection: search });
    expect(res.complete).toBe(true);
    expect(res.partial).toEqual([{ type: "FORBIDDEN", message: "Resource not accessible" }]);
  });
});

describe("inHalves (hub pr_queue.py read_details)", () => {
  const timeout = new GithubError({ status: 502, kind: "server", method: "POST", path: "/graphql", message: "502" });
  const denied = new GithubError({
    status: 401,
    kind: "unauthorized",
    method: "POST",
    path: "/graphql",
    message: "401",
  });

  it("splits a batch that times out until each half is read", async () => {
    const asked: number[][] = [];
    const res = await inHalves([1, 2, 3, 4, 5], 4, async (chunk) => {
      asked.push(chunk);
      if (chunk.length > 2) throw timeout;
      return chunk;
    });
    expect(asked).toEqual([[1, 2, 3, 4], [1, 2], [3, 4], [5]]);
    expect(res.results).toEqual([[1, 2], [3, 4], [5]]);
    expect(res.failed).toEqual([]);
  });

  it("stops asking after a failure that stops everything, and reports a single item that times out", async () => {
    const asked: number[][] = [];
    const res = await inHalves([1, 2, 3], 1, async (chunk) => {
      asked.push(chunk);
      if (chunk[0] === 1) throw timeout;
      throw denied;
    });
    expect(asked).toEqual([[1], [2]]);
    expect(res.failed.map((f) => f.items)).toEqual([[1], [2], [3]]);
    expect(res.failed[2]?.error).toBe(denied);
  });

  it("rethrows what is not a GitHub error", async () => {
    await expect(
      inHalves([1], 1, async () => {
        throw new RangeError("bug");
      }),
    ).rejects.toThrow(RangeError);
  });
});
