import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createEtagCache } from "../src/cache";
import { createGithubClient, halvedPage, linkRel, MIN_PAGE, rateOf } from "../src/client";
import { isGlobalFailure, isUpstreamTimeout, ssoOf } from "../src/errors";
import { type CachedResponse, type EtagCache, GithubError, isGithubError } from "../src/types";
import { fakeFetch, json, OTHER_TOKEN, rateHeaders, recordingSleep, TOKEN } from "./helpers";

const API = "https://api.github.com";
const tokenOf = (token: string | null) => async () => token;

async function caught(p: Promise<unknown>): Promise<GithubError> {
  try {
    await p;
  } catch (error) {
    if (isGithubError(error)) return error;
    throw error;
  }
  throw new Error("expected a GithubError");
}

describe("REST requests", () => {
  it("sends the token, the media type and the API version, and reads the answer", async () => {
    const { fetch, seen } = fakeFetch(() =>
      json(200, { login: "octo" }, { etag: '"abc"', ...rateHeaders("core", 4999), "x-oauth-scopes": "repo" }),
    );
    const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch });
    const res = await gh.rest<{ login: string }>("GET", "/user", { query: { a: 1, b: null, c: undefined } });
    expect(res.status).toBe(200);
    expect(res.data.login).toBe("octo");
    expect(res.etag).toBe('"abc"');
    expect(res.fromCache).toBe(false);
    expect(res.headers["x-oauth-scopes"]).toBe("repo");
    expect(res.rate).toEqual({ resource: "core", limit: 5000, remaining: 4999, used: 1, reset: 1_800_000_000 });
    expect(seen[0]?.url).toBe(`${API}/user?a=1`);
    expect(seen[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.accept).toBe("application/vnd.github+json");
    expect(seen[0]?.headers["x-github-api-version"]).toBe("2022-11-28");
    expect(seen[0]?.headers["user-agent"]).toBe("githubai");
    expect(gh.rate()).toEqual(res.rate);
  });

  it("asks the provider per request and never lets a caller set Authorization", async () => {
    let calls = 0;
    const { fetch, seen } = fakeFetch(() => json(200, {}));
    const gh = createGithubClient({
      tokenProvider: async () => {
        calls++;
        return TOKEN;
      },
      fetch,
    });
    await gh.rest("GET", "/a", { headers: { Authorization: "Bearer stolen", Cookie: "x=1", Accept: "text/plain" } });
    await gh.rest("GET", "/b");
    expect(calls).toBe(2);
    expect(seen[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.cookie).toBeUndefined();
    expect(seen[0]?.headers.accept).toBe("text/plain");
  });

  it("sends no Authorization when the provider has no token, and no User-Agent when told not to", async () => {
    const { fetch, seen } = fakeFetch(() => json(200, []));
    const gh = createGithubClient({ tokenProvider: tokenOf(null), fetch, userAgent: "" });
    await gh.rest("GET", "/repos/o/r/issues");
    expect(seen[0]?.headers.authorization).toBeUndefined();
    expect(seen[0]?.headers["user-agent"]).toBeUndefined();
  });

  it("sends a JSON body on writes and treats okStatuses as answers", async () => {
    const { fetch, seen } = fakeFetch((req) =>
      req.method === "DELETE" ? json(404, { message: "Not Found" }) : json(201, {}),
    );
    const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch });
    const res = await gh.rest("POST", "/repos/o/r/issues/1/comments", { body: { body: "hi" } });
    expect(res.status).toBe(201);
    expect(seen[0]?.body).toBe('{"body":"hi"}');
    expect(seen[0]?.headers["content-type"]).toBe("application/json");
    const gone = await gh.rest("DELETE", "/repos/o/r/issues/1/labels/x", { okStatuses: [404] });
    expect(gone.status).toBe(404);
  });

  it("answers 204 with null data", async () => {
    const { fetch } = fakeFetch(() => json(204));
    const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch });
    expect((await gh.rest("PUT", "/x")).data).toBeNull();
  });

  it("refuses paths that climb or leave the API base, sending nothing", async () => {
    const { fetch, seen } = fakeFetch(() => json(200, {}));
    const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch });
    for (const bad of [
      "/repos/o/../user",
      "/repos/%2e%2e/x",
      "repos/o/r",
      "//evil.example/x",
      "https://evil.example/user",
    ]) {
      const err = await caught(gh.rest("GET", bad));
      expect(err.kind).toBe("validation");
      expect(err.status).toBe(0);
    }
    expect(seen).toHaveLength(0);
  });
});

