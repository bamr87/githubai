/**
 * Turning GitHub's refusals into `GithubError`s: which kind a status is, how long to wait after a rate limit,
 * and the client's own wording, scrubbed so a message never carries a token.
 *
 * Ported from hub tools/console/github_link.py `GitHubError` and `api` (status → message),
 * tools/console/decision_index.py `gql` :268 (401 → auth; 403/429 with no quota left, a Retry-After or "rate limit"
 * → rate limited; 502/503/504 → upstream timeout) and web/src/api/errors.ts (one error type every backend throws).
 */
import { scrubTokens } from "./token";
import {
  GithubError,
  type GithubErrorKind,
  type GraphqlErrorItem,
  isGithubError,
  type RateInfo,
  type SsoRequirement,
} from "./types";

export { GithubError, isGithubError };

/** GitHub answers these when a query ran past its own time limit; a smaller page usually succeeds (NFR6). */
export const UPSTREAM_TIMEOUT_STATUSES: readonly number[] = [502, 503, 504];
/** What a primary-limit wait is assumed to be when GitHub names no reset, and a secondary one with no Retry-After. */
export const DEFAULT_RATE_WAIT_S = 60;
const MESSAGE_CHARS = 300;

/** GitHub's JSON error body: `{ message, documentation_url, errors?, status? }`. */
function bodyField(data: unknown, key: string): string | null {
  if (data && typeof data === "object" && key in data) {
    const value = (data as Record<string, unknown>)[key];
    return typeof value === "string" ? value : null;
  }
  return null;
}

/** GitHub's `message`, or the start of a non-JSON body, scrubbed and cut short. */
export function githubMessage(data: unknown): string {
  const raw = bodyField(data, "message") ?? (typeof data === "string" ? data : "");
  return clip(scrubTokens(raw.replace(/\s+/g, " ").trim()), 200);
}

function clip(text: string, max = MESSAGE_CHARS): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** What GitHub's `X-GitHub-SSO` header says: SAML single sign-on is required, or a list left organizations out. */
export interface SsoNotice {
  /** The token is not authorized for an organization that enforces SAML SSO (`required; url=…`). */
  required: SsoRequirement | null;
  /** A list left out the results of these organizations (`partial-results; organizations=…`; ids, maybe none). */
  partial: string[] | null;
}

/**
 * GitHub's `X-GitHub-SSO` header, read (GitHub's REST authentication docs): `required; url=<link>` when the token
 * must be authorized for an organization's SAML single sign-on, `partial-results; organizations=<id>,<id>` when a
 * list spanning several organizations left some out. The link is kept only when it is on `webUrl`'s origin (GitHub's
 * own web host), so nothing else is ever shown as a place to authorize a token. Null when the header is absent.
 */
export function ssoOf(headers: Record<string, string>, webUrl?: string | null): SsoNotice | null {
  const raw = headers["x-github-sso"];
  if (!raw) return null;
  const [head = "", ...params] = raw.split(";").map((p) => p.trim());
  const param = (key: string): string | null => {
    const hit = params.find((p) => p.toLowerCase().startsWith(`${key}=`));
    return hit === undefined ? null : hit.slice(key.length + 1).trim();
  };
  if (head.toLowerCase() === "required") return { required: ssoLink(param("url"), webUrl), partial: null };
  if (head.toLowerCase() === "partial-results") {
    const orgs = (param("organizations") ?? "")
      .split(",")
      .map((o) => o.trim())
      .filter((o) => /^[A-Za-z0-9_-]{1,64}$/.test(o));
    return { required: null, partial: orgs };
  }
  return null;
}

function ssoLink(url: string | null, webUrl?: string | null): SsoRequirement {
  if (!url || !webUrl) return { url: null, organization: null };
  try {
    const link = new URL(url);
    const web = new URL(webUrl);
    if (link.origin !== web.origin) return { url: null, organization: null };
    const org = /^\/orgs\/([A-Za-z0-9](?:[A-Za-z0-9_-]{0,38}))\/sso\/?$/.exec(link.pathname)?.[1] ?? null;
    return { url: link.toString(), organization: org };
  } catch {
    return { url: null, organization: null };
  }
}

