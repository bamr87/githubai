/**
 * `createGithubClient`: the thin GitHub client every host runs (Node, a browser tab, the VS Code host). REST and
 * GraphQL over an injected `fetch`, `Link` pagination with page halving on 502/504, an in-memory ETag cache keyed
 * by a digest of the token, the rate-limit headers tracked per resource, secondary-limit backoff on
 * `Retry-After`, a request ceiling, and the GHES base URL. No runtime dependency; web-standard APIs only.
 *
 * Token custody (constitution I4): the token is asked of the provider per request, sent only in the
 * `Authorization` header and only to the configured API origin; it is never stored, logged, returned or put
 * in an error. A `Link` (or any absolute URL) outside the API base is refused before anything is sent.
 *
 * Ported from hub tools/console/github_link.py `api` and `_http`, tools/console/decision_index.py `gql` and
 * its Budget model (:149-176), and the thin-client shape of templates/fleet-engines/src/github/.
 */
import { cacheKey, createEtagCache } from "./cache";
import {
  budgetError,
  DEFAULT_RATE_WAIT_S,
  errorFromResponse,
  githubMessage,
  graphqlError,
  graphqlErrorsOf,
  isUpstreamTimeout,
  kindOf,
  networkError,
  retryAfterOf,
  ssoOf,
} from "./errors";
import { tokenDigest } from "./token";
import {
  type BudgetSnapshot,
  type CachedResponse,
  type GithubClient,
  type GithubClientOptions,
  GithubError,
  type GithubResponse,
  type GraphqlOptions,
  type GraphqlResult,
  type HttpMethod,
  type PageResult,
  type PaginateOptions,
  type QueryValue,
  type RateInfo,
  type RestOptions,
} from "./types";
import { API_VERSION, DEFAULT_API_URL, githubUrls, hasDotSegment } from "./urls";

export const DEFAULT_TIMEOUT_MS = 20_000;
export const DEFAULT_USER_AGENT = "githubai";
export const DEFAULT_RETRIES = 2;
export const DEFAULT_MAX_RETRY_WAIT_S = 5;
/** GitHub's largest page, and the smallest a 502/504 halves down to (hub decision_index.py MIN_PAGE). */
export const MAX_PER_PAGE = 100;
export const MIN_PAGE = 10;

const REST_ACCEPT = "application/vnd.github+json";

interface Exchange {
  status: number;
  headers: Record<string, string>;
  data: unknown;
  rate: RateInfo | null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function intOf(value: string | undefined): number | null {
  return value !== undefined && /^\d+$/.test(value.trim()) ? Number(value.trim()) : null;
}

/** The rate-limit state of one answer, from its x-ratelimit-* headers; null when GitHub sent none. */
export function rateOf(headers: Record<string, string>): RateInfo | null {
  const limit = intOf(headers["x-ratelimit-limit"]);
  const remaining = intOf(headers["x-ratelimit-remaining"]);
  const reset = intOf(headers["x-ratelimit-reset"]);
  if (limit === null || remaining === null || reset === null) return null;
  const used = intOf(headers["x-ratelimit-used"]) ?? Math.max(0, limit - remaining);
  return { resource: headers["x-ratelimit-resource"] || "core", limit, remaining, used, reset };
}

/** The URL of one relation in a `Link` header (`<url>; rel="next"`), or null. */
export function linkRel(link: string | undefined, rel: string): string | null {
  if (!link) return null;
  for (const m of link.matchAll(/<([^>]+)>\s*;\s*rel="([^"]+)"/g)) {
    if (m[2]?.split(/\s+/).includes(rel)) return m[1] ?? null;
  }
  return null;
}