describe("errors", () => {
  const cases: [number, Record<string, string>, unknown, string][] = [
    [401, {}, { message: "Bad credentials" }, "unauthorized"],
    [403, {}, { message: "Resource not accessible by personal access token" }, "forbidden"],
    [404, {}, { message: "Not Found" }, "not_found"],
    [409, {}, { message: "Cannot cancel a workflow run that is completed." }, "conflict"],
    [422, {}, { message: "Validation Failed" }, "validation"],
    [500, {}, null, "server"],
    [502, {}, "<html>bad gateway</html>", "server"],
  ];
  for (const [status, headers, body, kind] of cases) {
    it(`maps ${status} to ${kind}`, async () => {
      const { fetch } = fakeFetch(() => json(status, body ?? undefined, headers));
      const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch, retries: 0 });
      const err = await caught(gh.rest("GET", "/repos/o/r?ignored=1"));
      expect(err).toBeInstanceOf(GithubError);
      expect(err.kind).toBe(kind);
      expect(err.status).toBe(status);
      expect(err.path).toBe("/repos/o/r");
      expect(err.method).toBe("GET");
    });
  }

  it("says permission and not found through the getters, and keeps the documentation URL", async () => {
    const { fetch } = fakeFetch((_req, n) =>
      n === 1
        ? json(403, { message: "Must have admin rights to Repository.", documentation_url: "https://docs.example/x" })
        : json(404, { message: "Not Found" }),
    );
    const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch });
    const forbidden = await caught(gh.rest("POST", "/repos/o/r/actions/runs/1/rerun-failed-jobs"));
    expect(forbidden.permission).toBe(true);
    expect(forbidden.rateLimited).toBe(false);
    expect(forbidden.documentationUrl).toBe("https://docs.example/x");
    expect(forbidden.message).toContain("Must have admin rights");
    const missing = await caught(gh.rest("GET", "/repos/o/missing"));
    expect(missing.notFound).toBe(true);
  });

  it("never puts a token in an error, even when an answer echoes one", async () => {
    const { fetch } = fakeFetch(() => json(422, { message: `token ${TOKEN} and Bearer ${OTHER_TOKEN} rejected` }));
    const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch });
    const err = await caught(gh.rest("GET", "/x"));
    const text = JSON.stringify({ ...err, message: err.message });
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain(OTHER_TOKEN);
    expect(err.message).toContain("[redacted]");
  });

  it("reports an unreachable GitHub as a network error with status 0", async () => {
    const gh = createGithubClient({
      tokenProvider: tokenOf(TOKEN),
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    });
    const err = await caught(gh.rest("GET", "/user"));
    expect(err.kind).toBe("network");
    expect(err.status).toBe(0);
    expect(err.message).toContain("fetch failed");
  });

  it("gives up after its time limit, and passes a caller's abort through unchanged", async () => {
    const hang = (_: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        if (init?.signal?.aborted) reject(init.signal.reason);
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    const slow = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch: hang, timeoutMs: 20 });
    const timedOut = await caught(slow.rest("GET", "/user"));
    expect(timedOut.kind).toBe("network");
    expect(timedOut.message).toContain("no answer within");

    // A caller's own, shorter time limit (its time budget) ends one GraphQL request; a longer one never extends it.
    const patient = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch: hang, timeoutMs: 10_000 });
    const budgeted = await caught(patient.graphql("query { viewer { login } }", {}, { timeoutMs: 15 }));
    expect([budgeted.kind, budgeted.message]).toEqual(["network", expect.stringContaining("no answer within 15 ms")]);
    const capped = await caught(slow.graphql("query { viewer { login } }", {}, { timeoutMs: 60_000 }));
    expect(capped.message).toContain("no answer within 20 ms");

    const controller = new AbortController();
    const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch: hang, timeoutMs: 10_000 });
    const pending = gh.rest("GET", "/user", { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("SAML single sign-on (X-GitHub-SSO)", () => {
  const SSO = "https://github.com/orgs/octo-org/sso?authorization_request=A1B2C3";

  it("reads the header: a requirement with GitHub's own link, or organizations left out", () => {
    const web = "https://github.com";
    expect(ssoOf({ "x-github-sso": `required; url=${SSO}` }, web)).toEqual({
      required: { url: SSO, organization: "octo-org" },
      partial: null,
    });
    // A link off the GitHub web host is never kept as a place to authorize a token.
    expect(ssoOf({ "x-github-sso": "required; url=https://evil.example/orgs/x/sso" }, web)?.required).toEqual({
      url: null,
      organization: null,
    });
    expect(ssoOf({ "x-github-sso": "required; url=not a url" }, web)?.required?.url).toBeNull();
    expect(ssoOf({ "x-github-sso": "partial-results; organizations=21955855,20582480" }, web)).toEqual({
      required: null,
      partial: ["21955855", "20582480"],
    });
    expect(ssoOf({ "x-github-sso": "partial-results" }, web)?.partial).toEqual([]);
    expect(ssoOf({}, web)).toBeNull();
  });

  it("is its own kind on a 403 or a 404, carries the link, and stops a read like a refused token", async () => {
    for (const status of [403, 404]) {
      const { fetch } = fakeFetch(() =>
        json(
          status,
          { message: "Resource protected by organization SAML enforcement." },
          { "x-github-sso": `required; url=${SSO}` },
        ),
      );
      const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch });
      const err = await caught(gh.rest("GET", "/orgs/octo-org/repos"));
      expect([err.kind, err.status, err.sso]).toEqual(["sso_required", status, { url: SSO, organization: "octo-org" }]);
      expect([err.permission, err.notFound, isGlobalFailure(err)]).toEqual([false, false, true]);
      expect(err.message).toContain("SAML single sign-on");
    }
    // On a GitHub Enterprise Server the link must be on that server's web host.
    const { fetch } = fakeFetch(() => json(403, {}, { "x-github-sso": `required; url=${SSO}` }));
    const ghes = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch, apiUrl: "https://ghe.example.com" });
    expect((await caught(ghes.rest("GET", "/orgs/x/repos"))).sso).toEqual({ url: null, organization: null });
  });

  it("calls a list GitHub left organizations out of partial, never complete", async () => {
    const { fetch } = fakeFetch(() =>
      json(200, [{ id: 1 }], { "x-github-sso": "partial-results; organizations=21955855" }),
    );
    const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch });
    expect(await gh.paginate("/user/repos")).toEqual({
      items: [{ id: 1 }],
      truncated: true,
      pages: 1,
      totalCount: null,
      ssoPartial: ["21955855"],
    });
    const gql = fakeFetch(() =>
      json(200, { data: { viewer: { login: "x" } } }, { "x-github-sso": "partial-results; organizations=7" }),
    );
    const g2 = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch: gql.fetch });
    expect((await g2.graphql("query { viewer { login } }")).sso).toEqual({ required: null, partial: ["7"] });
  });
});

