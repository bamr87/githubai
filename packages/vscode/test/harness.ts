/**
 * The extension under test: activated against the `vscode` mock, its core acting on the demo recordings for any
 * token (no network), every request the bridge hands the core recorded, and a helper that sends a message as the
 * webview would and waits for its answer. Tokens are fakes.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEMO, demoRecordings, type FixtureClient, fixtureClient } from "@bamr87/githubai-github";
import { vi } from "vitest";
import type * as vscode from "vscode";
import { activateWith, type GithubaiApi } from "../src/extension";
import { type MockPanel, mock, Uri } from "./vscode.mock";

/** The editor's GitHub session token (fake, OAuth-shaped). */
export const SESSION_TOKEN = "gho_test_EditorSession0123456789abcdefABC";

export interface Seen {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | null;
}

export interface Harness {
  api: GithubaiApi;
  panel: MockPanel;
  dataDir: string;
  /** Every request the bridge handed the core. */
  seen: Seen[];
  /** Every fixture client the core made, by token ("" for none). */
  clients: Map<string, FixtureClient[]>;
  /** Send as the webview and wait for the answer with this id. */
  ask(message: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** The GitHub writes the core sent (not GraphQL). */
  writes(): { method: string; path: string; bearerSha256: string | null }[];
  cleanup(): void;
}

export async function startExtension(opts: { session?: boolean; route?: string } = {}): Promise<Harness> {
  mock.reset();
  if (opts.session !== false) {
    mock.session = {
      id: "s1",
      accessToken: SESSION_TOKEN,
      account: { id: "1", label: "octo-demo" },
      scopes: ["repo", "read:org"],
    };
  }
  const dataDir = mkdtempSync(join(tmpdir(), "githubai-vscode-"));
  const extDir = mkdtempSync(join(tmpdir(), "githubai-ext-"));
  const context = {
    subscriptions: [] as { dispose(): unknown }[],
    extensionUri: Uri.file(extDir),
    globalStorageUri: Uri.file(dataDir),
    extension: { packageJSON: { version: "0.8.0-test" } },
  };
  const recordings = demoRecordings();
  const clients = new Map<string, FixtureClient[]>();
  const api = activateWith(context as unknown as vscode.ExtensionContext, {
    github: (token) => {
      const c = fixtureClient(recordings, {
        apiUrl: DEMO.apiUrl,
        webUrl: DEMO.webUrl,
        tokenProvider: async () => token,
      });
      clients.set(token ?? "", [...(clients.get(token ?? "") ?? []), c]);
      return c;
    },
  });
  const host = await api.host();
  const seen: Seen[] = [];
  const inner = host.fetch;
  host.fetch = async (request) => {
    seen.push({
      method: request.method,
      url: request.url,
      headers: Object.fromEntries(request.headers),
      body: request.method === "GET" ? null : await request.clone().text(),
    });
    return inner(request);
  };
  await mock.commands.get("githubai.open")?.(opts.route);
  const panel = mock.panels[0];
  if (!panel) throw new Error("githubai.open made no panel");

  const ask = async (message: Record<string, unknown>) => {
    panel.send(message);
    let found: Record<string, unknown> | undefined;
    await vi.waitFor(
      () => {
        found = panel.posted.find(
          (m) =>
            !!m &&
            typeof m === "object" &&
            (m as { id?: unknown }).id === message.id &&
            String((m as { type?: unknown }).type).startsWith("githubai."),
        ) as Record<string, unknown> | undefined;
        if (!found) throw new Error(`no answer to ${String(message.id)}`);
      },
      { timeout: 5_000, interval: 2 },
    );
    return found as Record<string, unknown>;
  };

  return {
    api,
    panel,
    dataDir,
    seen,
    clients,
    ask,
    writes: () =>
      [...clients.values()]
        .flat()
        .flatMap((c) => c.calls)
        .filter((c) => c.method !== "GET" && c.path !== "/graphql")
        .map((c) => ({ method: c.method, path: c.path, bearerSha256: c.bearerSha256 })),
    cleanup() {
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(extDir, { recursive: true, force: true });
    },
  };
}

/** A `githubai.request` message, as web/src/api/transport.ts posts it. */
let next = 0;
export function request(method: string, path: string, body?: unknown, headers?: Record<string, string>) {
  return {
    type: "githubai.request",
    id: `r${++next}`,
    method,
    path,
    ...(headers ? { headers } : {}),
    ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  };
}

export function json(reply: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(String(reply.body));
}
