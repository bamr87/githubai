/**
 * The webview's only way out (constitution I2, I4; FR40; plan P0 acceptance 9): `githubai.request` messages from
 * the panel become requests to the core running in this extension host, and their answers go back as
 * `githubai.response` messages. The webview has no network (its CSP is `connect-src 'none'`) and never sees the
 * GitHub token: the core reads it from VS Code's session, and no message in either direction carries it.
 *
 * The webview is UI, never the gate:
 *
 * - **Paths and methods.** GET any path under /api/v1/ and POST only the two write routes (make a plan, apply a
 *   plan). The path must be sent as written: no `%`, no `.`, `..` or empty segment, no backslash, white space or
 *   fragment. Anything else is refused with the core's own 403 body, and nothing reaches the core.
 * - **Headers.** Only Content-Type, Accept and If-None-Match pass; the bridge sets `x-githubai-via: vscode` itself.
 *   No Authorization, key, cookie or Origin a webview names is forwarded; on the way back only Content-Type, ETag,
 *   Retry-After and Cache-Control.
 * - **The confirm is the host's.** Any `confirm` in a webview's POST body is removed. An apply is shown to the
 *   person in a native modal first (`window.showWarningMessage(…, { modal: true })`, which no script in the
 *   webview can click), with the plan the core itself describes; only on their yes does the bridge set
 *   `confirm: true`. The core then reads GitHub again and refuses with 409 if anything moved.
 *
 * Pure: no `vscode` and no `node:` import, so test/bridge.test.ts drives every gate with fakes (and through the
 * extension with a `vscode` mock). Patterns from the bamr87 hub's projects/zer0-cms/src/core/studio/bridge.ts
 * (`apiUrl`, `forwarded`, `sendToPlatform`, `StudioBridge`) and its webview transport.
 */
import { errorBody, type Logger } from "@bamr87/githubai-core";
import {
  API_HEADERS,
  type BridgeOutbound,
  BridgePlatformRequestSchema,
  type BridgeRequest,
  BridgeRequestSchema,
  type ErrorCode,
  type PlanView,
  PlanViewSchema,
} from "@bamr87/githubai-engine";

/** The core answers this host name only (its Host allowlist); no socket exists. */
export const BRIDGE_HOST = "githubai.vscode";
export const BRIDGE_ORIGIN = `http://${BRIDGE_HOST}`;

const API_PREFIX = "/api/v1/";
/** The writes a webview may ask for. Everything else it may only read. */
const PLAN_CREATE = /^\/api\/v1\/plans$/;
const PLAN_APPLY = /^\/api\/v1\/plans\/([A-Za-z0-9_-]{1,64})\/apply$/;
const REQUEST_HEADERS: readonly string[] = ["content-type", "accept", "if-none-match"];
const RESPONSE_HEADERS: readonly string[] = ["content-type", "etag", "retry-after", "cache-control"];
export const MAX_BODY = 256 * 1024;
const MAX_PATH = 2048;
const MAX_HEADER = 1024;
const MAX_COPY = 100_000;
/** The feedback widget's issue form: always this repository, on github.com. */
export const FEEDBACK_ISSUES = "https://github.com/bamr87/githubai/issues/new";
const FEEDBACK_URL_BUDGET = 8000;

export interface BridgeDeps {
  /** The in-process core (`app.fetch`). */
  fetch(request: Request): Promise<Response>;
  /** Posts a message into the webview. */
  post(message: BridgeOutbound): unknown;
  /** Asks the person in a native modal; true only for their explicit yes. */
  confirm(message: string, detail: string): Promise<boolean>;
  /** Opens an http(s) URL outside the editor; false when refused. */
  openExternal(url: string): Promise<boolean>;
  /** Writes the clipboard; false when refused. */
  copy(text: string): Promise<boolean>;
  log?: Logger;
}

/** One answer to the webview, before it is posted. */
export interface Reply {
  status: number;
  headers: Record<string, string>;
  body: string;
}

function refusal(code: ErrorCode, message: string, status: number): Reply {
  return {
    status,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(errorBody(code, message, status)),
  };
}

/**
 * Why `method path` may not be sent, or null. The query may encode anything; the path part must be exactly what
 * the core routes.
 */