describe("rate limits and backoff", () => {
  it("waits a short Retry-After on a secondary limit and retries", async () => {
    const { fetch, seen } = fakeFetch((_req, n) =>
      n === 1
        ? json(403, { message: "You have exceeded a secondary rate limit." }, { "retry-after": "2" })
        : json(200, { ok: true }),
    );
    const { sleep, sleeps } = recordingSleep();
    const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch, sleep });
    const res = await gh.rest<{ ok: boolean }>("GET", "/search/issues");
    expect(res.data.ok).toBe(true);
    expect(sleeps).toEqual([2000]);
    expect(seen).toHaveLength(2);
    expect(gh.budget().requests).toBe(2);
  });

  it("throws a long Retry-After at once, with retryAfterS", async () => {
    const { fetch, seen } = fakeFetch(() => json(429, { message: "too many" }, { "retry-after": "120" }));
    const { sleep, sleeps } = recordingSleep();
    const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch, sleep });
    const err = await caught(gh.rest("GET", "/x"));
    expect(err.kind).toBe("secondary_rate_limited");
    expect(err.rateLimited).toBe(true);
    expect(err.retryAfterS).toBe(120);
    expect(sleeps).toEqual([]);
    expect(seen).toHaveLength(1);
  });

  it("stops retrying after its retries, and assumes a minute when GitHub names no wait", async () => {
    const { fetch, seen } = fakeFetch(() => json(403, { message: "secondary rate limit" }, { "retry-after": "1" }));
    const { sleep, sleeps } = recordingSleep();
    const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch, sleep, retries: 2 });
    const err = await caught(gh.rest("GET", "/x"));
    expect(err.kind).toBe("secondary_rate_limited");
    expect(sleeps).toEqual([1000, 1000]);
    expect(seen).toHaveLength(3);

    const bare = fakeFetch(() => json(403, { message: "You have exceeded a secondary rate limit" }));
    const gh2 = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch: bare.fetch, sleep });
    expect((await caught(gh2.rest("GET", "/x"))).retryAfterS).toBe(60);
  });

  it("does not retry a spent primary limit, and says when it resets", async () => {
    const reset = 1_800_000_600;
    const { fetch, seen } = fakeFetch(() =>
      json(403, { message: "API rate limit exceeded for user." }, rateHeaders("core", 0, 5000, reset)),
    );
    const { sleep, sleeps } = recordingSleep();
    const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch, sleep, now: () => 1_800_000_000_000 });
    const err = await caught(gh.rest("GET", "/x"));
    expect(err.kind).toBe("rate_limited");
    expect(err.retryAfterS).toBe(600);
    expect(err.rate?.remaining).toBe(0);
    expect(sleeps).toEqual([]);
    expect(seen).toHaveLength(1);
    expect(gh.rate("core")?.remaining).toBe(0);
  });

  it("tracks each resource's rate from the headers", async () => {
    const { fetch } = fakeFetch((req) =>
      req.url.endsWith("/graphql")
        ? json(200, { data: { viewer: { login: "o" } } }, rateHeaders("graphql", 4990))
        : json(200, {}, rateHeaders("core", 4000)),
    );
    const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch });
    expect(gh.rate()).toBeNull();
    await gh.rest("GET", "/user");
    await gh.graphql("query Me { viewer { login } }");
    expect(gh.rate()?.remaining).toBe(4000);
    expect(gh.rate("graphql")?.remaining).toBe(4990);
    expect(rateOf({})).toBeNull();
  });
});

