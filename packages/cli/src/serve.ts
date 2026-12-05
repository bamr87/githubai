/**
 * `githubai serve` (FR38, FR44, constitution I10): the core and the web UI on @hono/node-server, in local,
 * bring-your-own-token or demo mode (src/bind.ts says which and why), on any OS.
 *
 * - **Local** prints a URL whose fragment carries a fresh per-launch token; the page moves it to the tab's
 *   sessionStorage and sends it on every request, and nothing else may call the API. The fragment never reaches a
 *   server log, and the token is not logged.
 * - `--data DIR` keeps the audit log (`audit.jsonl`) and `server.json` (how a later CLI finds this core: its pid,
 *   port, URL without the key, mode and version), both at 0600. No credential is written to disk: the launch token
 *   lives in this process and the printed address only. Without `--data`, state is memory only.
 * - `--allowed-host <host[:port]>` (repeatable) and GITHUBAI_ALLOWED_HOSTS (comma-separated) add the names the core
 *   answers besides the loopback names and its own addresses: a server's name, or the name a TLS proxy forwards.
 * - `--check` starts the server, reads `/health`, the API (`/api/v1/repos?workspace=acme` in demo) and the page,
 *   prints what each answered, stops, and exits 0 or 1: the smoke test of every OS in CI.
 *
 * Ported from the hub console's launch (tools/console/app.py: the loopback host list, the per-launch token of
 * `token_ok`) and core_auth.py's 0600 writes, with the hub's settings replaced by flags and GITHUBAI_* variables.
 */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, readFile, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { createApp, type Logger } from "@bamr87/githubai-core";
import { API_HEADERS, HealthSchema, RepoListSchema } from "@bamr87/githubai-engine";
import { DEMO, tokenKind } from "@bamr87/githubai-github";
import { createAdaptorServer } from "@hono/node-server";
import {
  accessKeyOf,
  allowedHosts,
  type BindPlan,
  BindRefusal,
  connectHost,
  type Env,
  extraHosts,
  type InterfaceAddress,
  planBind,
  urlHost,
} from "./bind";
import { buildHost, type GithubFactory, jsonLogger, prepareDataDir, SERVER_FILE } from "./deps";
import { findWebRoot, mountStatic } from "./static";
import type { HostTokens, RunGh } from "./tokens";
import { VERSION } from "./version";

export interface ServeOptions {
  host?: string | undefined;
  port?: number | undefined;
  mode?: string | undefined;
  demo?: boolean | undefined;
  open?: boolean | undefined;
  data?: string | null | undefined;
  check?: boolean | undefined;
  apiUrl?: string | undefined;
  allowHosts?: readonly string[] | undefined;
  verbose?: boolean | undefined;
}

/** What `serve` reads from and writes to: the process by default, fakes in tests. */
export interface ServeIo {
  env: Env;
  stdout(text: string): void;
  stderr(text: string): void;
  github?: GithubFactory | undefined;
  runGh?: RunGh | undefined;
  /** Opens a URL in the browser; false when it could not. */
  openUrl?: ((url: string) => Promise<boolean>) | undefined;
  interfaces?: (() => InterfaceAddress[]) | undefined;
  /** The web UI's folder; null for none. Default: found beside the bundle. */
  webRoot?: string | null | undefined;
  /** Resolves when the server should stop (default: SIGINT or SIGTERM). */
  stopSignal?: (() => Promise<void>) | undefined;
  log?: Logger | undefined;
}

export interface RunningServer {
  plan: BindPlan;
  /** The bound port (the real one with `--port 0`). */
  port: number;
  /** The address to open, without a key: `http://127.0.0.1:4400/`. */
  url: string;
  /** The address to open, with the launch token in the fragment when there is one. Printed, never logged. */
  openUrl: string;
  /** The key a client sends in x-githubai-key (the launch token or the access key), or null. Never written to disk. */
  key: string | null;
  /** The Host names the core answers (`name:*` for any port). */
  allowedHosts: string[];
  dataDir: string | null;
  app: ReturnType<typeof createApp>;
  /** The local mode's token source (null in the other modes): `serve` says where the token came from. */
  tokens: HostTokens | null;
  close(): Promise<void>;
}

/** The machine's addresses, for a wildcard bind's Host allowlist. */
function machineInterfaces(): InterfaceAddress[] {
  return Object.values(networkInterfaces()).flatMap((list) => list ?? []);
}

