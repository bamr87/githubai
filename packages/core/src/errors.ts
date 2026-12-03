/**
 * Every refusal the core answers, as one `ErrorBody` (packages/CONTRACTS.md): the core's own message, never GitHub's
 * text and never a credential, the status of its code, and for a 409 what moved.
 *
 * `GithubError` mapping ported from hub tools/console/app.py `_gh_errors` :1249-1259 (a GitHub 4xx passes through as
 * its status, anything else is a 502; a `ValueError` is a 400), with the core's own wording per kind so no GitHub
 * message (which could quote a request) reaches a page.
 */
import {
  type ErrorBody,
  type ErrorCode,
  type Moved,
  PlanRefusalError,
  REFUSAL_STATUS,
  ValidationError,
} from "@bamr87/githubai-engine";
import { type GithubError, isGithubError } from "@bamr87/githubai-github";
import { HTTPException } from "hono/http-exception";
import { ZodError } from "zod";

export interface ErrorExtra {
  moved?: Moved[];
  retry_after_s?: number;
  github?: { status: number; kind: string; documentation_url?: string | null };
  /** With `sso_required`: GitHub's own link that authorizes the token, and the organization it names. */
  sso?: { url: string | null; organization: string | null };
}

/** A refusal the core chose: thrown by middleware and routes, answered by `app.onError`. */
export class CoreError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly extra: ErrorExtra;

  constructor(code: ErrorCode, message: string, extra: ErrorExtra = {}, status: number = REFUSAL_STATUS[code]) {
    super(message);
    this.name = "CoreError";
    this.code = code;
    this.status = status;
    this.extra = extra;
  }
}

/** The body of a refusal. */
export function errorBody(code: ErrorCode, message: string, status?: number, extra: ErrorExtra = {}): ErrorBody {
  const error: ErrorBody["error"] = { code, message, status: status ?? REFUSAL_STATUS[code] };
  if (extra.moved) error.moved = extra.moved;
  if (extra.retry_after_s !== undefined) error.retry_after_s = Math.max(0, Math.ceil(extra.retry_after_s));
  if (extra.github) error.github = extra.github;
  if (extra.sso) error.sso = extra.sso;
  return { error };
}

const GITHUB_REFUSALS: Record<GithubError["kind"], { code: ErrorCode; status: number; text: string }> = {
  unauthorized: { code: "unauthorized", status: 401, text: "GitHub refused the token: sign in again or use another" },
  forbidden: { code: "forbidden", status: 403, text: "GitHub refused this request for the signed-in account" },
  not_found: { code: "not_found", status: 404, text: "GitHub has no such resource, or hides it from this account" },
  rate_limited: { code: "rate_limited", status: 429, text: "GitHub's rate limit for this account is spent" },
  secondary_rate_limited: { code: "rate_limited", status: 429, text: "GitHub's secondary rate limit was hit" },
  validation: { code: "bad_request", status: 400, text: "GitHub refused the request as invalid" },
  conflict: { code: "conflict", status: 409, text: "GitHub reports a conflict" },
  server: { code: "github_error", status: 502, text: "GitHub failed to answer" },
  network: { code: "github_error", status: 502, text: "GitHub is not reachable from this core" },
  graphql: { code: "github_error", status: 502, text: "GitHub's GraphQL answer carried errors" },
  budget: { code: "unavailable", status: 503, text: "this request's GitHub budget is spent; try again" },
  sso_required: {
    code: "sso_required",
    status: 403,
    text: "GitHub needs this token authorized for the organization's SAML single sign-on before it answers",
  },
};

/** The core's refusal for a GitHub failure: its kind and status, the request named, GitHub's text left out. */
export function githubRefusal(error: GithubError): CoreError {
  const r = GITHUB_REFUSALS[error.kind] ?? GITHUB_REFUSALS.server;
  const where = error.method && error.path ? ` (${error.status || "no answer"} on ${error.method} ${error.path})` : "";
  const extra: ErrorExtra = {
    github: { status: error.status, kind: error.kind, documentation_url: error.documentationUrl },
  };
  if (r.code === "rate_limited") extra.retry_after_s = error.retryAfterS ?? 60;
  if (r.code === "sso_required")
    extra.sso = { url: error.sso?.url ?? null, organization: error.sso?.organization ?? null };
  const org = extra.sso?.organization;
  const text = org ? `GitHub needs this token authorized for ${org}'s SAML single sign-on before it answers` : r.text;
  return new CoreError(r.code, `${text}${where}`, extra, r.status);
}

const HTTP_CODES: Record<number, ErrorCode> = {
  400: "bad_request",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  409: "conflict",
  410: "gone",
  421: "misdirected",
  429: "rate_limited",
  503: "unavailable",
};

const HTTP_TEXT: Record<number, string> = {
  413: "the request body is too large",
  415: "send the request body as application/json",
};

/** A validation failure's summary: where, and zod's own message (which never echoes the value). */
export function zodSummary(error: ZodError): string {
  return error.issues
    .slice(0, 3)
    .map((i) => `${i.path.map(String).join(".") || "body"}: ${i.message}`)
    .join("; ");
}

/** Any thrown value as the core's refusal; null for an unexpected error (the caller answers 500 and logs it). */
export function refusalOf(error: unknown): CoreError | null {
  if (error instanceof CoreError) return error;
  if (error instanceof PlanRefusalError) {
    const r = error.refusal;
    const extra: ErrorExtra = {};
    if (r.moved) extra.moved = r.moved;
    if (r.retry_after_s !== undefined) extra.retry_after_s = r.retry_after_s;
    return new CoreError(r.code, r.message, extra, r.status);
  }
  if (isGithubError(error)) return githubRefusal(error);
  if (error instanceof ValidationError) return new CoreError("bad_request", error.message);
  if (error instanceof ZodError) return new CoreError("bad_request", zodSummary(error));
  if (error instanceof HTTPException) {
    const status = error.status;
    const code = HTTP_CODES[status] ?? (status >= 500 ? "internal" : "bad_request");
    return new CoreError(code, HTTP_TEXT[status] ?? `the request was refused (${status})`, {}, status);
  }
  return null;
}
