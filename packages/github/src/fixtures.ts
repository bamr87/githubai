/**
 * `fixtureClient(recordings)`: the GitHub client over recorded answers, for tests, `--demo` and verify. It is the
 * real client (`createGithubClient`) over a fake `fetch` that answers from the recordings, so pagination, the
 * ETag cache, rate tracking, errors and GraphQL handling behave exactly as they do against GitHub.
 *
 * Matching (fixtures/demo/README.md says the same with the demo's paths and operations):
 * - REST: by method (default GET), path (the API path without the base, e.g. `/repos/acme/web/actions/runs`) and
 *   the recording's `query`, each named key of which must match; keys it does not name are ignored, and so are
 *   `page` and `per_page`, which the fixture applies itself (GitHub's default page is 30; a `Link` header is sent
 *   when there are more pages). A list body (an array, or an object with `total_count` and one array) is paged.
 * - GraphQL: by the operation name of the document (`query PrSearch(...)`) and the recording's `variables`, each
 *   named variable of which must match. `resolve: "nodes"` answers `nodes(ids: $ids)` from `recordings.nodes`;
 *   `resolve: "pullRequest"` answers `repository(owner, name) { pullRequest(number) }` from the same store.
 * - A matcher is a literal (compared as JSON, or as text for a query value) or `{ "$match": "<regex>" }`.
 * - When several recordings match, the one naming the most keys wins; on a tie, the first listed.
 * - No match: REST answers 404 `Not Found` and GraphQL a `NOT_FOUND` error, as GitHub does; `calls` shows it.
 *
 * Recordings are read when a request arrives, not copied, so a test may change one between two calls (a run
 * that moved between plan and apply). Every answer carries x-ratelimit-* headers and a GET 200 an ETag.
 */
import { createGithubClient } from "./client";
import { operationName } from "./graphql";
import { sha256Hex } from "./token";
import type { EtagCache, FetchLike, GithubClient, GraphqlErrorItem, HttpMethod, TokenProvider } from "./types";
import { githubUrls } from "./urls";

/** The fixture world's GitHub, on a reserved domain (RFC 2606) so no demo link reaches a real account. */
export const FIXTURE_API_URL = "https://api.github.example";
export const FIXTURE_WEB_URL = "https://github.example";

export type Matcher = string | number | boolean | null | { $match: string };

export interface RestRecording {
  method?: HttpMethod;
  /** The API path without the base and query: `/repos/acme/web/issues`. */
  path: string;
  query?: Record<string, Matcher>;
  /** Default 200. */
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
  note?: string;
}

export interface GraphqlRecording {
  operation: string;
  variables?: Record<string, unknown>;
  status?: number;
  data?: Record<string, unknown> | null;
  errors?: GraphqlErrorItem[];
  /** Fill `nodes(ids:)` or `repository { pullRequest(number:) }` from `Recordings.nodes`. */
  resolve?: "nodes" | "pullRequest";
  headers?: Record<string, string>;
  note?: string;
}

export interface Recordings {
  rest?: RestRecording[];
  graphql?: GraphqlRecording[];
  /** GraphQL nodes by global id, each with every field any recorded query asks for. */
  nodes?: Record<string, Record<string, unknown>>;
}

export interface FixtureCall {
  method: string;
  /** The API path (`/graphql` for GraphQL). */
  path: string;
  query: Record<string, string>;
  operation: string | null;
  variables: Record<string, unknown> | null;
  status: number;
  matched: boolean;
  /** SHA-256 of the bearer token sent, null for none: a test can tell which token acted without keeping it. */
  bearerSha256: string | null;
}

export interface FixtureOptions {
  tokenProvider?: TokenProvider;
  apiUrl?: string;
  webUrl?: string;
  maxRequests?: number;
  cache?: EtagCache;
  retries?: number;
  maxRetryWaitS?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface FixtureClient extends GithubClient {
  /** Every request the client sent, in order. */
  readonly calls: FixtureCall[];
  readonly recordings: Recordings;
}

const METHODS: readonly string[] = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const LIMITS: Record<string, number> = { core: 5000, graphql: 5000, search: 30 };

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isRegex = (m: unknown): m is { $match: string } => isRecord(m) && typeof m.$match === "string";

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => deepEqual(a[k], b[k]));
  }
  return false;
}

/** How many keys a recording names, when every one matches; -1 when one does not. */
function score(want: Record<string, unknown> | undefined, has: (key: string) => unknown, asText: boolean): number {
  let n = 0;
  for (const [key, matcher] of Object.entries(want ?? {})) {
    const value = has(key);
    if (value === undefined || value === null) {
      if (matcher !== null || asText) return -1;
    } else if (isRegex(matcher)) {
      if (!new RegExp(matcher.$match).test(String(value))) return -1;
    } else if (asText ? String(matcher) !== String(value) : !deepEqual(matcher, value)) {
      return -1;
    }
    n++;
  }
  return n;
}