/** The kind of a non-2xx answer (the hub's gql order: auth, rate limits, refusal, timeouts). */
export function kindOf(status: number, headers: Record<string, string>, message: string): GithubErrorKind {
  if (status === 401) return "unauthorized";
  // A 403 (or the 404 GitHub uses to hide the organization) whose X-GitHub-SSO says single sign-on is required.
  if ((status === 403 || status === 404) && /^\s*required\b/i.test(headers["x-github-sso"] ?? "")) {
    return "sso_required";
  }
  if (status === 403 || status === 429) {
    if (headers["x-ratelimit-remaining"] === "0") return "rate_limited";
    if (/secondary rate limit|abuse/i.test(message) || headers["retry-after"]) return "secondary_rate_limited";
    if (/rate limit/i.test(message)) return "rate_limited";
    return status === 429 ? "secondary_rate_limited" : "forbidden";
  }
  if (status === 404 || status === 410) return "not_found";
  if (status === 409) return "conflict";
  if (status === 451) return "forbidden";
  if (status >= 500) return "server";
  return "validation";
}

/**
 * Seconds until a retry may succeed: `Retry-After` (seconds or an HTTP date), else the primary limit's
 * `x-ratelimit-reset` when the quota is spent. `null` when GitHub said neither.
 */
export function retryAfterOf(headers: Record<string, string>, nowMs: number): number | null {
  const after = headers["retry-after"];
  if (after) {
    if (/^\d+$/.test(after.trim())) return Number(after.trim());
    const at = Date.parse(after);
    if (!Number.isNaN(at)) return Math.max(0, Math.ceil((at - nowMs) / 1000));
  }
  const reset = headers["x-ratelimit-reset"];
  if (headers["x-ratelimit-remaining"] === "0" && reset && /^\d+$/.test(reset)) {
    return Math.max(0, Number(reset) - Math.floor(nowMs / 1000));
  }
  return null;
}

export interface ResponseErrorInit {
  method: string;
  path: string;
  status: number;
  headers: Record<string, string>;
  data: unknown;
  rate: RateInfo | null;
  nowMs: number;
  /** The GitHub web base: an SSO authorization link is kept only on its origin. */
  webUrl?: string | null;
}

/** The error for a status outside 2xx and 304: GitHub's status and kind, the client's wording, no body kept. */
export function errorFromResponse(init: ResponseErrorInit): GithubError {
  const message = githubMessage(init.data);
  const kind = kindOf(init.status, init.headers, message);
  const limited = kind === "rate_limited" || kind === "secondary_rate_limited";
  let retryAfterS = limited ? retryAfterOf(init.headers, init.nowMs) : null;
  if (limited && retryAfterS === null) retryAfterS = DEFAULT_RATE_WAIT_S;
  const what = {
    unauthorized: "GitHub refused the token",
    forbidden: "GitHub refused the request",
    not_found: "GitHub has no such resource, or hides it from this token",
    rate_limited: "GitHub's rate limit is spent",
    secondary_rate_limited: "GitHub's secondary rate limit was hit",
    validation: "GitHub refused the request as invalid",
    conflict: "GitHub reports a conflict",
    server: "GitHub failed to answer",
    network: "GitHub is not reachable",
    graphql: "GitHub's GraphQL answer carried errors",
    budget: "the request budget is spent",
    sso_required: "GitHub requires this token to be authorized for the organization's SAML single sign-on",
  }[kind];
  return new GithubError({
    status: init.status,
    kind,
    method: init.method,
    path: init.path,
    message: clip(`${what} (${init.status} on ${init.method} ${init.path})${message ? `: ${message}` : ""}`),
    retryAfterS,
    rate: init.rate,
    documentationUrl: bodyField(init.data, "documentation_url"),
    sso: kind === "sso_required" ? (ssoOf(init.headers, init.webUrl)?.required ?? null) : null,
  });
}

