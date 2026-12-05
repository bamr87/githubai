/**
 * Test hosts for the core: the demo world (packages/github/fixtures/demo) behind `createApp`, in each mode, with a
 * memory store, a captured log, a captured JSONL audit file and a settable clock. Tokens are fakes.
 */
import { DEFAULT_POLICY, type Mode, type Policy } from "@bamr87/githubai-engine";
import {
  DEMO,
  demoRecordings,
  type FixtureClient,
  fixtureClient,
  mergeRecordings,
  type Recordings,
  type RestRecording,
} from "@bamr87/githubai-github";
import {
  type CoreDeps,
  createApp,
  jsonlAuditSink,
  type Logger,
  memoryStore,
  type Store,
  type TokenSource,
} from "../src/index";

/** The operator's token in local mode (fake; GitHub-shaped so the redactor's shape rule is exercised too). */
export const TOKEN = "ghp_test_LocalOperator0123456789abcdef";
/** The launch token `githubai serve` would print. */
export const LAUNCH = "launch-test-6f1d0c2a9b8e7d6c5b4a";
/** The operator's access key for a network bind. */
export const ACCESS = "access-test-0a1b2c3d4e5f60718293";
/** The Host the tests send. */
export const HOST = "127.0.0.1:4400";
/** The demo's fixed "now": just after the demo world's last update. */
export const NOW = new Date("2026-12-02T10:00:00Z");

export interface LogLine {
  level: string;
  message: string;
  fields?: Record<string, unknown>;
}

export type CallInit = RequestInit & { key?: string | null; host?: string | null };

/** A parsed answer, read loosely by the tests (each test checks the shape it needs, or parses with a schema). */
// biome-ignore lint/suspicious/noExplicitAny: answers are read loosely in tests; schemas check their shape
export type Json = any;

export interface TestHost {
  app: ReturnType<typeof createApp>;
  deps: CoreDeps;
  store: Store;
  recordings: Recordings;
  /** The fixture client made for each token (`""` for none). */
  clients: Map<string, FixtureClient>;
  logs: LogLine[];
  /** The JSONL audit file's content. */
  auditFile: string[];
  clock: { now: Date };
  /** A request with the test Host and the launch token. */
  call(path: string, init?: CallInit): Promise<Response>;
  /** GET and parse JSON (any status). */
  get(path: string, init?: CallInit): Promise<{ status: number; body: Json }>;
  /** POST JSON and parse JSON (any status). */
  post(path: string, body: unknown, init?: CallInit): Promise<{ status: number; body: Json }>;
  /** The fixture client a token acts through. */
  client(token?: string | null): FixtureClient;
}

export interface HostOptions {
  mode?: Mode;
  /** The host's own token (local, vscode); null for none. */
  token?: string | null;
  tokenSource?: TokenSource | null;
  /** Per-token recordings to put before the demo's (a second login, say). */
  perToken?: Record<string, Recordings>;
  /** Recordings to put before the demo's for every token. */
  overrides?: Recordings;
  policy?: Policy;
  guards?: Partial<CoreDeps["guards"]>;
  store?: Store;
  dataDir?: string | null;
}

export function makeHost(opts: HostOptions = {}): TestHost {
  const mode = opts.mode ?? "local";
  const base = mergeRecordings(opts.overrides ?? {}, demoRecordings());
  const clients = new Map<string, FixtureClient>();
  const logs: LogLine[] = [];
  const auditFile: string[] = [];
  const clock = { now: new Date(NOW) };
  const store = opts.store ?? memoryStore();
  const logger: Logger = {
    debug: (message, fields) => logs.push({ level: "debug", message, ...(fields ? { fields } : {}) }),
    info: (message, fields) => logs.push({ level: "info", message, ...(fields ? { fields } : {}) }),
    warn: (message, fields) => logs.push({ level: "warn", message, ...(fields ? { fields } : {}) }),
    error: (message, fields) => logs.push({ level: "error", message, ...(fields ? { fields } : {}) }),
  };
  const token = opts.token === undefined ? (mode === "demo" || mode === "byot" ? null : TOKEN) : opts.token;
  const client = (t?: string | null): FixtureClient => {
    const key = t ?? "";
    let c = clients.get(key);
    if (!c) {
      const own = opts.perToken?.[key];
      c = fixtureClient(own ? mergeRecordings(own, base) : base, {
        apiUrl: DEMO.apiUrl,
        webUrl: DEMO.webUrl,
        tokenProvider: async () => t ?? null,
      });
      clients.set(key, c);
    }
    return c;
  };
  const deps: CoreDeps = {
    github: (t) => client(t),
    tokenProvider: async () => token,
    tokenSource: () => (token ? (opts.tokenSource ?? "GH_TOKEN") : null),
    store,
    audit: jsonlAuditSink((lines) => {
      auditFile.push(lines);
    }),
    policy: () => opts.policy ?? DEFAULT_POLICY,
    now: () => new Date(clock.now),
    mode,
    version: "0.8.0-test",
    guards: { allowedHosts: [HOST, "localhost"], launchToken: LAUNCH, ...opts.guards },
    log: logger,
    dataDir: opts.dataDir ?? null,
  };
  const app = createApp(deps);
  const call: TestHost["call"] = (path, init = {}) => {
    const { key, host, ...rest } = init;
    const headers = new Headers(rest.headers);
    if (host !== null) headers.set("host", host ?? HOST);
    if (key !== null && !headers.has("x-githubai-key")) headers.set("x-githubai-key", key ?? LAUNCH);
    return Promise.resolve(app.request(`http://${host ?? HOST}${path}`, { ...rest, headers }));
  };
  const parse = async (res: Response) => {
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  return {
    app,
    deps,
    store,
    recordings: base,
    clients,
    logs,
    auditFile,
    clock,
    call,
    get: async (path, init) => parse(await call(path, init)),
    post: async (path, body, init = {}) =>
      parse(
        await call(path, {
          ...init,
          method: "POST",
          headers: { "content-type": "application/json", ...(init.headers as Record<string, string>) },
          body: JSON.stringify(body),
        }),
      ),
    client,
  };
}

/** Put a recording before the others (recordings are read live, so this changes what the next call sees). */
export function override(host: TestHost, rec: RestRecording): void {
  host.recordings.rest?.unshift(rec);
}

/** The demo's recorded body for a GET path. */
export function recorded(host: TestHost, path: string): Record<string, unknown> {
  const r = host.recordings.rest?.find((x) => (x.method ?? "GET") === "GET" && x.path === path && !x.query);
  if (!r) throw new Error(`no recording for ${path}`);
  return structuredClone(r.body) as Record<string, unknown>;
}

/** SHA-256 hex of a string, as the fixture client records a bearer. */
export async function sha256(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
