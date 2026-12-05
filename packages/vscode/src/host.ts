/**
 * The core in the extension host (constitution I8, FR1, FR40; ADR 0007 decisions 2 and 5): the same `createApp`
 * every surface runs, called through `app.fetch` with no port, acting with the editor's own GitHub session.
 *
 * - **The token** is read from `vscode.authentication.getSession('github', ['repo', 'read:org'])` for each request,
 *   silently (a request never pops a sign-in); `githubai.signIn` asks with `createIfNone`. It stays in this
 *   process: the core never answers it, and the webview only exchanges messages with bridge.ts.
 * - **State** is the memory store, with the audit log appended as JSONL (0600) in the extension's global storage
 *   and read back at start, so the Audit page and the hourly cap survive a reload.
 * - **The log** goes to the "githubai" output channel, through the core's redactor.
 */
import { appendFile, chmod, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type CoreDeps,
  createApp,
  jsonlAuditSink,
  type Logger,
  memoryStore,
  parseAuditJsonl,
} from "@bamr87/githubai-core";
import { DEFAULT_POLICY } from "@bamr87/githubai-engine";
import { createEtagCache, createGithubClient, type GithubClient } from "@bamr87/githubai-github";
import * as vscode from "vscode";
import { BRIDGE_HOST } from "./bridge";

/** The scopes the editor's session is asked for (NFR20: `workflow` and `project` only when a feature needs them). */
export const GITHUB_SCOPES: readonly string[] = ["repo", "read:org"];
export const AUDIT_FILE = "audit.jsonl";

export interface HostOverrides {
  /** Replaces the GitHub client per token (tests: the demo recordings). */
  github?: (token: string | null) => GithubClient;
  now?: () => Date;
}

export interface ExtensionHost {
  /** The in-process core. */
  fetch(request: Request): Promise<Response>;
  log: Logger;
  /** Whether the editor has a GitHub session with the scopes, asked silently. */
  hasSession(): Promise<boolean>;
  /** Ask the person to sign in to GitHub (VS Code's own consent dialog); true when a session exists after. */
  signIn(): Promise<boolean>;
}

/** The output channel as the core's logger: one line a record, the fields as JSON. */
export function channelLogger(channel: vscode.LogOutputChannel): Logger {
  const line = (message: string, fields?: Record<string, unknown>) => {
    if (!fields || !Object.keys(fields).length) return message;
    try {
      return `${message} ${JSON.stringify(fields)}`;
    } catch {
      return message;
    }
  };
  return {
    debug: (m, f) => channel.debug(line(m, f)),
    info: (m, f) => channel.info(line(m, f)),
    warn: (m, f) => channel.warn(line(m, f)),
    error: (m, f) => channel.error(line(m, f)),
  };
}

async function session(createIfNone: boolean): Promise<vscode.AuthenticationSession | undefined> {
  return vscode.authentication.getSession(
    "github",
    [...GITHUB_SCOPES],
    createIfNone ? { createIfNone: true } : { silent: true },
  );
}

/** Build the core for this extension. */
export async function createHost(
  context: vscode.ExtensionContext,
  log: Logger,
  overrides: HostOverrides = {},
): Promise<ExtensionHost> {
  const store = memoryStore();
  const dataDir = context.globalStorageUri.fsPath;
  const auditFile = join(dataDir, AUDIT_FILE);
  try {
    const { rows, skipped } = parseAuditJsonl(await readFile(auditFile, "utf8"));
    if (rows.length) await store.appendAudit(rows);
    if (skipped) log.warn("skipped damaged audit lines", { skipped });
  } catch {
    // No audit file yet.
  }
  let prepared = false;
  const audit = jsonlAuditSink(async (lines) => {
    if (!prepared) {
      await mkdir(dataDir, { recursive: true, mode: 0o700 });
    }
    await appendFile(auditFile, lines, { mode: 0o600 });
    if (!prepared) {
      prepared = true;
      await chmod(auditFile, 0o600).catch(() => undefined);
    }
  });

  const cache = createEtagCache();
  const github =
    overrides.github ??
    ((token: string | null) => createGithubClient({ tokenProvider: async () => token, cache, userAgent: "githubai" }));
  const packageJson = context.extension?.packageJSON as { version?: unknown } | undefined;
  const deps: CoreDeps = {
    github,
    tokenProvider: async () => (await session(false))?.accessToken ?? null,
    tokenSource: () => "vscode",
    store,
    audit,
    policy: () => DEFAULT_POLICY,
    now: overrides.now ?? (() => new Date()),
    mode: "vscode",
    version: typeof packageJson?.version === "string" ? packageJson.version : "0.0.0-dev",
    // No socket and no launch token: only this extension's bridge can reach the core.
    guards: { allowedHosts: [BRIDGE_HOST] },
    log,
    dataDir,
  };
  const app = createApp(deps);
  return {
    fetch: async (request) => app.fetch(request),
    log,
    hasSession: async () => Boolean(await session(false).catch(() => undefined)),
    async signIn() {
      try {
        return Boolean(await session(true));
      } catch (error) {
        log.warn("GitHub sign-in did not complete", { error: error instanceof Error ? error.name : "error" });
        return false;
      }
    },
  };
}
