// A core that answers in memory, for page and component tests: a Transport whose routes are plain functions of the
// request, recording every call. No socket, no token.

import type { HostEvent, Transport } from "../api/transport";
import type { PlanView, Session } from "../api/types";

export interface Call {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
}

export type Answer = { status?: number; body: unknown } | unknown;
type Route = (call: Call) => Answer | Promise<Answer>;

const isAnswer = (a: unknown): a is { status?: number; body: unknown } =>
  typeof a === "object" && a !== null && "body" in a && Object.keys(a).every((k) => k === "status" || k === "body");

export function fakeCore(routes: Record<string, Route>): Transport & { calls: Call[] } {
  const calls: Call[] = [];
  return {
    kind: "http",
    via: "web",
    calls,
    async fetch(path, init = {}) {
      const headers: Record<string, string> = {};
      new Headers(init.headers).forEach((v, k) => {
        headers[k] = v;
      });
      const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
      const call: Call = { method: (init.method ?? "GET").toUpperCase(), path, headers, body };
      calls.push(call);
      const key = `${call.method} ${path.split("?")[0]}`;
      const route = routes[key];
      if (!route) {
        return new Response(JSON.stringify({ error: { code: "not_found", message: `no route ${key}`, status: 404 } }), {
          status: 404,
        });
      }
      const answer = await route(call);
      const { status, body: out } = isAnswer(answer)
        ? { status: answer.status ?? 200, body: answer.body }
        : { status: 200, body: answer };
      return new Response(JSON.stringify(out), { status, headers: { "Content-Type": "application/json" } });
    },
    onEvent: (_fn: (e: HostEvent) => void) => () => undefined,
  };
}

export const SESSION: Session = {
  connected: true,
  mode: "local",
  version: "0.8.0",
  login: "octo",
  name: "Octo Cat",
  avatar_url: null,
  token: { source: "GH_TOKEN", kind: "fine-grained", scopes: [] },
  rate: { resource: "core", limit: 5000, remaining: 4990, used: 10, reset: 1_900_000_000 },
  github: { api_url: "https://api.github.com", web_url: "https://github.com" },
  data_dir: null,
  capabilities: { apply: true, connect: false, native_confirm: false },
  error: null,
};

export function planView(more: Partial<PlanView> = {}): PlanView {
  return {
    schema: "githubai.plan/v1",
    plan_id: "p_1234abcd",
    action: "run.rerun_failed",
    title: "Re-run failed jobs",
    description: "Re-runs the failed jobs of 1 run. Jobs that passed are not run again.",
    workspace: "acme",
    created_by: "octo",
    created_at: "2026-12-02T10:00:00Z",
    expires_at: "2026-12-02T10:15:00Z",
    via: "key",
    state: "pending",
    items: [
      {
        key: "acme/web/runs/42",
        target: { repo: "acme/web", kind: "run", id: 42 },
        do: true,
        observed: { status: "completed", conclusion: "failure", run_attempt: 1 },
        description: "Re-run the failed jobs of run 42 (CI)",
        display: { title: "CI on main", url: "https://github.com/acme/web/actions/runs/42" },
      },
    ],
    counts: { do: 1, skip: 0 },
    params: {},
    texts_sha256: {},
    warnings: [],
    can_apply: { ok: true, why: "you can push to acme/web" },
    ...more,
  };
}