function best<R>(items: readonly R[] | undefined, scoreOf: (r: R) => number): R | null {
  let pick: R | null = null;
  let top = -1;
  for (const r of items ?? []) {
    const s = scoreOf(r);
    if (s > top) {
      top = s;
      pick = r;
    }
  }
  return pick;
}

/** Slice a list body to the requested page and say where the other pages are (`Link`), as GitHub does. */
function paged(body: unknown, url: URL): { body: unknown; link: string | null } {
  let list: unknown[] | null = null;
  let key: string | null = null;
  if (Array.isArray(body)) list = body;
  else if (isRecord(body) && typeof body.total_count === "number") {
    const arrays = Object.keys(body).filter((k) => Array.isArray(body[k]));
    if (arrays.length === 1) {
      key = arrays[0] ?? null;
      list = key ? (body[key] as unknown[]) : null;
    }
  }
  if (!list) return { body, link: null };
  const perPage = Math.min(100, Math.max(1, Number(url.searchParams.get("per_page")) || 30));
  const page = Math.max(1, Number(url.searchParams.get("page")) || 1);
  const last = Math.max(1, Math.ceil(list.length / perPage));
  const slice = list.slice((page - 1) * perPage, page * perPage);
  const rel = (p: number, name: string) => {
    const u = new URL(url);
    u.searchParams.set("per_page", String(perPage));
    u.searchParams.set("page", String(p));
    return `<${u.toString()}>; rel="${name}"`;
  };
  const links: string[] = [];
  if (page < last) links.push(rel(page + 1, "next"), rel(last, "last"));
  if (page > 1) links.push(rel(page - 1, "prev"), rel(1, "first"));
  return {
    body: key && isRecord(body) ? { ...body, [key]: slice } : slice,
    link: links.length ? links.join(", ") : null,
  };
}

interface Answer {
  status: number;
  body: unknown;
  headers: Record<string, string>;
  matched: boolean;
}

function notFound(): Answer {
  return {
    status: 404,
    body: { message: "Not Found", documentation_url: "https://docs.github.com/rest", status: "404" },
    headers: {},
    matched: false,
  };
}

function answerGraphql(recordings: Recordings, op: string | null, vars: Record<string, unknown>): Answer {
  const rec = best(
    (recordings.graphql ?? []).filter((r) => r.operation === op),
    (r) => score(r.variables, (k) => vars[k], false),
  );
  if (!rec) {
    const message = `no recording answers the GraphQL operation ${op ?? "(anonymous)"}`;
    return { status: 200, body: { data: null, errors: [{ type: "NOT_FOUND", message }] }, headers: {}, matched: false };
  }
  let data: Record<string, unknown> | null = rec.data === undefined ? null : structuredClone(rec.data);
  const errors: GraphqlErrorItem[] = structuredClone(rec.errors ?? []);
  const store = recordings.nodes ?? {};
  if (rec.resolve === "nodes") {
    const ids = Array.isArray(vars.ids) ? vars.ids.map(String) : [];
    const nodes = ids.map((id, i) => {
      const node = store[id];
      if (!node) {
        errors.push({
          type: "NOT_FOUND",
          path: ["nodes", i],
          message: `Could not resolve to a node with the global id of '${id}'`,
        });
      }
      return node ? structuredClone(node) : null;
    });
    data = { ...(data ?? {}), nodes };
  } else if (rec.resolve === "pullRequest") {
    const nwo = `${String(vars.owner)}/${String(vars.name)}`.toLowerCase();
    const all = Object.values(store);
    const repoOf = (n: Record<string, unknown>) =>
      String((isRecord(n.repository) ? n.repository.nameWithOwner : "") ?? "").toLowerCase();
    const node = all.find((n) => repoOf(n) === nwo && n.number === vars.number);
    let repository: Record<string, unknown> | null = { pullRequest: node ? structuredClone(node) : null };
    if (!all.some((n) => repoOf(n) === nwo)) {
      repository = null;
      errors.push({
        type: "NOT_FOUND",
        path: ["repository"],
        message: `Could not resolve to a Repository with the name '${vars.owner}/${vars.name}'.`,
      });
    } else if (!node) {
      errors.push({
        type: "NOT_FOUND",
        path: ["repository", "pullRequest"],
        message: `Could not resolve to a PullRequest with the number of ${String(vars.number)}.`,
      });
    }
    data = { ...(data ?? {}), repository };
  }
  const body = errors.length > 0 ? { data, errors } : { data };
  return { status: rec.status ?? 200, body, headers: { ...rec.headers }, matched: true };
}