describe("the request budget", () => {
  it("counts requests and GraphQL points, and refuses past the ceiling without sending", async () => {
    let queries = 0;
    const { fetch, seen } = fakeFetch((req) => {
      if (!req.url.endsWith("/graphql")) return json(200, {});
      queries++;
      return json(200, { data: queries === 1 ? { rateLimit: { cost: 3, remaining: 4997 }, x: 1 } : { x: 1 } });
    });
    const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch, maxRequests: 3 });
    await gh.rest("GET", "/a");
    await gh.graphql("query A { x rateLimit { cost remaining } }");
    await gh.graphql("query B { x }");
    const err = await caught(gh.rest("GET", "/b"));
    expect(err.kind).toBe("budget");
    expect(err.status).toBe(0);
    expect(seen).toHaveLength(3);
    expect(gh.budget()).toEqual({ requests: 3, graphqlPoints: 4, cacheHits: 0, refused: 1, maxRequests: 3 });
  });
});

describe("the ETag cache", () => {
  function etagServer(body: unknown) {
    return fakeFetch((req) =>
      req.headers["if-none-match"] === '"v1"'
        ? json(304, undefined, { etag: '"v1"' })
        : json(200, body, { etag: '"v1"' }),
    );
  }

  it("answers a 304 from the cache at no rate cost", async () => {
    const { fetch, seen } = etagServer([{ id: 1 }]);
    const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch });
    const first = await gh.rest<{ id: number }[]>("GET", "/repos/o/r/issues");
    first.data.push({ id: 99 }); // a caller's change never reaches the cache
    const second = await gh.rest<{ id: number }[]>("GET", "/repos/o/r/issues");
    expect(seen[1]?.headers["if-none-match"]).toBe('"v1"');
    expect(second.fromCache).toBe(true);
    expect(second.status).toBe(200);
    expect(second.data).toEqual([{ id: 1 }]);
    expect(gh.budget()).toMatchObject({ requests: 2, cacheHits: 1 });
  });

  it("keys entries by a digest of the token, never the token, so tokens do not share answers", async () => {
    const keys: string[] = [];
    const inner = createEtagCache();
    const cache: EtagCache = {
      get: (k) => inner.get(k),
      set: (k: string, v: CachedResponse) => {
        keys.push(k);
        inner.set(k, v);
      },
      clear: () => inner.clear(),
      get size() {
        return inner.size;
      },
    };
    const { fetch, seen } = etagServer({ secret: "only for the first token" });
    const a = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch, cache });
    const b = createGithubClient({ tokenProvider: tokenOf(OTHER_TOKEN), fetch, cache });
    await a.rest("GET", "/repos/o/private");
    await b.rest("GET", "/repos/o/private");
    expect(seen[1]?.headers["if-none-match"]).toBeUndefined();
    expect(keys).toHaveLength(2);
    expect(keys.join(" ")).not.toContain(TOKEN);
    expect(keys.join(" ")).not.toContain(OTHER_TOKEN);
    expect(keys[0]).toContain(createHash("sha256").update(TOKEN).digest("hex"));
    expect(cache.size).toBe(2);
  });

  it("skips the cache with etag: false and sends a caller's ETag as given", async () => {
    const { fetch, seen } = etagServer({ n: 1 });
    const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch });
    await gh.rest("GET", "/x", { etag: false });
    await gh.rest("GET", "/x", { etag: false });
    expect(seen[1]?.headers["if-none-match"]).toBeUndefined();
    const mine = await gh.rest("GET", "/x", { etag: '"v1"' });
    expect(seen[2]?.headers["if-none-match"]).toBe('"v1"');
    expect(mine.status).toBe(304);
    expect(mine.data).toBeNull();
    expect(mine.fromCache).toBe(false);
  });

  it("evicts the least recently used entry past its bound", () => {
    const cache = createEtagCache(2);
    const entry = (etag: string): CachedResponse => ({ etag, status: 200, data: null, headers: {} });
    cache.set("a", entry("a"));
    cache.set("b", entry("b"));
    cache.get("a");
    cache.set("c", entry("c"));
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")?.etag).toBe("a");
    expect(cache.size).toBe(2);
    cache.clear();
    expect(cache.size).toBe(0);
  });
});