/** Start the core on the plan's address. Rejects when the port cannot be bound. */
export async function startServer(opts: ServeOptions, io: ServeIo, plan?: BindPlan): Promise<RunningServer> {
  const bind =
    plan ?? planBind({ host: opts.host, mode: opts.mode, demo: opts.demo, env: io.env, apiUrl: opts.apiUrl });
  const log = io.log ?? jsonLogger(io.stderr, opts.verbose ? "debug" : "info");
  const dataDir = opts.data ? await prepareDataDir(opts.data) : null;
  const launchToken = bind.launchToken ? randomBytes(32).toString("base64url") : undefined;
  const accessKey = bind.accessKey ? (accessKeyOf(io.env) ?? undefined) : undefined;
  const hosts = allowedHosts(
    bind,
    extraHosts(opts.allowHosts ?? [], io.env),
    bind.wildcard ? (io.interfaces ?? machineInterfaces)() : [],
  );
  const host = await buildHost({
    mode: bind.mode,
    env: io.env,
    guards: { allowedHosts: hosts, ...(launchToken ? { launchToken } : {}), ...(accessKey ? { accessKey } : {}) },
    log,
    apiUrl: opts.apiUrl,
    dataDir,
    github: io.github,
    runGh: io.runGh,
  });
  const app = createApp(host.deps);
  mountStatic(app, io.webRoot === undefined ? findWebRoot() : io.webRoot);

  // node-server's default: its light Request and Response stand in for the globals. Without them, a request body
  // read under Vitest's module runner fails on undici's private fields.
  const server = createAdaptorServer({ fetch: app.fetch }) as Server;
  const port = await new Promise<number>((resolve, reject) => {
    const onError = (error: Error) => reject(error);
    server.once("error", onError);
    server.listen(opts.port ?? 4400, bind.host, () => {
      server.off("error", onError);
      resolve((server.address() as AddressInfo).port);
    });
  });
  server.on("error", (error) => log.error("the server failed", { error: error.name }));

  const url = `http://${connectHost(bind)}:${port}/`;
  const key = launchToken ?? accessKey ?? null;
  const openUrl = launchToken ? `${url}#key=${launchToken}` : url;
  const serverFile = dataDir ? join(dataDir, SERVER_FILE) : null;
  if (serverFile) {
    const doc = {
      schema: "githubai.server/v1",
      name: "githubai",
      version: VERSION,
      pid: process.pid,
      mode: bind.mode,
      host: bind.host,
      port,
      // The address without the key: no credential goes to disk (not the launch token, the access key or a GitHub
      // token), so a process that can read this file still cannot call the API.
      url,
      started_at: new Date().toISOString(),
    };
    await writeFile(serverFile, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 });
    await chmod(serverFile, 0o600).catch(() => undefined);
  }

  let closed = false;
  return {
    plan: bind,
    port,
    url,
    openUrl,
    key,
    allowedHosts: hosts,
    dataDir,
    app,
    tokens: host.tokens,
    async close() {
      if (closed) return;
      closed = true;
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
      if (serverFile) {
        // Only this run's file: another `serve` on the same --data may have replaced it.
        const mine = await readFile(serverFile, "utf8")
          .then((t) => (JSON.parse(t) as { pid?: unknown }).pid === process.pid)
          .catch(() => false);
        if (mine) await rm(serverFile, { force: true });
      }
    },
  };
}

// ---------------------------------------------------------------------------------------------------------
// --check
// ---------------------------------------------------------------------------------------------------------

/** Each check's time limit: CI's 200 from /health must come in under 5 s. */
export const CHECK_TIMEOUT_MS = 5_000;

interface Probe {
  path: string;
  ok(res: Response, body: string): string | null;
}