function answerRest(recordings: Recordings, method: string, path: string, url: URL): Answer {
  const rec = best(
    (recordings.rest ?? []).filter((r) => (r.method ?? "GET").toUpperCase() === method && r.path === path),
    (r) => score(r.query, (k) => url.searchParams.get(k), true),
  );
  if (!rec) return notFound();
  const status = rec.status ?? 200;
  const headers = { ...rec.headers };
  let body: unknown = rec.body === undefined ? null : structuredClone(rec.body);
  if (method === "GET" && status === 200) {
    const page = paged(body, url);
    body = page.body;
    if (page.link) headers.link = page.link;
  }
  return { status, body, headers, matched: true };
}

/** The fake `fetch` behind `fixtureClient`: answers from `recordings`, never touches the network. */
export function fixtureFetch(
  recordings: Recordings,
  opts: { apiUrl?: string; now?: () => number; calls?: FixtureCall[] } = {},
): FetchLike {
  const urls = githubUrls(opts.apiUrl ?? FIXTURE_API_URL);
  const base = new URL(urls.apiUrl);
  const basePath = base.pathname.replace(/\/+$/, "");
  const now = opts.now ?? (() => Date.now());
  const reset = Math.floor(now() / 1000) + 3600;
  const used: Record<string, number> = {};
  return async (input, init) => {
    const request = input instanceof Request ? input : null;
    if (init?.signal?.aborted) throw init.signal.reason;
    const url = new URL(request ? request.url : String(input));
    const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
    const sent = new Headers(init?.headers ?? request?.headers);
    const bearer = /^bearer\s+(.+)$/i.exec(sent.get("authorization") ?? "")?.[1] ?? null;
    const text = typeof init?.body === "string" ? init.body : request ? await request.text() : "";
    let answer: Answer;
    let path: string;
    let operation: string | null = null;
    let variables: Record<string, unknown> | null = null;
    let resource = "core";
    if (`${url.origin}${url.pathname}` === urls.graphqlUrl && method === "POST") {
      path = "/graphql";
      resource = "graphql";
      let payload: unknown = null;
      try {
        payload = JSON.parse(text);
      } catch {
        payload = null;
      }
      const query = isRecord(payload) && typeof payload.query === "string" ? payload.query : "";
      operation = operationName(query);
      variables = isRecord(payload) && isRecord(payload.variables) ? payload.variables : {};
      answer = answerGraphql(recordings, operation, variables);
    } else if (url.origin === base.origin && url.pathname.startsWith(`${basePath}/`)) {
      path = url.pathname
        .slice(basePath.length)
        .split("/")
        .map((s) => {
          try {
            return decodeURIComponent(s);
          } catch {
            return s;
          }
        })
        .join("/");
      if (path.startsWith("/search/")) resource = "search";
      answer = answerRest(recordings, method, path, url);
    } else {
      path = url.pathname;
      answer = notFound();
    }
    const etag =
      method === "GET" && answer.status === 200
        ? `W/"${(await sha256Hex(JSON.stringify(answer.body))).slice(0, 32)}"`
        : null;
    const notModified = etag !== null && sent.get("if-none-match") === etag;
    if (!notModified) used[resource] = (used[resource] ?? 0) + 1;
    const limit = LIMITS[resource] ?? 5000;
    const headers: Record<string, string> = {
      "content-type": "application/json; charset=utf-8",
      "x-github-api-version-selected": "2022-11-28",
      "x-ratelimit-limit": String(limit),
      "x-ratelimit-remaining": String(Math.max(0, limit - (used[resource] ?? 0))),
      "x-ratelimit-used": String(used[resource] ?? 0),
      "x-ratelimit-reset": String(reset),
      "x-ratelimit-resource": resource,
      ...(etag ? { etag } : {}),
      ...answer.headers,
    };
    const status = notModified ? 304 : answer.status;
    opts.calls?.push({
      method,
      path,
      query: Object.fromEntries(url.searchParams),
      operation,
      variables,
      status,
      matched: answer.matched,
      bearerSha256: bearer ? await sha256Hex(bearer) : null,
    });
    const empty = notModified || [204, 205, 304].includes(status) || answer.body === null || answer.body === undefined;
    return new Response(empty ? null : JSON.stringify(answer.body), { status, headers });
  };
}