describe("pagination", () => {
  const page = (url: string, items: unknown[], next?: string, extra: Record<string, string> = {}) =>
    json(200, items, next ? { link: `<${next}>; rel="next", <${url}>; rel="last"`, ...extra } : extra);

  it("follows Link rel=next and asks 100 a page", async () => {
    const { fetch, seen } = fakeFetch((req) => {
      const u = new URL(req.url);
      return u.searchParams.get("page") === "2"
        ? page(req.url, [3])
        : page(req.url, [1, 2], `${API}/repositories/1/issues?per_page=100&page=2`);
    });
    const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch });
    const res = await gh.paginate<number>("/repos/o/r/issues", { query: { state: "open" } });
    expect(res).toEqual({ items: [1, 2, 3], truncated: false, pages: 2, totalCount: null });
    expect(seen[0]?.url).toBe(`${API}/repos/o/r/issues?state=open&per_page=100`);
    expect(seen[1]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("reads a wrapped page by itemsKey and keeps total_count", async () => {
    const { fetch } = fakeFetch(() => json(200, { total_count: 7, workflow_runs: [{ id: 1 }, { id: 2 }] }));
    const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch });
    const res = await gh.paginate<{ id: number }>("/repos/o/r/actions/runs", { itemsKey: "workflow_runs" });
    expect(res.items.map((r) => r.id)).toEqual([1, 2]);
    expect(res.totalCount).toBe(7);
    const auto = await gh.paginate("/repos/o/r/actions/runs");
    expect(auto.items).toHaveLength(2);
    await expect(gh.paginate("/repos/o/r/actions/runs", { itemsKey: "jobs" })).rejects.toThrow(TypeError);
  });

  it("stops at maxItems and maxPages and says truncated", async () => {
    const { fetch } = fakeFetch((req) => {
      const n = Number(new URL(req.url).searchParams.get("page") ?? "1");
      return page(req.url, [n * 10 + 1, n * 10 + 2], `${API}/x?per_page=2&page=${n + 1}`);
    });
    const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch });
    const byItems = await gh.paginate<number>("/x", { perPage: 2, maxItems: 3 });
    expect(byItems).toMatchObject({ items: [11, 12, 21], truncated: true, pages: 2 });
    const byPages = await gh.paginate<number>("/x", { perPage: 2, maxPages: 1 });
    expect(byPages).toMatchObject({ items: [11, 12], truncated: true, pages: 1 });
    const exact = fakeFetch(() => page(`${API}/y`, [1, 2]));
    const gh2 = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch: exact.fetch });
    expect(await gh2.paginate("/y", { maxItems: 2 })).toMatchObject({ truncated: false });
  });

  it("counts only the items `keep` keeps toward maxItems, reading on page by page within maxPages", async () => {
    // Pages of two pull requests then one issue: 2 issues are wanted, so it reads until it has them.
    const { fetch, seen } = fakeFetch((req) => {
      const n = Number(new URL(req.url).searchParams.get("page") ?? "1");
      const items = [{ n, pr: true }, { n, pr: true }, { n }];
      return page(req.url, items, n < 4 ? `${API}/x?per_page=3&page=${n + 1}` : undefined);
    });
    const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch });
    const keep = (i: unknown) => !(i as { pr?: boolean }).pr;
    const two = await gh.paginate<{ n: number }>("/x", { perPage: 3, maxItems: 2, keep });
    expect(two).toMatchObject({ items: [{ n: 1 }, { n: 2 }], truncated: true, pages: 2 });
    const capped = await gh.paginate<{ n: number }>("/x", { perPage: 3, maxItems: 10, maxPages: 3, keep });
    expect(capped).toMatchObject({ items: [{ n: 1 }, { n: 2 }, { n: 3 }], truncated: true, pages: 3 });
    const all = await gh.paginate<{ n: number }>("/x", { perPage: 3, maxItems: 10, keep });
    expect(all).toMatchObject({ items: [{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }], truncated: false, pages: 4 });
    expect(seen.length).toBe(2 + 3 + 4);
  });

  it("keeps GitHub's own clock (the first page's Date header) when it sent one", async () => {
    const { fetch } = fakeFetch((req) => page(req.url, [1], undefined, { date: "Wed, 02 Dec 2026 10:00:00 GMT" }));
    const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch });
    expect((await gh.paginate("/x")).date).toBe("Wed, 02 Dec 2026 10:00:00 GMT");
  });

  it("refuses a Link to another host, so the token never leaves the API base", async () => {
    const { fetch, seen } = fakeFetch(() => page(`${API}/x`, [1], "https://evil.example/steal?page=2"));
    const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch });
    const err = await caught(gh.paginate("/x"));
    expect(err.kind).toBe("validation");
    expect(seen).toHaveLength(1);
  });

  it("halves the page on a 502 and keeps the offset", async () => {
    const { fetch, seen } = fakeFetch((req) => {
      const u = new URL(req.url);
      const p = u.searchParams.get("page");
      const size = u.searchParams.get("per_page");
      if (p === "2" && size === "100") return json(502, { message: "Server Error" });
      if (p === "3" && size === "50") return page(req.url, [3]);
      return page(req.url, [1, 2], `${API}/x?per_page=100&page=2`);
    });
    const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch });
    const res = await gh.paginate<number>("/x");
    expect(res.items).toEqual([1, 2, 3]);
    expect(new URL(seen[2]?.url ?? "").searchParams.get("page")).toBe("3");
    expect(new URL(seen[2]?.url ?? "").searchParams.get("per_page")).toBe("50");
  });

  it("halves the first page down to the minimum on 504s, then gives up", async () => {
    const { fetch, seen } = fakeFetch(() => json(504, { message: "We couldn't respond to your request in time" }));
    const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch });
    const err = await caught(gh.paginate("/x"));
    expect(isUpstreamTimeout(err)).toBe(true);
    const sizes = seen.map((s) => new URL(s.url).searchParams.get("per_page"));
    expect(sizes).toEqual(["100", "50", "25", "12", String(MIN_PAGE)]);
  });

  it("does not halve on other failures", async () => {
    const { fetch, seen } = fakeFetch(() => json(403, { message: "Forbidden" }));
    const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch });
    expect((await caught(gh.paginate("/x"))).kind).toBe("forbidden");
    expect(seen).toHaveLength(1);
  });

  it("computes the halved page for numbered and cursor pages", () => {
    expect(halvedPage(null, 100)).toEqual({ size: 50, next: null });
    expect(halvedPage(null, MIN_PAGE)).toBeNull();
    expect(halvedPage(`${API}/x?per_page=100&page=3`, 100)?.next).toBe(`${API}/x?per_page=50&page=5`);
    expect(halvedPage(`${API}/x?per_page=25&page=3`, 25)?.next).toBe(`${API}/x?per_page=10&page=6`);
    expect(halvedPage(`${API}/x?per_page=100&after=abc`, 100)?.next).toBe(`${API}/x?per_page=50&after=abc`);
    expect(halvedPage(`${API}/x?per_page=10&page=2`, 10)).toBeNull();
  });

  it("parses Link headers", () => {
    const link = `<${API}/x?page=2>; rel="next", <${API}/x?page=9>; rel="last"`;
    expect(linkRel(link, "next")).toBe(`${API}/x?page=2`);
    expect(linkRel(link, "last")).toBe(`${API}/x?page=9`);
    expect(linkRel(link, "prev")).toBeNull();
    expect(linkRel(undefined, "next")).toBeNull();
  });
});

