/**
 * What a host hands `createApp` (the CLI server, the VS Code extension host, from P1 a browser tab), and the
 * storage contract under it. The core uses only Web APIs, so everything host-shaped (the token, the clock,
 * the disk, the log) arrives here as a dependency.
 *
 * Storage has two layers, as the relay's app/relay/src/store.js does: a `SqlDatabase` in Cloudflare D1's
 * `prepare/bind/run/first/all` shape (store.js:45-48), which `node:sqlite` (P2, in the CLI host) or D1 provides,
 * and the `Store` the core calls, whose methods hold every statement. `memoryStore()` implements `Store` in
 * plain JavaScript (store.js memoryStore :248), and a SQL store implements it over a `SqlDatabase`.
 */
import type { AuditRow, Mode, Plan, PlanState, Policy, TokenSource, Via } from "@bamr87/githubai-engine";
import type { GithubClient, TokenProvider } from "@bamr87/githubai-github";

export type { Mode, TokenProvider, TokenSource, Via };

// ---------------------------------------------------------------------------------------------------------
// The D1-shaped database (store.js:45-48)
// ---------------------------------------------------------------------------------------------------------

export type SqlValue = string | number | null;

export interface SqlRunResult {
  success: boolean;
  meta: { changes: number; last_row_id?: number | null; duration?: number };
}

export interface SqlStatement {
  bind(...values: SqlValue[]): SqlStatement;
  run(): Promise<SqlRunResult>;
  /** The first row, or one column of it; null when there is none. */
  first<T = Record<string, SqlValue>>(column?: string): Promise<T | null>;
  all<T = Record<string, SqlValue>>(): Promise<{ results: T[] }>;
}

export interface SqlDatabase {
  prepare(sql: string): SqlStatement;
  batch?(statements: SqlStatement[]): Promise<SqlRunResult[]>;
}

// ---------------------------------------------------------------------------------------------------------
// The Store the core calls. No method takes or returns a token or GitHub text (constitution I4).
// ---------------------------------------------------------------------------------------------------------

export interface PlanFilter {
  /** Always set: a login sees only its own plans (NFR2). */
  login: string;
  workspace?: string;
  state?: PlanState;
  limit?: number;
}

export interface AuditFilter {
  /** Set in every multi-user mode (BYOT, hosted): a login sees only its own rows. */
  login?: string;
  workspace?: string;
  /** Rows strictly before this ISO time, for paging. */
  before?: string;
  limit?: number;
}

export interface Store {
  /** `memory`, `sqlite` or `d1`. */
  readonly kind: string;
  /** Insert or replace a plan by `plan_id`. The record is `PlanSchema` (no display text). */
  putPlan(plan: Plan): Promise<void>;
  getPlan(planId: string): Promise<Plan | null>;
  /** Newest first. */
  listPlans(filter: PlanFilter): Promise<Plan[]>;
  /**
   * Take the workspace's one write slot for `holderId` (the core passes one apply attempt of a plan,
   * `<plan_id>/<uuid>`) until released or `ttlMs` passes. False when another holder has it (constitution I2:
   * one write slot per workspace); the same holder may take it again.
   */
  acquireWriteSlot(workspace: string, holderId: string, nowMs: number, ttlMs: number): Promise<boolean>;
  releaseWriteSlot(workspace: string, holderId: string): Promise<void>;
  /** Operations applied or refused in a workspace at or after `sinceIso` (its audit rows): the 200-per-hour cap reads it. */
  countOps(workspace: string, sinceIso: string): Promise<number>;
  appendAudit(rows: readonly AuditRow[]): Promise<void>;
  /** Newest first. */
  listAudit(filter: AuditFilter): Promise<AuditRow[]>;
  /** Drop plans that expired before `cutoffIso` and audit rows older than the retention (P2). */
  prune?(cutoffIso: string): Promise<void>;
  health(): Promise<{ plans: number; audit: number }>;
}

/** A second, append-only copy of every audit row (the JSONL file of the CLI and VS Code hosts). */
export interface AuditSink {
  write(rows: readonly AuditRow[]): Promise<void>;
}

/** Structured logging. The core redacts every field before it calls a logger (NFR12, constitution I12). */
export interface Logger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

// ---------------------------------------------------------------------------------------------------------
// Guards and dependencies
// ---------------------------------------------------------------------------------------------------------

export interface GuardConfig {
  /**
   * `Host` header values the core answers, as `host:port` (and bare `host` for port 80/443); any other gets 421,
   * the DNS-rebinding defence. In VS Code the host is synthetic (`githubai.vscode`) since no socket exists.
   */
  allowedHosts: string[];
  /** Local mode: the per-launch token every /api request carries in `x-githubai-key`, else 401. */
  launchToken?: string;
  /** A network bind in local mode: the operator's key (from GITHUBAI_ACCESS_KEY), never printed or logged. */
  accessKey?: string;
  /** Origins a non-GET request may come from besides the core's own (the Vite dev server, say); else 403. */
  allowedOrigins?: string[];
}

/** The policy for one workspace. P0 hosts answer `DEFAULT_POLICY`; P2 reads the workspace's policy file. */
export type PolicySource = (workspace: string) => Policy | Promise<Policy>;

export interface CoreDeps {
  /**
   * A GitHub client acting with `token` (null: no token). The factory may keep one client per token digest
   * (the ETag cache is per token) and never logs the token. In demo mode it returns the fixture client.
   */
  github: (token: string | null) => GithubClient;
  /** The host's own token (local: GH_TOKEN, GITHUB_TOKEN or `gh auth token`; vscode: the editor's session). BYOT hosts answer null and the request's bearer acts. */
  tokenProvider: TokenProvider;
  /** Where the host's token came from, for the session document; null when there is none. */
  tokenSource?: () => TokenSource | null;
  store: Store;
  audit?: AuditSink;
  policy: PolicySource;
  now: () => Date;
  mode: Mode;
  /** The product version (`/health`, the session document). */
  version: string;
  guards: GuardConfig;
  log?: Logger;
  /** The data directory shown on Home and in `doctor` (FR2); null when state is memory only. */
  dataDir?: string | null;
}
