/**
 * Where `githubai serve` may listen, in which mode, and what every /api request must carry (constitution I10,
 * NFR3; ADR 0007 decision 2). Pure: the environment and the machine's addresses are passed in, so
 * test/bind.test.ts holds every rule.
 *
 * - A loopback bind (127.0.0.0/8, ::1, localhost) defaults to **local** mode: the operator's own GitHub token acts,
 *   and every /api request carries a fresh per-launch token that `serve` prints in the URL fragment.
 * - A network bind defaults to **bring-your-own-token** mode (each request carries its own GitHub token, the core
 *   stores none), unless the operator's token for the API host is in the environment (GH_TOKEN or GITHUB_TOKEN for
 *   github.com, GH_ENTERPRISE_TOKEN or GITHUB_ENTERPRISE_TOKEN for a GitHub Enterprise Server): then it is local
 *   mode, which is refused without GITHUBAI_ACCESS_KEY, because the operator's token would act for anyone who
 *   can reach the port. **Demo** acts with no token on fixtures, so it may bind anywhere.
 * - GITHUBAI_ACCESS_KEY, when set, is required on every /api request in every mode. It is read from the
 *   environment only and never printed or logged: no message here contains it.
 *
 * - The Host allowlist (the DNS-rebinding defence) answers the loopback names on any port, the bound address, every
 *   interface address on a wildcard bind, and the names the operator adds: `--allowed-host <host[:port]>`
 *   (repeatable) and GITHUBAI_ALLOWED_HOSTS (comma-separated), for a server's own name or a TLS proxy's.
 *
 * Ported from the hub's tools/console/app.py `ALLOWED_HOSTS` :112 (the loopback names, any port) and its
 * DASH_CONSOLE_ALLOWED_HOSTS knob, which becomes `--allowed-host` and GITHUBAI_ALLOWED_HOSTS here.
 */
import { githubUrls } from "@bamr87/githubai-github";
import { ghHostname, tokenEnvNames } from "./tokens";

export const SERVE_MODES = ["local", "byot", "demo"] as const;
export type ServeMode = (typeof SERVE_MODES)[number];

export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_PORT = 4400;
/** The shortest access key accepted on a network bind. */
export const MIN_ACCESS_KEY = 16;

export type Env = Readonly<Record<string, string | undefined>>;

/** How an /api request proves it may use this core. */
export type AuthMode =
  /** The per-launch token from the printed URL (a loopback bind in local mode). */
  | "launch"
  /** GITHUBAI_ACCESS_KEY. */
  | "access"
  /** Nothing beyond each request's own GitHub token (bring-your-own-token). */
  | "bearer"
  /** Nothing: demo mode, fixtures only. */
  | "none";

export interface BindInput {
  host?: string | undefined;
  /** `--mode`, as typed. */
  mode?: string | undefined;
  /** `--demo`. */
  demo?: boolean | undefined;
  env: Env;
  /** `--api-url` (GITHUBAI_API_URL): which host's token variables count as the operator's. Default github.com. */
  apiUrl?: string | undefined;
}

export interface BindPlan {
  /** The address to listen on, without brackets (`::1`, `0.0.0.0`, `localhost`). */
  host: string;
  loopback: boolean;
  /** `0.0.0.0` or `::`: every interface. */
  wildcard: boolean;
  mode: ServeMode;
  auth: AuthMode;
  /** Generate a per-launch token. */
  launchToken: boolean;
  /** GITHUBAI_ACCESS_KEY is set and is required. */
  accessKey: boolean;
  /** The operator's token for the API host is in the environment (GH_TOKEN or GITHUB_TOKEN for github.com). */
  operatorToken: boolean;
}

/** A configuration `serve` refuses to start with. The message names the fix and never a secret's value. */
export class BindRefusal extends Error {
  override readonly name = "BindRefusal";
}

const IPV4_LOOPBACK = /^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

/** The host without IPv6 brackets, lower case, trimmed. */
export function bareHost(host: string): string {
  const h = host.trim().toLowerCase();
  return h.startsWith("[") && h.endsWith("]") ? h.slice(1, -1) : h;
}

export function isLoopback(host: string): boolean {
  const h = bareHost(host);
  return h === "localhost" || h === "::1" || h === "0:0:0:0:0:0:0:1" || IPV4_LOOPBACK.test(h);
}

export function isWildcard(host: string): boolean {
  const h = bareHost(host);
  return h === "0.0.0.0" || h === "::" || h === "0:0:0:0:0:0:0:0";
}

/** The host as it appears in a URL or a Host header: IPv6 in brackets. */
export function urlHost(host: string): string {
  const h = bareHost(host);
  return h.includes(":") ? `[${h}]` : h;
}

const HOST_RX = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const IPV6_RX = /^[0-9a-f:.]+$/;

function validHost(host: string): boolean {
  const h = bareHost(host);
  if (!h || h.length > 253) return false;
  return h.includes(":") ? IPV6_RX.test(h) : HOST_RX.test(h);
}

const nonEmpty = (v: string | undefined): boolean => typeof v === "string" && v.trim() !== "";

/** The host `gh` and the token variables know the API by: github.com, or the enterprise host `--api-url` names. */
export function apiHostname(apiUrl: string | undefined): string {
  if (!apiUrl) return "github.com";
  try {
    return ghHostname(githubUrls(apiUrl).webUrl);
  } catch {
    return ghHostname(apiUrl);
  }
}