describe("GraphQL", () => {
  it("posts the query and variables to /graphql and returns data with partial errors", async () => {
    const { fetch, seen } = fakeFetch(() =>
      json(200, {
        data: { repository: null, viewer: { login: "o" } },
        errors: [{ type: "NOT_FOUND", path: ["repository"], message: "Could not resolve to a Repository" }],
      }),
    );
    const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch });
    const res = await gh.graphql<{ viewer: { login: string } }>("query Q($o: String!) { viewer { login } }", {
      o: "x",
    });
    expect(seen[0]?.url).toBe(`${API}/graphql`);
    expect(seen[0]?.method).toBe("POST");
    expect(JSON.parse(seen[0]?.body ?? "{}")).toEqual({
      query: "query Q($o: String!) { viewer { login } }",
      variables: { o: "x" },
    });
    expect(seen[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(res.data.viewer.login).toBe("o");
    expect(res.errors).toEqual([
      { type: "NOT_FOUND", path: ["repository"], message: "Could not resolve to a Repository" },
    ]);
    const strict = await caught(gh.graphql("query Q { viewer { login } }", {}, { strict: true }));
    expect(strict.kind).toBe("graphql");
    expect(strict.graphqlErrors).toHaveLength(1);
  });

  it("throws when errors come with no data, and reads a time-out as an upstream timeout", async () => {
    const { fetch } = fakeFetch((_req, n) =>
      n === 1
        ? json(200, { data: null, errors: [{ message: "Field 'nope' doesn't exist on type 'Query'" }] })
        : json(200, {
            errors: [
              { message: "Something went wrong while executing your query. This may be the result of a timeout" },
            ],
          }),
    );
    const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch });
    const bad = await caught(gh.graphql("query { nope }"));
    expect(bad.kind).toBe("graphql");
    expect(bad.message).toContain("Field 'nope'");
    expect(isUpstreamTimeout(bad)).toBe(false);
    const slow = await caught(gh.graphql("query { search }"));
    expect(isUpstreamTimeout(slow)).toBe(true);
  });

  it("maps RATE_LIMITED, HTTP failures and a non-JSON answer", async () => {
    const answers = [
      json(
        200,
        { data: null, errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }] },
        rateHeaders("graphql", 0, 5000, 1_800_000_060),
      ),
      json(502, { message: "Server Error" }),
      new Response("<html>oops</html>", { status: 200 }),
      json(401, { message: "Bad credentials" }),
    ];
    const { fetch } = fakeFetch((_req, n) => answers[n - 1] ?? json(500));
    const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch, now: () => 1_800_000_000_000 });
    const limited = await caught(gh.graphql("query { x }"));
    expect(limited.kind).toBe("rate_limited");
    expect(limited.retryAfterS).toBe(60);
    const gateway = await caught(gh.graphql("query { x }"));
    expect(gateway.kind).toBe("server");
    expect(gateway.path).toBe("/graphql");
    expect(isUpstreamTimeout(gateway)).toBe(true);
    expect((await caught(gh.graphql("query { x }"))).kind).toBe("server");
    expect((await caught(gh.graphql("query { x }"))).kind).toBe("unauthorized");
  });
});