function headerRecord(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

function parseBody(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** The list in a page: the page itself, `itemsKey` of a wrapped page, or a wrapped page's one array. */
function listIn(data: unknown, itemsKey: string | undefined, path: string): unknown[] {
  if (Array.isArray(data)) return data;
  if (isRecord(data)) {
    if (itemsKey !== undefined) {
      const value = data[itemsKey];
      if (Array.isArray(value)) return value;
    } else {
      for (const value of Object.values(data)) if (Array.isArray(value)) return value;
    }
  }
  throw new TypeError(`paginate: the answer of GET ${path} is not a list${itemsKey ? ` under "${itemsKey}"` : ""}`);
}

/**
 * The next request after a 502/504 on a page: half the page size, never under MIN_PAGE, keeping the offset of
 * a numbered page (`page=3&per_page=100` becomes `page=5&per_page=50`). Null when it cannot get smaller.
 */
export function halvedPage(next: string | null, size: number): { size: number; next: string | null } | null {
  if (next === null) {
    return size > MIN_PAGE ? { size: Math.max(MIN_PAGE, Math.floor(size / 2)), next: null } : null;
  }
  const url = new URL(next);
  const current = intOf(url.searchParams.get("per_page") ?? undefined) ?? size;
  if (current <= MIN_PAGE) return null;
  const first = Math.max(MIN_PAGE, Math.floor(current / 2));
  const page = intOf(url.searchParams.get("page") ?? undefined);
  if (page === null) {
    url.searchParams.set("per_page", String(first));
    return { size: first, next: url.toString() };
  }
  const offset = (page - 1) * current;
  for (let s = first; s >= MIN_PAGE; s--) {
    if (offset % s === 0) {
      url.searchParams.set("per_page", String(s));
      url.searchParams.set("page", String(offset / s + 1));
      return { size: s, next: url.toString() };
    }
  }
  return null;
}

export function createGithubClient(opts: GithubClientOptions): GithubClient {
  const urls = githubUrls(opts.apiUrl ?? DEFAULT_API_URL, opts.webUrl);
  const apiBase = new URL(urls.apiUrl);
  const apiPath = apiBase.pathname.replace(/\/+$/, "");
  const doFetch = opts.fetch ?? ((input, init) => fetch(input, init));
  const cache = opts.cache ?? createEtagCache();
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = opts.now ?? (() => Date.now());
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const retries = opts.retries ?? DEFAULT_RETRIES;
  const maxRetryWaitS = opts.maxRetryWaitS ?? DEFAULT_MAX_RETRY_WAIT_S;
  const userAgent = opts.userAgent ?? DEFAULT_USER_AGENT;
  const maxRequests = opts.maxRequests ?? null;
  const rates = new Map<string, RateInfo>();
  const spent = { requests: 0, graphqlPoints: 0, cacheHits: 0, refused: 0 };

  function refuse(method: string, why: string): GithubError {
    return new GithubError({
      status: 0,
      kind: "validation",
      method,
      path: "(refused)",
      message: `refused to send ${method}: ${why}`,
    });
  }

  /** The absolute URL and the display path (no base, no query) of a REST path or an absolute API URL. */
  function resolveUrl(method: string, path: string, query?: Record<string, QueryValue>) {
    if (hasDotSegment(path)) throw refuse(method, "the path has a . or .. segment");
    let url: URL;
    if (/^[a-z][a-z0-9+.-]*:/i.test(path)) {
      try {
        url = new URL(path);
      } catch {
        throw refuse(method, "the URL does not parse");
      }
      const inside = url.pathname === apiPath || url.pathname.startsWith(`${apiPath}/`);
      if (url.origin !== apiBase.origin || !inside) throw refuse(method, "the URL is outside the GitHub API base");
    } else {
      if (!path.startsWith("/") || path.startsWith("//")) throw refuse(method, "a REST path starts with one /");
      url = new URL(urls.apiUrl + path);
    }
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== null && value !== undefined) url.searchParams.set(key, String(value));
    }
    return { url: url.toString(), path: url.pathname.slice(apiPath.length) || "/" };
  }

  function requestHeaders(token: string | null, accept: string, extra?: Record<string, string>) {
    const headers: Record<string, string> = { accept, "x-github-api-version": API_VERSION };
    if (userAgent) headers["user-agent"] = userAgent;
    for (const [key, value] of Object.entries(extra ?? {})) {
      const lower = key.toLowerCase();
      if (lower !== "authorization" && lower !== "cookie") headers[lower] = value;
    }
    if (token) headers.authorization = `Bearer ${token}`;
    return headers;
  }

  /** One request, retried after a short secondary rate limit; every send counts against the budget. */
  async function exchange(
    method: string,
    url: string,
    path: string,
    headers: Record<string, string>,
    body: string | undefined,
    caller: AbortSignal | undefined,
    limitMs?: number,
  ): Promise<Exchange> {
    // A caller's own time limit (its time budget) only ever shortens the client's.
    const ownMs =
      typeof limitMs === "number" && Number.isFinite(limitMs)
        ? Math.max(1, Math.min(timeoutMs, Math.ceil(limitMs)))
        : timeoutMs;
    for (let attempt = 0; ; attempt++) {
      if (maxRequests !== null && spent.requests >= maxRequests) {
        spent.refused++;
        throw budgetError(method, path, maxRequests);
      }
      if (caller?.aborted) throw caller.reason;
      spent.requests++;
      const timer = AbortSignal.timeout(ownMs);
      const signal = caller ? AbortSignal.any([caller, timer]) : timer;
      let status: number;
      let got: Record<string, string>;
      let data: unknown;
      try {
        const res = await doFetch(url, { method, headers, body, signal });
        status = res.status;
        got = headerRecord(res.headers);
        data = parseBody(await res.text());
      } catch (cause) {
        if (caller?.aborted) throw caller.reason ?? cause;
        throw networkError(method, path, cause, timer.aborted ? ownMs : undefined);
      }
      const rate = rateOf(got);
      if (rate) rates.set(rate.resource, rate);
      if ((status === 403 || status === 429) && attempt < retries) {
        if (kindOf(status, got, githubMessage(data)) === "secondary_rate_limited") {
          const wait = retryAfterOf(got, now()) ?? DEFAULT_RATE_WAIT_S;
          if (wait <= maxRetryWaitS) {
            await sleep(wait * 1000);
            continue;
          }
        }
      }
      return { status, headers: got, data, rate };
    }
  }

  async function rest<T = unknown>(method: HttpMethod, path: string, o: RestOptions = {}): Promise<GithubResponse<T>> {
    const target = resolveUrl(method, path, o.query);
    const token = await opts.tokenProvider();
    const headers = requestHeaders(token, REST_ACCEPT, o.headers);
    let key: string | null = null;
    let cached: CachedResponse | undefined;
    if (method === "GET" && o.etag !== false) {
      key = cacheKey(await tokenDigest(token), headers.accept ?? REST_ACCEPT, target.url);
      cached = cache.get(key);
    }
    if (typeof o.etag === "string") headers["if-none-match"] = o.etag;
    else if (cached) headers["if-none-match"] = cached.etag;
    let body: string | undefined;
    if (o.body !== undefined && method !== "GET") {
      body = JSON.stringify(o.body);
      headers["content-type"] = "application/json";
    }
    const ex = await exchange(method, target.url, target.path, headers, body, o.signal);
    const etag = ex.headers.etag ?? null;
    if (ex.status === 304) {
      if (cached && headers["if-none-match"] === cached.etag) {
        spent.cacheHits++;
        return {
          status: cached.status,
          data: structuredClone(cached.data) as T,
          etag: cached.etag,
          fromCache: true,
          rate: ex.rate,
          headers: { ...cached.headers, ...ex.headers },
        };
      }
      return { status: 304, data: null as T, etag, fromCache: false, rate: ex.rate, headers: ex.headers };
    }
    if ((ex.status >= 200 && ex.status < 300) || o.okStatuses?.includes(ex.status)) {
      if (key && ex.status === 200 && etag) {
        cache.set(key, { etag, status: 200, data: structuredClone(ex.data), headers: ex.headers });
      }
      return { status: ex.status, data: ex.data as T, etag, fromCache: false, rate: ex.rate, headers: ex.headers };
    }
    throw errorFromResponse({
      method,
      path: target.path,
      status: ex.status,
      headers: ex.headers,
      data: ex.data,
      rate: ex.rate,
      nowMs: now(),
      webUrl: urls.webUrl,
    });
  }

  async function paginate<T = unknown>(path: string, o: PaginateOptions = {}): Promise<PageResult<T>> {
    let size = Math.min(MAX_PER_PAGE, Math.max(1, Math.floor(o.perPage ?? MAX_PER_PAGE)));
    const maxPages = o.maxPages ?? Number.POSITIVE_INFINITY;
    const maxItems = o.maxItems ?? Number.POSITIVE_INFINITY;
    const items: T[] = [];
    let pages = 0;
    let totalCount: number | null = null;
    let truncated = false;
    let next: string | null = null;
    let ssoPartial: string[] | null = null;
    let date: string | null = null;
    for (;;) {
      let res: GithubResponse<unknown>;
      try {
        res =
          next === null
            ? await rest("GET", path, { query: { ...o.query, per_page: size }, headers: o.headers, signal: o.signal })
            : await rest("GET", next, { headers: o.headers, signal: o.signal });
      } catch (error) {
        const smaller: { size: number; next: string | null } | null = isUpstreamTimeout(error)
          ? halvedPage(next, size)
          : null;
        if (smaller === null) throw error;
        size = smaller.size;
        next = smaller.next;
        continue;
      }
      pages++;
      const page = listIn(res.data, o.itemsKey, path) as T[];
      items.push(...(o.keep ? page.filter((item) => o.keep?.(item)) : page));
      date ??= res.headers.date ?? null;
      const partial = ssoOf(res.headers, urls.webUrl)?.partial;
      if (partial) ssoPartial = [...new Set([...(ssoPartial ?? []), ...partial])];
      if (totalCount === null && isRecord(res.data) && typeof res.data.total_count === "number") {
        totalCount = res.data.total_count;
      }
      const following = linkRel(res.headers.link, "next");
      if (items.length >= maxItems) {
        truncated = items.length > maxItems || following !== null;
        items.length = Math.min(items.length, maxItems);
        break;
      }
      if (following === null) break;
      if (pages >= maxPages) {
        truncated = true;
        break;
      }
      next = following;
    }
    // A list GitHub left organizations out of is never complete.
    const out: PageResult<T> = { items, truncated, pages, totalCount };
    if (ssoPartial) Object.assign(out, { truncated: true, ssoPartial });
    if (date) out.date = date;
    return out;
  }

  async function graphql<T = unknown>(
    query: string,
    variables: Record<string, unknown> = {},
    o: GraphqlOptions = {},
  ): Promise<GraphqlResult<T>> {
    const token = await opts.tokenProvider();
    const headers = requestHeaders(token, "application/json");
    headers["content-type"] = "application/json";
    const ex = await exchange(
      "POST",
      urls.graphqlUrl,
      "/graphql",
      headers,
      JSON.stringify({ query, variables }),
      o.signal,
      o.timeoutMs,
    );
    if (ex.status < 200 || ex.status >= 300) {
      throw errorFromResponse({
        method: "POST",
        path: "/graphql",
        status: ex.status,
        headers: ex.headers,
        data: ex.data,
        rate: ex.rate,
        nowMs: now(),
        webUrl: urls.webUrl,
      });
    }
    if (!isRecord(ex.data))
      throw graphqlError(ex.status, "server", [], ex.rate, "GitHub's GraphQL answer was not JSON");
    const errors = graphqlErrorsOf(ex.data.errors);
    const data = ex.data.data;
    const cost = isRecord(data) && isRecord(data.rateLimit) ? data.rateLimit.cost : undefined;
    spent.graphqlPoints += typeof cost === "number" && cost >= 0 ? cost : 1;
    if (errors.some((e) => e.type === "RATE_LIMITED")) {
      const wait = retryAfterOf(ex.headers, now()) ?? DEFAULT_RATE_WAIT_S;
      throw graphqlError(ex.status, "rate_limited", errors, ex.rate, "GitHub's GraphQL rate limit is spent", wait);
    }
    if (!isRecord(data) || (errors.length > 0 && Object.keys(data).length === 0)) {
      const why = errors.length ? "GitHub's GraphQL answer carried errors and no data" : "GitHub's answer had no data";
      throw graphqlError(ex.status, "graphql", errors, ex.rate, why);
    }
    if (o.strict && errors.length > 0) {
      throw graphqlError(ex.status, "graphql", errors, ex.rate, "GitHub's GraphQL answer carried errors");
    }
    const sso = ssoOf(ex.headers, urls.webUrl);
    return sso ? { data: data as T, errors, rate: ex.rate, sso } : { data: data as T, errors, rate: ex.rate };
  }

  return {
    apiUrl: urls.apiUrl,
    webUrl: urls.webUrl,
    rest,
    paginate,
    graphql,
    rate(resource = "core") {
      return rates.get(resource) ?? null;
    },
    budget(): BudgetSnapshot {
      return { ...spent, maxRequests };
    },
  };
}