/**
 * Whether the operator's own GitHub token for the API host is in the environment: GH_TOKEN or GITHUB_TOKEN for
 * github.com, GH_ENTERPRISE_TOKEN or GITHUB_ENTERPRISE_TOKEN for any other host (tokens.ts `tokenEnvNames`).
 */
export function hasOperatorToken(env: Env, hostname = "github.com"): boolean {
  return tokenEnvNames(hostname).some((name) => nonEmpty(env[name]));
}

/** GITHUBAI_ACCESS_KEY, trimmed, or null. Never printed by any caller. */
export function accessKeyOf(env: Env): string | null {
  const key = env.GITHUBAI_ACCESS_KEY?.trim();
  return key ? key : null;
}

/** Decide the mode and the auth of a `serve`, or refuse with the reason. */
export function planBind(input: BindInput): BindPlan {
  const host = bareHost(input.host ?? DEFAULT_HOST);
  if (!validHost(host)) {
    throw new BindRefusal(`--host must be an IP address or a host name, not "${(input.host ?? "").slice(0, 64)}"`);
  }
  const loopback = isLoopback(host);
  const wildcard = isWildcard(host);
  const asked = input.mode?.trim().toLowerCase();
  if (asked !== undefined && asked !== "" && !(SERVE_MODES as readonly string[]).includes(asked)) {
    throw new BindRefusal(`--mode must be one of ${SERVE_MODES.join(", ")}`);
  }
  if (input.demo && asked && asked !== "demo") {
    throw new BindRefusal(`--demo and --mode ${asked} disagree: pass one of them`);
  }
  const operatorToken = hasOperatorToken(input.env, apiHostname(input.apiUrl));
  const key = accessKeyOf(input.env);
  if (key !== null && (key.length < MIN_ACCESS_KEY || /\s/.test(key))) {
    throw new BindRefusal(
      `GITHUBAI_ACCESS_KEY must be at least ${MIN_ACCESS_KEY} characters with no white space (for example \`openssl rand -hex 32\`)`,
    );
  }
  const mode: ServeMode = input.demo
    ? "demo"
    : asked
      ? (asked as ServeMode)
      : loopback || operatorToken
        ? "local"
        : "byot";
  if (mode === "local" && !loopback && key === null) {
    throw new BindRefusal(
      `refusing to serve local mode on ${urlHost(host)}: the operator's GitHub token would act for anyone who can reach the port. ` +
        "Set GITHUBAI_ACCESS_KEY to require a key on every request, or pass --mode byot so each person connects their own token.",
    );
  }
  const launchToken = mode === "local" && loopback;
  const auth: AuthMode = launchToken ? "launch" : key !== null ? "access" : mode === "byot" ? "bearer" : "none";
  return { host, loopback, wildcard, mode, auth, launchToken, accessKey: key !== null, operatorToken };
}

/** A network interface address, as `os.networkInterfaces()` lists it. */
export interface InterfaceAddress {
  address: string;
  family: string | number;
  internal: boolean;
}

const EXTRA_RX = /^(?:\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::(?:\d{1,5}|\*))?$/;

/** Entries of `--allowed-host` and GITHUBAI_ALLOWED_HOSTS (comma or space separated), checked. */
export function extraHosts(flags: readonly string[], env: Env): string[] {
  const raw = [...flags, ...(env.GITHUBAI_ALLOWED_HOSTS ?? "").split(/[\s,]+/)];
  const out: string[] = [];
  for (const entry of raw) {
    const e = entry.trim().toLowerCase();
    if (!e) continue;
    if (!EXTRA_RX.test(e)) throw new BindRefusal(`an allowed host must be host or host:port, not "${e.slice(0, 64)}"`);
    // A bare name is reached without a port (a proxy on 80 or 443) or on any port.
    if (/:(?:\d{1,5}|\*)$/.test(e)) out.push(e);
    else out.push(e, `${e}:*`);
  }
  return out;
}

/**
 * The Host header values the core answers (the DNS-rebinding defence: a rebound name is refused with 421). The
 * loopback names on any port, the bound address, every interface address on a wildcard bind, and the extras.
 */
export function allowedHosts(plan: BindPlan, extras: readonly string[], interfaces: readonly InterfaceAddress[] = []) {
  const hosts = new Set<string>(["127.0.0.1:*", "localhost:*", "[::1]:*"]);
  if (!plan.loopback && !plan.wildcard) hosts.add(`${urlHost(plan.host)}:*`);
  if (plan.wildcard) {
    for (const a of interfaces) {
      const address = a.address.toLowerCase();
      // A link-local address carries a zone (fe80::1%en0) that no Host header names.
      if (a.internal || address.includes("%") || address.startsWith("fe80:")) continue;
      hosts.add(`${urlHost(address)}:*`);
    }
  }
  for (const e of extras) hosts.add(e);
  return [...hosts];
}

/** The address a person (or `--check`) opens: a wildcard bind is reached on 127.0.0.1. */
export function connectHost(plan: BindPlan): string {
  if (plan.wildcard) return plan.host.includes(":") ? "[::1]" : "127.0.0.1";
  return urlHost(plan.host);
}
