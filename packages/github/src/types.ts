/**
 * The GitHub client contract: what the core, the hosts and the tests program against. `createGithubClient`
 * (client.ts) implements it over an injected `fetch`; `fixtureClient` (fixtures.ts) implements it over
 * recordings for tests, `--demo` and verify.
 *
 * Token custody (constitution I4, ADR 0008): the client gets its token from a `TokenProvider` per request and
 * never stores, logs or returns it. Error messages, `GithubError` fields and cache keys never hold a token;
 * the ETag cache is keyed by a digest of the token, so two users of one core never share a cached answer.
 *
 * Ported shape: hub tools/console/github_link.py `api` and `GitHubError`; tools/console/decision_index.py
 * `gql` and the Pool/Budget model :149-176, :435-510; templates/fleet-engines/src/github/types.ts (thin client).
 */
import type { RateLimit } from "@bamr87/githubai-engine";

/** Resolves the acting token: `null` means none (demo, or a BYOT request without one). Called per request. */
export type TokenProvider = () => Promise<string | null>;

/** The `fetch` the client calls: the global one in Node, a browser or the VS Code host, a fake in tests. */
export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** One rate-limit resource from the x-ratelimit-* headers (`core`, `graphql`, `search`, ...). */
export type RateInfo = RateLimit;

export type QueryValue = string | number | boolean | null | undefined;

export interface RestOptions {
  /** Query parameters appended to the path; `null` and `undefined` are left out. */
  query?: Record<string, QueryValue>;
  /** A JSON body for POST, PUT, PATCH and DELETE. */
  body?: unknown;
  /**
   * Conditional GET. `true` (the default for GET) uses the client's ETag cache: a 304 answers with the cached
   * body and `fromCache: true` and costs no rate limit. A string sends it as `If-None-Match`. `false` skips the cache.
   */
  etag?: boolean | string;
  /** Extra request headers (an `Accept` media type, say). Never `Authorization`: the token comes from the provider. */
  headers?: Record<string, string>;
  /** Treat these statuses as answers rather than errors (204 and 404 for "absent is the goal", say). */
  okStatuses?: readonly number[];
  signal?: AbortSignal;
}

export interface GithubResponse<T> {
  status: number;
  data: T;
  /** The response's ETag, when GitHub sent one. */
  etag: string | null;
  /** Served from the ETag cache after a 304. */
  fromCache: boolean;
  /** The rate-limit resource this call counted against, when the headers said. */
  rate: RateInfo | null;
  /** Response headers, lower-cased. Never contains a credential (GitHub sends none back). */
  headers: Record<string, string>;
}

