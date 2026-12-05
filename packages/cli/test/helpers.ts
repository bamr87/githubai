/**
 * Test hosts for the CLI: captured output, a stand-in web UI folder, the demo recordings behind a fake GitHub for
 * local and bring-your-own-token modes, and raw HTTP requests (fetch may not set Host). Tokens are fakes.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEMO, demoRecordings, type FixtureClient, fixtureClient } from "@bamr87/githubai-github";
import type { ServeIo } from "../src/serve";

export const TOKEN = "ghp_test_LocalOperator0123456789abcdef";
export const OTHER = "github_pat_test_SomeoneElse0123456789abcdef";
export const ACCESS = "access-test-0a1b2c3d4e5f60718293";

export function tempDir(prefix = "githubai-cli-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** A folder shaped like packages/web/dist/web. */
export function fakeWebRoot(): string {
  const root = tempDir("githubai-web-");
  mkdirSync(join(root, "assets"));
  writeFileSync(
    join(root, "index.html"),
    '<!doctype html><html lang="en"><head><title>githubai</title><script type="module" src="/assets/app-abc123.js"></script></head><body><div id="root"></div></body></html>',
  );
  writeFileSync(join(root, "assets", "app-abc123.js"), "console.log('githubai');\n");
  writeFileSync(join(root, "fleet-feedback.js"), "/* widget */\n");
  return root;
}

export interface Captured {
  io: ServeIo;
  out: string[];
  err: string[];
  /** Every fixture client made, by the token it acts with ("" for none). */
  clients: Map<string, FixtureClient[]>;
  text(): string;
}

/** Output captured; GitHub is the demo's recordings whatever the mode (no network). */
export function capture(env: Record<string, string | undefined> = {}, extra: Partial<ServeIo> = {}): Captured {
  const out: string[] = [];
  const err: string[] = [];
  const clients = new Map<string, FixtureClient[]>();
  const recordings = demoRecordings();
  const io: ServeIo = {
    env,
    stdout: (t) => void out.push(t),
    stderr: (t) => void err.push(t),
    github: (token) => {
      const client = fixtureClient(recordings, {
        apiUrl: DEMO.apiUrl,
        webUrl: DEMO.webUrl,
        tokenProvider: async () => token,
      });
      const key = token ?? "";
      clients.set(key, [...(clients.get(key) ?? []), client]);
      return client;
    },
    runGh: async () => ({ code: 1, stdout: "" }),
    interfaces: () => [],
    ...extra,
  };
  return { io, out, err, clients, text: () => [...out, ...err].join("") };
}

export interface RawResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  json(): unknown;
}

/** One HTTP request with exactly these headers (Host included). */
export function raw(
  port: number,
  path: string,
  opts: { method?: string; headers?: Record<string, string>; body?: string; host?: string } = {},
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path,
        method: opts.method ?? "GET",
        headers: { host: opts.host ?? `127.0.0.1:${port}`, ...(opts.headers ?? {}) },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const body = Buffer.concat(chunks).toString("utf8");
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) if (typeof v === "string") headers[k] = v;
          resolve({ status: res.statusCode ?? 0, headers, body, json: () => JSON.parse(body) });
        });
      },
    );
    req.on("error", reject);
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}