function jsonOf(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

/** Read the running core as a client would and print one line per probe; true when every probe passed. */
export async function runCheck(server: RunningServer, io: Pick<ServeIo, "stdout">): Promise<boolean> {
  const demo = server.plan.mode === "demo";
  const probes: Probe[] = [
    {
      path: "/health",
      ok: (res, body) => {
        const h = HealthSchema.safeParse(jsonOf(body));
        if (res.status !== 200) return `answered ${res.status}`;
        if (!h.success) return "did not answer the Health document";
        return h.data.version === VERSION ? null : `answered version ${h.data.version}, not ${VERSION}`;
      },
    },
    demo
      ? {
          path: `/api/v1/repos?workspace=${DEMO.org}`,
          ok: (res, body) => {
            if (res.status !== 200) return `answered ${res.status}`;
            const list = RepoListSchema.safeParse(jsonOf(body));
            if (!list.success) return "did not answer a RepoList";
            return list.data.items.length ? null : "listed no repositories";
          },
        }
      : {
          path: "/api/v1/session",
          ok: (res) => (res.status === 200 ? null : `answered ${res.status}`),
        },
    {
      path: "/",
      ok: (res, body) => {
        if (res.status !== 200) return `answered ${res.status}`;
        if (!(res.headers.get("content-type") ?? "").includes("text/html")) return "did not answer a page";
        if (!res.headers.get("content-security-policy")) return "answered without a Content-Security-Policy";
        return body.includes("The web UI is not built") ? "the web UI is not bundled" : null;
      },
    },
  ];
  let passed = true;
  for (const probe of probes) {
    const t0 = performance.now();
    let why: string | null;
    let status = 0;
    try {
      const headers: Record<string, string> = {};
      if (server.key && probe.path.startsWith("/api/")) headers[API_HEADERS.key] = server.key;
      const res = await fetch(new URL(probe.path, server.url), {
        headers,
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      });
      status = res.status;
      why = probe.ok(res, await res.text());
    } catch (error) {
      why = error instanceof Error && error.name === "TimeoutError" ? "timed out" : "did not answer";
    }
    const ms = Math.round(performance.now() - t0);
    io.stdout(`${why ? "FAIL" : "ok  "} GET ${probe.path} ${status || "-"} ${ms} ms${why ? `: ${why}` : ""}\n`);
    if (why) passed = false;
  }
  return passed;
}

// ---------------------------------------------------------------------------------------------------------
// The command
// ---------------------------------------------------------------------------------------------------------

/** Open a URL in the default browser without a shell (the URL is one argument, never parsed by a shell). */
export function openInBrowser(url: string): Promise<boolean> {
  const [cmd, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
        : ["xdg-open", [url]];
  return new Promise<boolean>((resolve) => {
    try {
      const child = execFile(cmd, args as string[], { windowsHide: true, shell: false, timeout: 15_000 }, (error) =>
        resolve(!error),
      );
      child.unref();
    } catch {
      resolve(false);
    }
  });
}

function waitForSignal(): Promise<void> {
  return new Promise<void>((resolve) => {
    const stop = () => {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      resolve();
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  });
}

function describeMode(server: RunningServer, tokenNote: string): string[] {
  const { plan } = server;
  const lines: string[] = [];
  if (plan.mode === "local") lines.push(`  Mode  local: acting as ${tokenNote}`);
  if (plan.mode === "byot")
    lines.push(
      "  Mode  bring-your-own-token: each tab connects its own GitHub token on the Home page; the core keeps none",
    );
  if (plan.mode === "demo") lines.push("  Mode  demo: the fictional acme organization, no token, no network");
  if (plan.auth === "access" || (plan.accessKey && plan.auth === "launch")) {
    lines.push("  Key   every /api request needs GITHUBAI_ACCESS_KEY (in x-githubai-key, or #key= in the address)");
  }
  if (!plan.loopback) lines.push(...describeHosts(server.allowedHosts));
  return lines;
}

/**
 * On a network bind, the Host names the core answers and how to add one: a request for any other name (the server's
 * DNS name, a TLS proxy's) is refused with 421, the DNS-rebinding defence.
 */
export function describeHosts(allowed: readonly string[]): string[] {
  const names = [...new Set(allowed.map((h) => (h.endsWith(":*") ? h.slice(0, -2) : h)))];
  const loopback = new Set(["127.0.0.1", "localhost", "[::1]"]);
  const lines = [`  Hosts ${names.join(", ")} (any other name is refused with 421)`];
  if (names.every((n) => loopback.has(n) || /^[\d.]+$|^\[[0-9a-f:.]+\]$/i.test(n))) {
    lines.push("        to answer a name, add --allowed-host <name> or set GITHUBAI_ALLOWED_HOSTS=<name>");
  }
  return lines;
}

/** `githubai serve`: the exit code. */
export async function serveCommand(opts: ServeOptions, io: ServeIo): Promise<number> {
  let plan: BindPlan;
  try {
    plan = planBind({ host: opts.host, mode: opts.mode, demo: opts.demo, env: io.env, apiUrl: opts.apiUrl });
    extraHosts(opts.allowHosts ?? [], io.env);
  } catch (error) {
    if (error instanceof BindRefusal) {
      io.stderr(`githubai: ${error.message}\n`);
      return 2;
    }
    throw error;
  }
  let server: RunningServer;
  try {
    server = await startServer(opts, io, plan);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    const where = `${urlHost(plan.host)}:${opts.port ?? 4400}`;
    io.stderr(
      code === "EADDRINUSE"
        ? `githubai: ${where} is in use: stop the other server, or pass --port 0 for any free port\n`
        : code === "EACCES"
          ? `githubai: not allowed to listen on ${where}\n`
          : `githubai: could not start: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 1;
  }

  if (opts.check) {
    io.stdout(`githubai ${VERSION} check: ${plan.mode} mode on ${server.url}\n`);
    const ok = await runCheck(server, io);
    await server.close();
    io.stdout(ok ? "check passed\n" : "check failed\n");
    return ok ? 0 : 1;
  }

  let tokenNote = opts.apiUrl
    ? "no GitHub token: set GH_ENTERPRISE_TOKEN, or run `gh auth login --hostname <host>`, then restart"
    : "no GitHub token: set GH_TOKEN, or run `gh auth login`, then restart";
  const resolved = await server.tokens?.resolve();
  if (resolved) {
    const from = resolved.source === "gh" ? "`gh auth token`" : resolved.source;
    tokenNote = `the token from ${from} (${tokenKind(resolved.token)})`;
  }
  io.stdout(
    [
      `githubai ${VERSION} is serving on ${server.url}`,
      `  Open  ${server.openUrl}`,
      ...describeMode(server, tokenNote),
      `  Data  ${server.dataDir ? `${server.dataDir} (audit.jsonl, ${SERVER_FILE})` : "memory only (pass --data DIR to keep the audit log)"}`,
      "  Stop  Ctrl+C",
      "",
    ].join("\n"),
  );
  if (opts.open) {
    const opened = await (io.openUrl ?? openInBrowser)(server.openUrl);
    if (!opened) io.stderr("githubai: could not open a browser; open the address above\n");
  }
  await (io.stopSignal ?? waitForSignal)();
  await server.close();
  return 0;
}
