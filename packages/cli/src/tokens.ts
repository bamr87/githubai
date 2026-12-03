/**
 * The operator's GitHub token in local mode (FR1), chosen by the host it is sent to, as `gh` does
 * (`gh help environment`): for github.com, GH_TOKEN then GITHUB_TOKEN; for a GitHub Enterprise Server (`--api-url`),
 * GH_ENTERPRISE_TOKEN then GITHUB_ENTERPRISE_TOKEN; then `gh auth token --hostname <that host>`. A github.com token
 * is never sent to another host. The token lives in this process's memory only; it is never written, logged,
 * printed or put in an argument list (constitution I4, I12).
 *
 * `gh` runs through execFile with no shell, a time limit and its stdin closed, and with GH_TOKEN, GITHUB_TOKEN and
 * their enterprise twins stripped from its environment, so it answers with its own stored login (a token from the
 * environment is already ours to read). Its answer is kept for a minute, then read again.
 *
 * Ported from the hub's tools/console/github_link.py `token_source` :132-139 and `_gh_cli_token` (the env strip,
 * the time limit, stdin from /dev/null, the 60-second cache), as an injected provider.
 */
import { execFile } from "node:child_process";
import type { TokenProvider } from "@bamr87/githubai-github";
import type { Env } from "./bind";

export type HostTokenSource = "GH_TOKEN" | "GITHUB_TOKEN" | "GH_ENTERPRISE_TOKEN" | "GITHUB_ENTERPRISE_TOKEN" | "gh";

export interface ResolvedToken {
  source: HostTokenSource;
  token: string;
}

/** How long `gh auth token` may take. */
export const GH_TIMEOUT_MS = 10_000;
/** How long its answer is kept. */
export const GH_TTL_MS = 60_000;
/** The variables stripped from `gh`'s environment. */
export const STRIPPED_ENV = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"] as const;
/** The variables a github.com token comes from, in order. */
export const GITHUB_COM_ENV = ["GH_TOKEN", "GITHUB_TOKEN"] as const;
/** The variables a GitHub Enterprise Server token comes from, in order. */
export const ENTERPRISE_ENV = ["GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"] as const;

/** The variables a token for `hostname` may come from: github.com's own, or an enterprise host's (any other). */
export function tokenEnvNames(hostname = "github.com"): readonly (typeof STRIPPED_ENV)[number][] {
  return hostname.trim().toLowerCase() === "github.com" ? GITHUB_COM_ENV : ENTERPRISE_ENV;
}

/** A token is printable, with no white space, of a token's length; anything else from `gh` is not one. */
const TOKEN_RX = /^[\x21-\x7e]{8,4096}$/;

/** What running `gh` answered: its exit code (null when it never ran or was killed) and its stdout. */
export interface GhResult {
  code: number | null;
  stdout: string;
}

/** Runs `gh` with these arguments and environment. Injected so tests can see exactly what is run. */
export type RunGh = (
  args: readonly string[],
  opts: { env: Record<string, string>; timeoutMs: number },
) => Promise<GhResult>;

/** The token for `hostname` from the environment, in `tokenEnvNames` order: the first non-empty one wins. */
export function envToken(env: Env, hostname = "github.com"): ResolvedToken | null {
  for (const name of tokenEnvNames(hostname)) {
    const value = env[name]?.trim();
    if (value) return { source: name, token: value };
  }
  return null;
}

/** `gh`'s environment: everything but the token variables. */
export function ghEnv(env: Env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined && !(STRIPPED_ENV as readonly string[]).includes(k.toUpperCase())) out[k] = v;
  }
  return out;
}

/** The host `gh` keeps the login under: `github.com`, or a GHES host from the web URL. */
export function ghHostname(webUrl: string | undefined): string {
  try {
    return webUrl ? new URL(webUrl).host.toLowerCase() || "github.com" : "github.com";
  } catch {
    return "github.com";
  }
}

/** The arguments of the one `gh` call githubai makes. They never hold a token. */
export function ghArgs(hostname: string): string[] {
  return ["auth", "token", "--hostname", hostname];
}

/** The real runner: execFile with no shell, a time limit, no window, stdin closed at once. */
export const runGh: RunGh = (args, opts) =>
  new Promise<GhResult>((resolve) => {
    let child: ReturnType<typeof execFile>;
    try {
      child = execFile(
        "gh",
        [...args],
        {
          env: opts.env,
          timeout: opts.timeoutMs,
          killSignal: "SIGKILL",
          windowsHide: true,
          shell: false,
          maxBuffer: 64 * 1024,
          encoding: "utf8",
        },
        (error, stdout) => {
          const code = error ? (typeof error.code === "number" ? error.code : null) : 0;
          resolve({ code, stdout: typeof stdout === "string" ? stdout : "" });
        },
      );
    } catch {
      resolve({ code: null, stdout: "" });
      return;
    }
    // execFile has no stdio option: closing the pipe gives `gh` an empty stdin, as /dev/null would.
    child.stdin?.on("error", () => undefined);
    child.stdin?.end();
  });

/** `gh auth token` for one host, or null when `gh` is missing, signed out, slow, or answered something else. */
export async function ghToken(opts: {
  env: Env;
  hostname?: string;
  run?: RunGh;
  timeoutMs?: number;
}): Promise<string | null> {
  const run = opts.run ?? runGh;
  let result: GhResult;
  try {
    result = await run(ghArgs(opts.hostname ?? "github.com"), {
      env: ghEnv(opts.env),
      timeoutMs: opts.timeoutMs ?? GH_TIMEOUT_MS,
    });
  } catch {
    return null;
  }
  const token = result.stdout.trim();
  return result.code === 0 && TOKEN_RX.test(token) ? token : null;
}

export interface HostTokens {
  /** The core's `tokenProvider`: the token, or null when there is none. */
  provider: TokenProvider;
  /** Where the token the provider last answered came from. */
  source(): HostTokenSource | null;
  /** The token and its source, read now (the environment live, `gh` through its cache). */
  resolve(): Promise<ResolvedToken | null>;
  /** Forget `gh`'s cached answer (after `gh auth login`). */
  invalidate(): void;
}

/** The local mode's token: the environment read live, `gh` at most once a minute. */
export function hostTokens(opts: {
  env: Env;
  webUrl?: string;
  run?: RunGh;
  now?: () => number;
  ttlMs?: number;
  timeoutMs?: number;
}): HostTokens {
  const now = opts.now ?? (() => Date.now());
  const ttl = opts.ttlMs ?? GH_TTL_MS;
  const hostname = ghHostname(opts.webUrl);
  let cached: { at: number; token: string | null } | null = null;
  let inflight: Promise<string | null> | null = null;
  let last: HostTokenSource | null = null;

  const fromGh = (): Promise<string | null> => {
    if (cached && now() - cached.at < ttl && now() >= cached.at) return Promise.resolve(cached.token);
    inflight ??= ghToken({ env: opts.env, hostname, run: opts.run, timeoutMs: opts.timeoutMs }).then((token) => {
      cached = { at: now(), token };
      inflight = null;
      return token;
    });
    return inflight;
  };

  const resolve = async (): Promise<ResolvedToken | null> => {
    const fromEnv = envToken(opts.env, hostname);
    if (fromEnv) return fromEnv;
    const token = await fromGh();
    return token ? { source: "gh", token } : null;
  };

  return {
    async provider() {
      const r = await resolve();
      last = r?.source ?? null;
      return r?.token ?? null;
    },
    source: () => last,
    resolve,
    invalidate() {
      cached = null;
    },
  };
}