export function pathRefusal(method: string, path: string): string | null {
  if (path.length > MAX_PATH || !path.startsWith(API_PREFIX) || /[\\#\s]/.test(path)) {
    return `the editor bridge sends only paths under ${API_PREFIX}`;
  }
  const pathname = path.split("?", 1)[0] ?? "";
  const segments = pathname.slice(API_PREFIX.length).split("/");
  const odd = segments.some((s) => s === "." || s === ".." || s === "");
  if (pathname.includes("%") || odd) return "the editor bridge sends a path only as the core routes it";
  if (method === "GET") return null;
  if (method === "POST" && (PLAN_CREATE.test(pathname) || PLAN_APPLY.test(pathname))) return null;
  return `the editor bridge does not send ${method} ${pathname}: a webview writes only by making and applying plans`;
}

/** The request headers that pass: the allowlist, short visible text only. */
export function forwardedHeaders(asked: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(asked ?? {})) {
    const lower = name.toLowerCase();
    if (!REQUEST_HEADERS.includes(lower)) continue;
    if (typeof value !== "string" || value.length > MAX_HEADER || !/^[\x20-\x7e]*$/.test(value)) continue;
    out[lower] = value;
  }
  return out;
}

/** A POST body with any `confirm` removed, or null when it is not a JSON object. */
export function withoutConfirm(body: string | undefined): Record<string, unknown> | null {
  if (body === undefined || body.trim() === "") return {};
  try {
    const parsed: unknown = JSON.parse(body);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const { confirm: _dropped, ...rest } = parsed as Record<string, unknown>;
    return rest;
  } catch {
    return null;
  }
}

/** What the modal says: the plan as the core describes it (its own words, the targets' ids), never page text. */
export function applyQuestion(plan: PlanView): { message: string; detail: string } {
  const repos = [...new Set(plan.items.map((i) => i.target.repo))];
  const skip = plan.counts.skip ? `, ${plan.counts.skip} skipped` : "";
  const ops = `${plan.counts.do} operation${plan.counts.do === 1 ? "" : "s"}${skip}`;
  return {
    message: `Apply to GitHub: ${plan.title}?`,
    detail: [
      plan.description,
      `${ops} on ${repos.join(", ")} in ${plan.workspace}, as ${plan.created_by}.`,
      `Plan ${plan.plan_id}, expires ${plan.expires_at}. GitHub is read again first, and nothing is written if anything moved since the preview. Each operation is recorded in the audit log.`,
    ].join("\n\n"),
  };
}

function responseHeaders(res: Response): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of RESPONSE_HEADERS) {
    const value = res.headers.get(name);
    if (value !== null) out[name] = value;
  }
  return out;
}

async function toReply(res: Response): Promise<Reply> {
  return { status: res.status, headers: responseHeaders(res), body: await res.text() };
}

/**
 * One request through every gate, to the core, and its answer; or refused the way the core refuses. Never throws,
 * and no reply carries a credential (the core's answers never hold one, and nothing here adds one).
 */
export async function relay(deps: BridgeDeps, request: BridgeRequest): Promise<Reply> {
  const method = request.method;
  const why = pathRefusal(method, request.path);
  if (why) return refusal("forbidden", why, 403);
  if (request.body !== undefined && method === "GET") return refusal("bad_request", "a GET carries no body", 400);
  if (request.body !== undefined && request.body.length > MAX_BODY) {
    return refusal("bad_request", "the request body is too large", 413);
  }
  const headers: Record<string, string> = { ...forwardedHeaders(request.headers), [API_HEADERS.via]: "vscode" };
  let body: string | undefined;
  if (method === "POST") {
    const fields = withoutConfirm(request.body);
    if (fields === null) return refusal("bad_request", "a write's body is a JSON object", 400);
    const apply = PLAN_APPLY.exec(request.path.split("?", 1)[0] ?? "");
    if (apply) {
      const planId = apply[1] as string;
      const read = await deps.fetch(
        new Request(`${BRIDGE_ORIGIN}${API_PREFIX}plans/${planId}`, {
          headers: { accept: "application/json", [API_HEADERS.via]: "vscode" },
        }),
      );
      if (!read.ok) return toReply(read);
      const plan = PlanViewSchema.safeParse(await read.json());
      if (!plan.success) return refusal("internal", "the core's plan could not be read", 500);
      const { message, detail } = applyQuestion(plan.data);
      if (!(await deps.confirm(message, detail))) {
        deps.log?.info("an apply was not confirmed in VS Code", { plan_id: planId });
        return refusal(
          "confirm_required",
          "Not applied: the plan was not confirmed in VS Code, and nothing was written to GitHub.",
          400,
        );
      }
      // The person's yes, given in the native modal: the only place this flag is set.
      fields.confirm = true;
    }
    body = JSON.stringify(fields);
    headers["content-type"] = "application/json";
  }
  const res = await deps.fetch(
    new Request(`${BRIDGE_ORIGIN}${request.path}`, { method, headers, ...(body !== undefined ? { body } : {}) }),
  );
  return toReply(res);
}