export interface PaginateOptions {
  query?: Record<string, QueryValue>;
  /** `per_page`; GitHub's maximum is 100. Halved on a 502 or 504 (NFR6). */
  perPage?: number;
  /** Stop after this many pages; the result says `truncated`. */
  maxPages?: number;
  /** Stop after this many items (of those `keep` keeps); the result says `truncated`. */
  maxItems?: number;
  /**
   * Keep only the items this accepts, and count only those toward `maxItems` (the issues list, which also returns
   * pull requests). Reading goes on, page by page, until `maxItems` are kept, the list ends or `maxPages` is reached.
   */
  keep?: (item: unknown) => boolean;
  /** The array's key in a wrapped page, e.g. `workflow_runs`, `jobs`, `workflows`, `items`, `repositories`. */
  itemsKey?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export interface PageResult<T> {
  items: T[];
  /** More pages or items existed than were read, or GitHub left some out (`ssoPartial`). */
  truncated: boolean;
  pages: number;
  /** `total_count` from a wrapped page, when GitHub sent one. */
  totalCount: number | null;
  /**
   * GitHub left out what belongs to organizations that enforce SAML single sign-on this token is not authorized for
   * (`X-GitHub-SSO: partial-results; organizations=<ids>`): their ids, or an empty list when it named none. Absent
   * when nothing was left out. A list with it is `truncated`.
   */
  ssoPartial?: string[];
  /** GitHub's own clock: the `Date` header of the first page, when it sent one (time windows GitHub enforces). */
  date?: string;
}

export interface GraphqlOptions {
  /** Fail when the answer carries any error, even with data (the default returns the errors beside the data). */
  strict?: boolean;
  signal?: AbortSignal;
  /** This request's own time limit in milliseconds, under the client's (a caller's time budget). */
  timeoutMs?: number;
}

export interface GraphqlErrorItem {
  message: string;
  type?: string;
  path?: (string | number)[];
}

export interface GraphqlResult<T> {
  data: T;
  /** Errors GitHub returned beside partial data. */
  errors: GraphqlErrorItem[];
  rate: RateInfo | null;
  /** GitHub's `X-GitHub-SSO` on the answer: data of SAML-protected organizations was left out or refused. */
  sso?: { required: SsoRequirement | null; partial: string[] | null };
}

/** What one client has spent: the request budget model of the hub's decision index. */
export interface BudgetSnapshot {
  requests: number;
  graphqlPoints: number;
  cacheHits: number;
  /** Requests the budget refused (its cap was reached); the caller reports a partial answer. */
  refused: number;
  /** The configured ceiling of requests, or null for none. */
  maxRequests: number | null;
}

export interface GithubClient {
  /** The REST base, `https://api.github.com` or `https://<ghes>/api/v3` (NFR14). */
  readonly apiUrl: string;
  /** The web base for links, `https://github.com` or `https://<ghes>`. */
  readonly webUrl: string;
  /** One REST call. Throws `GithubError` on a status outside 2xx, 304 and `okStatuses`. */
  rest<T = unknown>(method: HttpMethod, path: string, opts?: RestOptions): Promise<GithubResponse<T>>;
  /** A GET followed through `Link: rel="next"`, within `maxPages` and `maxItems`. */
  paginate<T = unknown>(path: string, opts?: PaginateOptions): Promise<PageResult<T>>;
  /** One GraphQL query. Throws `GithubError` (kind `graphql`) when there is no data. */
  graphql<T = unknown>(
    query: string,
    variables?: Record<string, unknown>,
    opts?: GraphqlOptions,
  ): Promise<GraphqlResult<T>>;
  /** The last rate-limit state seen for a resource (`core` by default), or null before any call. */
  rate(resource?: string): RateInfo | null;
  budget(): BudgetSnapshot;
}

export interface GithubClientOptions {
  tokenProvider: TokenProvider;
  fetch?: FetchLike;
  /** Default `https://api.github.com`. A GHES host (`https://ghe.example.com`) is read as `.../api/v3` (NFR14). */
  apiUrl?: string;
  /** Default derived from `apiUrl`. */
  webUrl?: string;
  /** A ceiling of requests for this client's life (one answer, one job). */
  maxRequests?: number;
  /** Sent as `User-Agent` (default `githubai`); an empty string sends none (a browser sets its own). */
  userAgent?: string;
  /** Milliseconds to wait, for backoff; injected so tests do not sleep. */
  sleep?: (ms: number) => Promise<void>;
  /**
   * The ETag cache. Default: one of the client's own. Pass one cache to several clients (a client per request
   * in BYOT) to share it; entries are keyed by a SHA-256 digest of the token, so tokens never share an answer.
   */
  cache?: EtagCache;
  /** Per-request time limit in milliseconds (default 20 000; GitHub itself ends a GraphQL query at 10 s). */
  timeoutMs?: number;
  /** Retries after a secondary rate limit (default 2). */
  retries?: number;
  /** The longest `Retry-After` the client waits before retrying (default 5 s); a longer one is thrown. */
  maxRetryWaitS?: number;
  /** The clock in epoch milliseconds, for `retryAfterS` of a primary limit; injected for tests. */
  now?: () => number;
}

/** One cached GET answer: what a later 304 serves. Holds GitHub's answer in memory only, never a token. */
export interface CachedResponse {
  etag: string;
  status: number;
  data: unknown;
  headers: Record<string, string>;
}

/** The in-memory ETag cache (cache.ts `createEtagCache`): bounded, least recently used first out. */
export interface EtagCache {
  get(key: string): CachedResponse | undefined;
  set(key: string, value: CachedResponse): void;
  clear(): void;
  readonly size: number;
}

export type GithubErrorKind =
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "rate_limited"
  | "secondary_rate_limited"
  | "validation"
  | "conflict"
  | "server"
  | "network"
  | "graphql"
  | "budget"
  | "sso_required";

export interface GithubErrorInit {
  status: number;
  kind: GithubErrorKind;
  method: string;
  /** The request path without its query string; never a token. */
  path: string;
  message: string;
  retryAfterS?: number | null;
  rate?: RateInfo | null;
  documentationUrl?: string | null;
  graphqlErrors?: GraphqlErrorItem[];
  sso?: SsoRequirement | null;
}

/**
 * GitHub's `X-GitHub-SSO: required; url=…` answer: the token is not authorized for an organization that enforces SAML
 * single sign-on. `url` is GitHub's own link that authorizes it (kept only when it is on the GitHub web host the
 * client was given); `organization` the login the link names, when it names one.
 */
export interface SsoRequirement {
  url: string | null;
  organization: string | null;
}

/**
 * A GitHub call that failed. `status` is GitHub's HTTP status, 0 for a network failure or a refused budget.
 * The message is the client's own wording plus GitHub's `message` field; it never holds a token or a body.
 * errors.ts adds the constructors from a Response; this class is the shape every package matches on.
 */
export class GithubError extends Error {
  override readonly name = "GithubError";
  readonly status: number;
  readonly kind: GithubErrorKind;
  readonly method: string;
  readonly path: string;
  readonly retryAfterS: number | null;
  readonly rate: RateInfo | null;
  readonly documentationUrl: string | null;
  readonly graphqlErrors: GraphqlErrorItem[];
  /** With kind `sso_required`: where the token is authorized for the organization. */
  readonly sso: SsoRequirement | null;

  constructor(init: GithubErrorInit) {
    super(init.message);
    this.status = init.status;
    this.kind = init.kind;
    this.method = init.method;
    this.path = init.path;
    this.retryAfterS = init.retryAfterS ?? null;
    this.rate = init.rate ?? null;
    this.documentationUrl = init.documentationUrl ?? null;
    this.graphqlErrors = init.graphqlErrors ?? [];
    this.sso = init.sso ?? null;
  }

  get rateLimited(): boolean {
    return this.kind === "rate_limited" || this.kind === "secondary_rate_limited";
  }

  /** The token may not do this (403 that is not a rate limit, or 404 GitHub uses to hide a private resource). */
  get permission(): boolean {
    return this.kind === "forbidden";
  }

  get notFound(): boolean {
    return this.kind === "not_found";
  }
}

/** `instanceof` across bundle copies: matches by name and shape. */
export function isGithubError(value: unknown): value is GithubError {
  return (
    value instanceof GithubError ||
    (value instanceof Error &&
      value.name === "GithubError" &&
      typeof (value as { status?: unknown }).status === "number" &&
      typeof (value as { kind?: unknown }).kind === "string")
  );
}