/** The real client over `fixtureFetch`: anonymous unless a token provider is given; never sleeps. */
export function fixtureClient(recordings: Recordings, opts: FixtureOptions = {}): FixtureClient {
  const calls: FixtureCall[] = [];
  const apiUrl = opts.apiUrl ?? FIXTURE_API_URL;
  const client = createGithubClient({
    tokenProvider: opts.tokenProvider ?? (async () => null),
    fetch: fixtureFetch(recordings, { apiUrl, now: opts.now, calls }),
    apiUrl,
    webUrl: opts.webUrl ?? (apiUrl === FIXTURE_API_URL ? FIXTURE_WEB_URL : undefined),
    maxRequests: opts.maxRequests,
    cache: opts.cache,
    retries: opts.retries,
    maxRetryWaitS: opts.maxRetryWaitS,
    sleep: opts.sleep ?? (async () => {}),
    now: opts.now,
    userAgent: "githubai-fixtures",
  });
  return { ...client, calls, recordings };
}

/** Several recording sets as one; on a tie the earlier set wins, so put overrides first. */
export function mergeRecordings(...sets: Recordings[]): Recordings {
  const out: Recordings = { rest: [], graphql: [], nodes: {} };
  for (const set of sets) {
    out.rest?.push(...(set.rest ?? []));
    out.graphql?.push(...(set.graphql ?? []));
    for (const [id, node] of Object.entries(set.nodes ?? {})) {
      if (out.nodes && !(id in out.nodes)) out.nodes[id] = node;
    }
  }
  return out;
}

function fail(where: string, what: string): never {
  throw new TypeError(`${where} ${what}`);
}

function checkHeaders(value: unknown, where: string): void {
  if (value === undefined) return;
  if (!isRecord(value) || !Object.values(value).every((v) => typeof v === "string")) {
    fail(where, "must map header names to strings");
  }
}

function checkStatus(value: unknown, where: string): void {
  if (value !== undefined && !(Number.isInteger(value) && (value as number) >= 200 && (value as number) <= 599)) {
    fail(where, "must be an HTTP status from 200 to 599");
  }
}

/** Check a recordings document (a parsed JSON file) and type it; throws a TypeError naming the bad entry. */
export function asRecordings(value: unknown, where = "recordings"): Recordings {
  if (!isRecord(value)) fail(where, "must be an object");
  const { rest, graphql, nodes } = value;
  if (rest !== undefined) {
    if (!Array.isArray(rest)) fail(`${where}.rest`, "must be an array");
    rest.forEach((r: unknown, i) => {
      const at = `${where}.rest[${i}]`;
      if (!isRecord(r)) fail(at, "must be an object");
      if (typeof r.path !== "string" || !r.path.startsWith("/") || r.path.includes("?")) {
        fail(`${at}.path`, "must be an API path starting with / and without a query");
      }
      if (r.method !== undefined && !METHODS.includes(String(r.method))) fail(`${at}.method`, "must be an HTTP method");
      checkStatus(r.status, `${at}.status`);
      checkHeaders(r.headers, `${at}.headers`);
      if (r.query !== undefined) {
        if (!isRecord(r.query)) fail(`${at}.query`, "must be an object");
        for (const [k, m] of Object.entries(r.query)) {
          if (!(["string", "number", "boolean"].includes(typeof m) || isRegex(m))) {
            fail(`${at}.query.${k}`, "must be text, a number, a boolean or { $match }");
          }
        }
      }
    });
  }
  if (graphql !== undefined) {
    if (!Array.isArray(graphql)) fail(`${where}.graphql`, "must be an array");
    graphql.forEach((g: unknown, i) => {
      const at = `${where}.graphql[${i}]`;
      if (!isRecord(g)) fail(at, "must be an object");
      if (typeof g.operation !== "string" || !/^[_A-Za-z][_0-9A-Za-z]*$/.test(g.operation)) {
        fail(`${at}.operation`, "must be a GraphQL operation name");
      }
      if (g.variables !== undefined && !isRecord(g.variables)) fail(`${at}.variables`, "must be an object");
      if (g.data !== undefined && g.data !== null && !isRecord(g.data)) fail(`${at}.data`, "must be an object or null");
      if (g.errors !== undefined && !Array.isArray(g.errors)) fail(`${at}.errors`, "must be an array");
      if (g.resolve !== undefined && g.resolve !== "nodes" && g.resolve !== "pullRequest") {
        fail(`${at}.resolve`, 'must be "nodes" or "pullRequest"');
      }
      checkStatus(g.status, `${at}.status`);
      checkHeaders(g.headers, `${at}.headers`);
    });
  }
  if (nodes !== undefined) {
    if (!isRecord(nodes)) fail(`${where}.nodes`, "must map node ids to objects");
    for (const [id, node] of Object.entries(nodes)) {
      if (!isRecord(node)) fail(`${where}.nodes.${id}`, "must be an object");
    }
  }
  return value as Recordings;
}
