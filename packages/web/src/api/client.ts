// The one path from a page to the core: typed calls for every /api/v1 route, an ApiError a page can read the same
// way whoever answered, and the transport the entry chose (api/transport.ts). Ported from the hub's
// tools/console/web/src/api/client.ts and errors.ts; the documents are the engine's (packages/engine/src/schemas.ts).
//
// Each answer is checked against its zod schema. A document off the contract is reported with console.warn and
// shown as it came, so a field the core added never blanks a page while the drift is still visible.
//
// `hc<AppType>` (hono/client) is the typed client for the routes the core registers by chaining; /health goes
// through it now. The /api/v1 calls are typed by the engine's documents, so they compile against the contract
// whichever way the core registers its routes.
import {
  type AuditList,
  AuditListSchema,
  type ErrorBody,
  ErrorBodySchema,
  type ErrorCode,
  type Health,
  HealthSchema,
  type IssueList,
  IssueListSchema,
  type Moved,
  type PlanApplyRequest,
  type PlanApplyResult,
  PlanApplyResultSchema,
  type PlanCreateRequest,
  type PlanList,
  PlanListSchema,
  type PlanView,
  PlanViewSchema,
  type PrQueue,
  PrQueueSchema,
  type PullList,
  PullListSchema,
  type RepoDetail,
  RepoDetailSchema,
  type RepoList,
  RepoListSchema,
  type RunJobList,
  RunJobListSchema,
  type RunList,
  RunListSchema,
  type Session,
  SessionSchema,
  type WorkflowList,
  WorkflowListSchema,
  type WorkspaceList,
  WorkspaceListSchema,
} from "@bamr87/githubai-engine";
import { hc } from "hono/client";
import { httpTransport, type Transport } from "./transport";
import type { AppType } from "./types";

/** GitHub's link that authorizes the token for an organization's SAML single sign-on (`sso_required`). */
export interface SsoLink {
  url: string | null;
  organization: string | null;
}

/** The one error every call throws: the HTTP status, the core's code, for a 409 what moved, and for SSO the link. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode | null;
  readonly moved: Moved[];
  readonly retryAfterS: number | null;
  readonly sso: SsoLink | null;

  constructor(
    status: number,
    message: string,
    more: { code?: ErrorCode | null; moved?: Moved[]; retryAfterS?: number | null; sso?: SsoLink | null } = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = more.code ?? null;
    this.moved = more.moved ?? [];
    this.retryAfterS = more.retryAfterS ?? null;
    this.sso = more.sso ?? null;
  }
}

export const isApiError = (e: unknown): e is ApiError => e instanceof ApiError;

/** An error answer as an ApiError: the core's ErrorBody when it sent one, the status line otherwise. */
export function errorFrom(status: number, data: unknown, statusText = ""): ApiError {
  const parsed = ErrorBodySchema.safeParse(data);
  if (parsed.success) {
    const e: ErrorBody["error"] = parsed.data.error;
    return new ApiError(status, e.message || `${status} ${statusText}`.trim(), {
      code: e.code,
      moved: e.moved ?? [],
      retryAfterS: e.retry_after_s ?? null,
      sso: e.sso ?? null,
    });
  }
  const loose = (data as { error?: { message?: unknown } } | null)?.error?.message;
  return new ApiError(
    status,
    typeof loose === "string" && loose ? loose : `${status} ${statusText}`.trim() || "request failed",
  );
}

let transport: Transport | null = null;

/** The transport the entry chose; a same-origin tab when none was set. */
export function getTransport(): Transport {
  transport ??= httpTransport();
  return transport;
}

export function setTransport(next: Transport | null): void {
  transport = next;
}

/** What the client needs of a zod schema (the engine owns zod; the web package does not import it). */
interface Schema {
  safeParse(
    data: unknown,
  ):
    | { success: true; data: unknown }
    | { success: false; error: { issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }> } };
}