describe("base URLs", () => {
  it("talks to GHES under /api/v3 and /api/graphql, and follows a Link inside that base", async () => {
    const base = "https://ghe.example.com/api/v3";
    const { fetch, seen } = fakeFetch((req) =>
      req.url.endsWith("/api/graphql")
        ? json(200, { data: { ok: true } })
        : new URL(req.url).searchParams.get("page") === "2"
          ? json(200, [2])
          : json(200, [1], { link: `<${base}/orgs/acme/repos?per_page=100&page=2>; rel="next"` }),
    );
    const gh = createGithubClient({ tokenProvider: tokenOf(TOKEN), fetch, apiUrl: base });
    expect(gh.apiUrl).toBe(base);
    expect(gh.webUrl).toBe("https://ghe.example.com");
    const res = await gh.paginate<number>("/orgs/acme/repos");
    expect(res.items).toEqual([1, 2]);
    expect(seen[0]?.url).toBe(`${base}/orgs/acme/repos?per_page=100`);
    await gh.graphql("query { ok }");
    expect(seen[2]?.url).toBe("https://ghe.example.com/api/graphql");
    const outside = await caught(gh.rest("GET", "https://ghe.example.com/other/x"));
    expect(outside.kind).toBe("validation");
  });

  it("defaults to github.com and reads a GHES web base as the API base", () => {
    const gh = createGithubClient({ tokenProvider: tokenOf(null) });
    expect(gh.apiUrl).toBe("https://api.github.com");
    expect(gh.webUrl).toBe("https://github.com");
    const ghes = createGithubClient({ tokenProvider: tokenOf(null), apiUrl: "https://ghe.example.com/" });
    expect(ghes.apiUrl).toBe("https://ghe.example.com/api/v3");
    expect(() => createGithubClient({ tokenProvider: tokenOf(null), apiUrl: "ftp://x" })).toThrow(TypeError);
  });
});
