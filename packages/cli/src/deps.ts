/**
 * What the CLI hands `createApp` (packages/core `CoreDeps`): the GitHub client for each mode, the token, the store,
 * the JSONL audit file, the structured log. `serve` and `doctor` build the same core, so `doctor` reports exactly
 * what `serve` would act as.
 *
 * Files are the host's side (the core never imports `node:`): `<data>/audit.jsonl` is appended at 0600 and read
 * back into the memory store at start, so the Audit page and the hourly cap survive a restart.
 */
import { appendFile, chmod, mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  type AuditSink,
  type CoreDeps,
  type GuardConfig,
  jsonlAuditSink,
  type Logger,
  memoryStore,
  parseAuditJsonl,
  type Store,
} from "@bamr87/githubai-core";
import { DEFAULT_POLICY } from "@bamr87/githubai-engine";
import {
  createEtagCache,
  createGithubClient,
  DEMO,
  demoRecordings,
  type EtagCache,
  fixtureClient,
  type GithubClient,
  githubUrls,
} from "@bamr87/githubai-github";
import type { Env, ServeMode } from "./bind";
import { type HostTokens, hostTokens, type RunGh } from "./tokens";
import { VERSION } from "./version";

export const AUDIT_FILE = "audit.jsonl";
export const SERVER_FILE = "server.json";

// ---------------------------------------------------------------------------------------------------------
// The log: one JSON object a line on stderr (NFR12). The core redacts every field before it gets here.
// ---------------------------------------------------------------------------------------------------------

export const LOG_LEVELS = ["debug", "info", "warn", "error", "silent"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export function jsonLogger(write: (line: string) => void, level: LogLevel = "info", now = () => new Date()): Logger {
  const rank = LOG_LEVELS.indexOf(level);
  const at =
    (name: Exclude<LogLevel, "silent">) =>
    (message: string, fields?: Record<string, unknown>): void => {
      if (LOG_LEVELS.indexOf(name) < rank) return;
      let line: string;
      try {
        line = JSON.stringify({ time: now().toISOString(), level: name, msg: message, ...(fields ?? {}) });
      } catch {
        line = JSON.stringify({ time: now().toISOString(), level: name, msg: message });
      }
      write(`${line}\n`);
    };
  return { debug: at("debug"), info: at("info"), warn: at("warn"), error: at("error") };
}

// ---------------------------------------------------------------------------------------------------------
// GitHub, per mode
// ---------------------------------------------------------------------------------------------------------

export type GithubFactory = (token: string | null) => GithubClient;

/** A client per request on one shared ETag cache (its keys are token digests, so tokens never share an answer). */
export function liveGithub(apiUrl: string | undefined, cache: EtagCache = createEtagCache()): GithubFactory {
  return (token) =>
    createGithubClient({
      tokenProvider: async () => token,
      cache,
      ...(apiUrl ? { apiUrl } : {}),
      userAgent: "githubai",
    });
}

/**
 * The fictional `acme` organization (FR44): no token, no network. A fresh client per request over one copy of the
 * recordings, so the fixtures' rate counters and call log never grow in a long-running demo.
 */
export function demoGithub(cache: EtagCache = createEtagCache()): GithubFactory {
  const recordings = demoRecordings();
  return () => fixtureClient(recordings, { apiUrl: DEMO.apiUrl, webUrl: DEMO.webUrl, cache });
}

/** The GitHub API base from `--api-url` or GITHUBAI_API_URL (NFR14); checked, so a typo fails at start. */
export function apiUrlOf(flag: string | undefined, env: Env): string | undefined {
  const raw = (flag ?? env.GITHUBAI_API_URL ?? "").trim();
  if (!raw) return undefined;
  githubUrls(raw); // throws a TypeError naming what is wrong
  return raw;
}

// ---------------------------------------------------------------------------------------------------------
// State on disk
// ---------------------------------------------------------------------------------------------------------

/** Create the data directory (0700) and answer its absolute path. */
export async function prepareDataDir(dir: string): Promise<string> {
  const abs = resolve(dir);
  await mkdir(abs, { recursive: true, mode: 0o700 });
  return abs;
}

/** Append-only JSONL at 0600, the second copy of every audit row. */
export function auditFileSink(dataDir: string): AuditSink {
  const file = join(dataDir, AUDIT_FILE);
  let checked = false;
  return jsonlAuditSink(async (lines) => {
    await appendFile(file, lines, { mode: 0o600 });
    if (!checked) {
      checked = true;
      // A file made by an older run (or by hand) is tightened too.
      await chmod(file, 0o600).catch(() => undefined);
    }
  });
}

/** The rows of an earlier run, back into the store; a damaged line is skipped and counted. */
export async function reloadAudit(dataDir: string, store: Store, log: Logger): Promise<number> {
  let text: string;
  try {
    text = await readFile(join(dataDir, AUDIT_FILE), "utf8");
  } catch {
    return 0;
  }
  const { rows, skipped } = parseAuditJsonl(text);
  if (rows.length) await store.appendAudit(rows);
  if (skipped) log.warn("skipped damaged audit lines", { skipped });
  return rows.length;
}

// ---------------------------------------------------------------------------------------------------------
// The core's dependencies
// ---------------------------------------------------------------------------------------------------------

export interface HostOptions {
  mode: ServeMode;
  env: Env;
  guards: GuardConfig;
  log: Logger;
  apiUrl?: string | undefined;
  dataDir?: string | null | undefined;
  /** Replaces the GitHub factory (tests). */
  github?: GithubFactory | undefined;
  /** Replaces the `gh` runner (tests). */
  runGh?: RunGh | undefined;
  now?: () => Date;
}

export interface Host {
  deps: CoreDeps;
  /** The local mode's token source; null in the other modes. */
  tokens: HostTokens | null;
  store: Store;
}

export async function buildHost(opts: HostOptions): Promise<Host> {
  const store = memoryStore();
  const dataDir = opts.dataDir ?? null;
  if (dataDir) await reloadAudit(dataDir, store, opts.log);
  const webUrl = opts.apiUrl ? githubUrls(opts.apiUrl).webUrl : undefined;
  const tokens =
    opts.mode === "local" ? hostTokens({ env: opts.env, ...(webUrl ? { webUrl } : {}), run: opts.runGh }) : null;
  const github = opts.github ?? (opts.mode === "demo" ? demoGithub() : liveGithub(opts.apiUrl));
  const deps: CoreDeps = {
    github,
    tokenProvider: tokens ? tokens.provider : async () => null,
    tokenSource: () => (opts.mode === "demo" ? "demo" : (tokens?.source() ?? null)),
    store,
    ...(dataDir ? { audit: auditFileSink(dataDir) } : {}),
    policy: () => DEFAULT_POLICY,
    now: opts.now ?? (() => new Date()),
    mode: opts.mode,
    version: VERSION,
    guards: opts.guards,
    log: opts.log,
    dataDir,
  };
  return { deps, tokens, store };
}