function checked<T>(schema: Schema | undefined, data: unknown, route: string): T {
  if (!schema) return data as T;
  const r = schema.safeParse(data);
  if (r.success) return r.data as T;
  const where = r.error.issues
    .slice(0, 3)
    .map((i) => `${i.path.map(String).join(".") || "(root)"}: ${i.message}`)
    .join("; ");
  console.warn(`githubai: ${route} answered off the contract (${where})`);
  return data as T;
}

async function request<T>(method: "GET" | "POST", path: string, body?: unknown, schema?: Schema): Promise<T> {
  let res: Response;
  try {
    res = await getTransport().fetch(path, {
      method,
      headers: { Accept: "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch (e) {
    throw new ApiError(0, `Cannot reach the githubai core (${(e as Error).message || "no answer"}). Is it running?`);
  }
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) throw errorFrom(res.status, data, res.statusText);
  return checked<T>(schema, data, `${method} ${path.split("?")[0]}`);
}

const enc = encodeURIComponent;
const qs = (params: Record<string, string | number | null | undefined>): string => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

/** `/api/v1/repos/{owner}/{repo}` for an owner/name. */
export function repoPath(nwo: string): string {
  const [owner = "", name = ""] = nwo.split("/");
  return `/api/v1/repos/${enc(owner)}/${enc(name)}`;
}

/** The typed hono client over the chosen transport (routes the core registers by chaining). */
export function rpc() {
  const origin = "http://githubai.invalid";
  return hc<AppType>(origin, {
    fetch: (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      return getTransport().fetch(`${url.pathname}${url.search}`, init);
    },
  });
}

export const api = {
  async health(): Promise<Health> {
    const res = await rpc().health.$get();
    const data: unknown = await res.json();
    if (!res.ok) throw errorFrom(res.status, data);
    return checked<Health>(HealthSchema, data, "GET /health");
  },
  session: () => request<Session>("GET", "/api/v1/session", undefined, SessionSchema),
  workspaces: () => request<WorkspaceList>("GET", "/api/v1/workspaces", undefined, WorkspaceListSchema),
  repos: (workspace: string) =>
    request<RepoList>("GET", `/api/v1/repos${qs({ workspace })}`, undefined, RepoListSchema),
  repo: (nwo: string) => request<RepoDetail>("GET", repoPath(nwo), undefined, RepoDetailSchema),
  issues: (nwo: string) => request<IssueList>("GET", `${repoPath(nwo)}/issues`, undefined, IssueListSchema),
  pulls: (nwo: string) => request<PullList>("GET", `${repoPath(nwo)}/pulls`, undefined, PullListSchema),
  runs: (nwo: string) => request<RunList>("GET", `${repoPath(nwo)}/runs`, undefined, RunListSchema),
  runJobs: (nwo: string, runId: number) =>
    request<RunJobList>("GET", `${repoPath(nwo)}/runs/${enc(String(runId))}/jobs`, undefined, RunJobListSchema),
  workflows: (nwo: string) => request<WorkflowList>("GET", `${repoPath(nwo)}/workflows`, undefined, WorkflowListSchema),
  prs: (workspace: string) => request<PrQueue>("GET", `/api/v1/prs${qs({ workspace })}`, undefined, PrQueueSchema),
  plans: (workspace?: string | null) =>
    request<PlanList>("GET", `/api/v1/plans${qs({ workspace })}`, undefined, PlanListSchema),
  plan: (planId: string) => request<PlanView>("GET", `/api/v1/plans/${enc(planId)}`, undefined, PlanViewSchema),
  createPlan: (body: PlanCreateRequest) => request<PlanView>("POST", "/api/v1/plans", body, PlanViewSchema),
  /** The body is the confirm the person gave (components/ConfirmPlan.tsx is the only caller). */
  applyPlan: (planId: string, body: PlanApplyRequest) =>
    request<PlanApplyResult>("POST", `/api/v1/plans/${enc(planId)}/apply`, body, PlanApplyResultSchema),
  audit: (workspace?: string | null) =>
    request<AuditList>("GET", `/api/v1/audit${qs({ workspace })}`, undefined, AuditListSchema),
};
