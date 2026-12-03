/** A fake `fetch` for the client tests: records each request (never kept beyond the test) and answers from a handler. */
import type { FetchLike } from "../src/types";

export const TOKEN = "ghp_test_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
export const OTHER_TOKEN = "github_pat_test_yyyyyyyyyyyyyyyyyyyyyyyy";

export interface Seen {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | null;
}

export type Handler = (req: Seen, n: number) => Response | Promise<Response>;

export function fakeFetch(handler: Handler): { fetch: FetchLike; seen: Seen[] } {
  const seen: Seen[] = [];
  const fetch: FetchLike = async (input, init) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    const req: Seen = {
      method: init?.method ?? "GET",
      url: String(input),
      headers,
      body: typeof init?.body === "string" ? init.body : null,
    };
    seen.push(req);
    return handler(req, seen.length);
  };
  return { fetch, seen };
}

export function json(status: number, body?: unknown, headers: Record<string, string> = {}): Response {
  const empty = body === undefined || status === 204 || status === 304;
  return new Response(empty ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

export const rateHeaders = (resource: string, remaining: number, limit = 5000, reset = 1_800_000_000) => ({
  "x-ratelimit-limit": String(limit),
  "x-ratelimit-remaining": String(remaining),
  "x-ratelimit-used": String(limit - remaining),
  "x-ratelimit-reset": String(reset),
  "x-ratelimit-resource": resource,
});

export function recordingSleep(): { sleep: (ms: number) => Promise<void>; sleeps: number[] } {
  const sleeps: number[] = [];
  return {
    sleeps,
    sleep: async (ms: number) => {
      sleeps.push(ms);
    },
  };
}