/** No answer at all: DNS, TLS, a reset connection or the client's own time limit. `status` is 0. */
export function networkError(method: string, path: string, cause: unknown, timedOutMs?: number): GithubError {
  const why =
    timedOutMs !== undefined
      ? `no answer within ${timedOutMs < 1000 ? `${timedOutMs} ms` : `${Math.round(timedOutMs / 100) / 10} s`}`
      : cause instanceof Error
        ? cause.message || cause.name
        : String(cause);
  return new GithubError({
    status: 0,
    kind: "network",
    method,
    path,
    message: clip(`GitHub is not reachable (${method} ${path}): ${scrubTokens(why)}`),
  });
}

/** The client's request ceiling was reached; nothing was sent. `status` is 0. */
export function budgetError(method: string, path: string, maxRequests: number): GithubError {
  return new GithubError({
    status: 0,
    kind: "budget",
    method,
    path,
    message: `the budget of ${maxRequests} GitHub requests is spent; ${method} ${path} was not sent`,
  });
}

/** A GraphQL answer that is an error even though the HTTP status was 2xx. */
export function graphqlError(
  status: number,
  kind: GithubErrorKind,
  errors: GraphqlErrorItem[],
  rate: RateInfo | null,
  fallback: string,
  retryAfterS: number | null = null,
): GithubError {
  const texts = errors.map((e) => e.message || e.type || "error").join("; ");
  return new GithubError({
    status,
    kind,
    method: "POST",
    path: "/graphql",
    message: clip(`${fallback}${texts ? `: ${texts}` : ""}`),
    rate,
    retryAfterS,
    graphqlErrors: errors,
  });
}

/** GitHub's `errors` array, kept to its message, type and path; messages scrubbed and capped (hub gql). */
export function graphqlErrorsOf(value: unknown): GraphqlErrorItem[] {
  if (!Array.isArray(value)) return [];
  const out: GraphqlErrorItem[] = [];
  for (const e of value) {
    if (!e || typeof e !== "object") continue;
    const item = e as Record<string, unknown>;
    const entry: GraphqlErrorItem = {
      message: clip(scrubTokens(String(item.message ?? item.type ?? "error")), 200),
    };
    if (typeof item.type === "string") entry.type = item.type;
    if (Array.isArray(item.path)) {
      entry.path = item.path.filter((p): p is string | number => typeof p === "string" || typeof p === "number");
    }
    out.push(entry);
  }
  return out;
}

const TIMEOUT_TEXT_RX = /timed? ?out|something went wrong/i;

/**
 * GitHub ran out of time on its side (502, 503, 504, or a GraphQL "timed out" / "something went wrong" with no
 * data): asking again with a smaller page, or half the batch, usually succeeds (hub decision_index.py gql).
 */
export function isUpstreamTimeout(error: unknown): boolean {
  if (!isGithubError(error)) return false;
  if (error.kind === "server") return UPSTREAM_TIMEOUT_STATUSES.includes(error.status);
  if (error.kind === "graphql") {
    return error.graphqlErrors.some((e) => TIMEOUT_TEXT_RX.test(e.message)) || TIMEOUT_TEXT_RX.test(error.message);
  }
  return false;
}

/** Failures that stop a whole read rather than one page or batch (hub decision_index.py GLOBAL_FAILURES). */
export const GLOBAL_KINDS: readonly GithubErrorKind[] = [
  "unauthorized",
  "sso_required",
  "forbidden",
  "rate_limited",
  "secondary_rate_limited",
  "network",
  "budget",
];

export function isGlobalFailure(error: unknown): boolean {
  return isGithubError(error) && GLOBAL_KINDS.includes(error.kind);
}