/** The issue form the feedback widget asked for, trimmed to fit a URL, on this repository only. */
export function feedbackUrl(issue: unknown): string | null {
  if (!issue || typeof issue !== "object") return null;
  const i = issue as { title?: unknown; body?: unknown; labels?: unknown };
  if (typeof i.title !== "string" || !i.title.trim()) return null;
  const params = new URLSearchParams({ title: i.title.slice(0, 256) });
  const labels = Array.isArray(i.labels)
    ? i.labels.filter((l): l is string => typeof l === "string" && /^[\w .:/-]{1,50}$/.test(l)).slice(0, 10)
    : [];
  if (labels.length) params.set("labels", labels.join(","));
  let body = typeof i.body === "string" ? i.body : "";
  const url = (b: string) => {
    const p = new URLSearchParams(params);
    if (b) p.set("body", b);
    return `${FEEDBACK_ISSUES}?${p.toString()}`;
  };
  while (body && url(body).length > FEEDBACK_URL_BUDGET) body = body.slice(0, Math.floor(body.length * 0.8));
  return url(body);
}

/** Only web links leave the editor: never javascript:, data:, file: or a command URI. */
export function isWebUrl(url: unknown): url is string {
  if (typeof url !== "string" || url.length > MAX_PATH * 4) return false;
  try {
    const u = new URL(url);
    return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password;
  } catch {
    return false;
  }
}

/** The host side of one webview: hand it every message the panel receives. */
export class Bridge {
  constructor(private readonly deps: BridgeDeps) {}

  /** One message from the webview. Anything it does not recognise is dropped. */
  async receive(message: unknown): Promise<void> {
    if (!message || typeof message !== "object") return;
    const type = (message as { type?: unknown }).type;
    if (type === "githubai.request") return this.request(message);
    if (type === "githubai.platform") return this.platform(message);
    if (type === "fleet-feedback:file") {
      const url = feedbackUrl((message as { issue?: unknown }).issue);
      if (url) await this.deps.openExternal(url).catch(() => false);
    }
    return undefined;
  }

  /** Tell the webview something happened outside a request. */
  event(event: "refresh" | "session-changed"): void {
    this.deps.post({ type: "githubai.event", event });
  }

  private async request(message: object): Promise<void> {
    const parsed = BridgeRequestSchema.safeParse(message);
    if (!parsed.success) {
      const id = (message as { id?: unknown }).id;
      if (typeof id === "string" && id.length > 0 && id.length <= 64) {
        const r = refusal("bad_request", "the editor bridge carries GET and POST of a path and a text body", 400);
        this.deps.post({ type: "githubai.response", id, ...r });
      }
      return;
    }
    let reply: Reply;
    try {
      reply = await relay(this.deps, parsed.data);
    } catch (error) {
      this.deps.log?.error("the bridge failed a request", { error: error instanceof Error ? error.name : "error" });
      reply = refusal("internal", "the extension failed to answer; see the githubai output channel", 500);
    }
    this.deps.post({ type: "githubai.response", id: parsed.data.id, ...reply });
  }

  private async platform(message: object): Promise<void> {
    const parsed = BridgePlatformRequestSchema.safeParse(message);
    if (!parsed.success) return;
    const { id, op, url, text } = parsed.data;
    let ok = false;
    let error: string | undefined;
    if (op === "openExternal") {
      if (isWebUrl(url)) ok = await this.deps.openExternal(url).catch(() => false);
      else error = "only http and https links open outside the editor";
    } else if (typeof text === "string" && text.length <= MAX_COPY) {
      ok = await this.deps.copy(text).catch(() => false);
    } else {
      error = "nothing to copy, or too much";
    }
    this.deps.post({ type: "githubai.platform.result", id, ok, ...(error ? { error } : {}) });
  }
}
