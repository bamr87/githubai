/**
 * The web guards (NFR3, constitution I10): a Host allowlist (421, the DNS-rebinding defence), an Origin check on
 * every request that is not a read (403), the per-launch token or the operator's access key on every /api request
 * (401, compared in constant time), and a Content-Security-Policy with the secure headers on every response.
 *
 * Ported from hub tools/console/app.py `ALLOWED_HOSTS` :112, `host_refusal` :135, `content_policy` :161,
 * `security_headers` :210 and `token_ok`/`require_token` :264-281 (the scheme and whitespace of a pasted value are
 * forgiven, the value never), and from app/relay/src/http.js `BASE_HEADERS` (nosniff, no referrer, no framing, no
 * caching of API answers).
 *
 * The guards read `deps.guards` on every request, so a host that learns its port after binding (`--port 0`) may
 * fill `allowedHosts` then.
 */
import { API_HEADERS } from "@bamr87/githubai-engine";
import type { MiddlewareHandler } from "hono";
import { errorBody } from "../errors";
import type { AppEnv, CoreContext } from "../http";
import type { GuardConfig } from "../types";

/** Requests under this prefix carry the launch token or access key. */
export const API_PREFIX = "/api/";

const READS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Image origins the page may show besides itself: GitHub's avatar host (inline data: URIs need no origin). */
export const AVATAR_ORIGINS: readonly string[] = ["https://avatars.githubusercontent.com"];

/** Headers every response carries (relay http.js BASE_HEADERS, hub security_headers). */
export const SECURE_HEADERS: Readonly<Record<string, string>> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "x-dns-prefetch-control": "off",
  // `interest-cohort` (FLoC) is retired: Chromium warns on every page that names it.
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
};

/** The policy of an /api answer: JSON loads nothing and is framed by nobody. */
export const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

/**
 * The page's policy (hub `content_policy`): every script is a bundled file, so `script-src 'self'` holds and an
 * injected script cannot run; styles keep 'unsafe-inline' for the components' style attributes, which admits no
 * script; the page talks to its own origin only (`connect-src 'self'`), is framed by nobody and sets no `<base>`
 * (`base-uri 'none'`, ADR 0008).
 */
export function pagePolicy(imgOrigins: readonly string[] = AVATAR_ORIGINS): string {
  const img = ["'self'", "data:", ...imgOrigins.filter((o) => /^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?$/.test(o))];
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    `img-src ${[...new Set(img)].join(" ")}`,
    "font-src 'self' data:",
    "connect-src 'self'",
    "manifest-src 'self'",
    "worker-src 'self'",
    "frame-ancestors 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join("; ");
}

// ---------------------------------------------------------------------------------------------------------
// Host
// ---------------------------------------------------------------------------------------------------------

/** The `host[:port]` a request was sent to: the Host header, else the URL's (no socket: VS Code, tests). */
export function requestHost(headerHost: string | undefined, url: string): string {
  const h = (headerHost ?? "").trim();
  if (h) return h.toLowerCase();
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return "";
  }
}

function splitHost(host: string): [name: string, port: string | null] {
  const v6 = /^(\[[0-9a-f:.]+\])(?::(\d{1,5}))?$/i.exec(host);
  if (v6) return [v6[1] as string, v6[2] ?? null];
  const m = /^([^:]+)(?::(\d{1,5}))?$/.exec(host);
  return m ? [m[1] as string, m[2] ?? null] : [host, null];
}

/**
 * Whether the core answers a request sent to `host`. An entry `name:port` matches that exactly, a bare `name`
 * matches the name sent with no port (80 or 443), and `name:*` matches the name on any port. Case is ignored.
 * An empty list answers nothing.
 */
export function hostAllowed(host: string, allowed: readonly string[]): boolean {
  if (!host) return false;
  const [name, port] = splitHost(host.toLowerCase());
  for (const raw of allowed) {
    const entry = String(raw).trim().toLowerCase();
    if (!entry) continue;
    const [eName, ePort] = splitHost(entry.endsWith(":*") ? entry.slice(0, -2) : entry);
    if (eName !== name) continue;
    if (entry.endsWith(":*")) return true;
    if ((ePort ?? null) === port) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------------------------------------
// Origin
// ---------------------------------------------------------------------------------------------------------

/**
 * Why a request that is not a read is refused for where it came from, or null. A browser names its page in
 * `Origin` on every such request: it must be this core's own host or one of `allowedOrigins`; `null` (a sandboxed
 * frame, a file) is refused. With no `Origin` (the CLI, the VS Code host, curl) a `Sec-Fetch-Site: cross-site`
 * still refuses.
 */
export function originRefusal(
  method: string,
  origin: string | undefined,
  fetchSite: string | undefined,
  host: string,
  allowedOrigins: readonly string[] = [],
): string | null {
  if (READS.has(method.toUpperCase())) return null;
  const o = (origin ?? "").trim();
  if (!o) {
    return (fetchSite ?? "").toLowerCase() === "cross-site" ? "a cross-site request may not write here" : null;
  }
  if (o === "null") return "a page with an opaque origin may not write here";
  const listed = allowedOrigins.map((x) => x.trim().replace(/\/+$/, "").toLowerCase());
  if (listed.includes(o.replace(/\/+$/, "").toLowerCase())) return null;
  let originHost: string;
  try {
    originHost = new URL(o).host.toLowerCase();
  } catch {
    return "the Origin header is not a URL";
  }
  return originHost === host ? null : `a page on ${o} may not write to this core`;
}

// ---------------------------------------------------------------------------------------------------------
// The launch token and the access key
// ---------------------------------------------------------------------------------------------------------

async function digest(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

/**
 * Whether `given` equals one of `expected`, compared as SHA-256 digests byte by byte without an early exit, so
 * neither the length nor a prefix leaks through timing (hub `token_ok`: `secrets.compare_digest`). Surrounding
 * whitespace is forgiven; the value is not.
 */
export async function keyMatches(
  given: string | null | undefined,
  expected: readonly (string | null | undefined)[],
): Promise<boolean> {
  const keys = expected.map((k) => (typeof k === "string" ? k.trim() : "")).filter(Boolean);
  if (!keys.length) return true;
  const value = typeof given === "string" ? given.trim() : "";
  const mine = await digest(value);
  let ok = 0;
  for (const key of keys) {
    const theirs = await digest(key);
    let diff = value ? 0 : 1;
    for (let i = 0; i < theirs.length; i++) diff |= (mine[i] ?? 0) ^ (theirs[i] ?? 0);
    ok |= diff === 0 ? 1 : 0;
  }
  return ok === 1;
}

/** The keys an /api request may present. */
export function expectedKeys(guards: GuardConfig): string[] {
  return [guards.launchToken, guards.accessKey].filter((k): k is string => typeof k === "string" && k.trim() !== "");
}

// ---------------------------------------------------------------------------------------------------------
// Middleware
// ---------------------------------------------------------------------------------------------------------

/** Secure headers and the CSP on every response, refusals and errors included. Registered first. */
export function secureHeaders(ctx: CoreContext): MiddlewareHandler<AppEnv> {
  let page: string | null = null;
  const policy = (): string => {
    if (page === null) {
      const extra: string[] = [];
      try {
        // A GitHub Enterprise Server shows avatars from its own host.
        const web = new URL(ctx.deps.github(null).webUrl);
        if (web.protocol === "https:") extra.push(web.origin);
      } catch {
        // No client yet, or no URL: GitHub's avatar host only.
      }
      page = pagePolicy([...AVATAR_ORIGINS, ...extra]);
    }
    return page;
  };
  return async (c, next) => {
    await next();
    const api = c.req.path.startsWith(API_PREFIX);
    const set = (headers: Headers): void => {
      for (const [k, v] of Object.entries(SECURE_HEADERS)) headers.set(k, v);
      headers.set("content-security-policy", api ? API_CSP : policy());
      if (api) headers.set("cache-control", "no-store");
    };
    try {
      set(c.res.headers);
    } catch {
      // A response with immutable headers (one passed through from a fetch): copy it, then set them.
      c.res = new Response(c.res.body, c.res);
      set(c.res.headers);
    }
  };
}

/**
 * The 421's message: the Host refused (as Host-header characters only, cut short) and the two ways an operator adds
 * a name: the `--allowed-host` flag and the GITHUBAI_ALLOWED_HOSTS variable (a server's name, or a TLS proxy's).
 */
export function misdirectedMessage(host: string): string {
  const shown = host.replace(/[^a-z0-9.:[\]_-]/gi, "").slice(0, 100) || "(none)";
  return (
    `this core does not answer for the host ${shown}: to serve it under that name, start githubai with ` +
    `--allowed-host ${shown} or set GITHUBAI_ALLOWED_HOSTS=${shown} (a list, comma-separated)`
  );
}

/** 421 for a Host the core does not answer (hub `guard_host`). */
export function hostGuard(ctx: CoreContext): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const host = requestHost(c.req.header("host"), c.req.url);
    if (!hostAllowed(host, ctx.deps.guards.allowedHosts)) {
      ctx.log.warn("refused a request for another host", { path: c.req.path });
      return c.json(errorBody("misdirected", misdirectedMessage(host)), 421);
    }
    await next();
    return undefined;
  };
}

/** 403 for a write from another origin. */
export function originGuard(ctx: CoreContext): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const host = requestHost(c.req.header("host"), c.req.url);
    const why = originRefusal(
      c.req.method,
      c.req.header("origin"),
      c.req.header("sec-fetch-site"),
      host,
      ctx.deps.guards.allowedOrigins ?? [],
    );
    if (why) {
      ctx.log.warn("refused a write from another origin", { path: c.req.path, method: c.req.method });
      return c.json(errorBody("forbidden", why), 403);
    }
    await next();
    return undefined;
  };
}

/** 401 for an /api request without the launch token or access key, when the host set one. */
export function keyGuard(ctx: CoreContext): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const expected = expectedKeys(ctx.deps.guards);
    if (expected.length && !(await keyMatches(c.req.header(API_HEADERS.key), expected))) {
      return c.json(
        errorBody(
          "unauthorized",
          "this core needs its launch token or access key: open the address `githubai serve` printed, or send x-githubai-key",
        ),
        401,
      );
    }
    await next();
    return undefined;
  };
}
