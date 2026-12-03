// How a request reaches the core. Every page calls api/client.ts; the client calls one of these, and never knows
// which answered (the hub's backend.ts mode() idea, with the core instead of a snapshot):
//
//   http         a tab served by `githubai serve` (or Vite's dev proxy): fetch to the same origin. The per-launch
//                key arrives once in the URL fragment (#key=…), moves to this tab's sessionStorage, leaves the
//                address bar, and rides every request as x-githubai-key. In bring-your-own-token mode the token the
//                person typed on Home rides as Authorization: Bearer, from this tab's sessionStorage only.
//   postMessage  the VS Code webview: no network at all (its CSP is connect-src 'none'). A request is a
//                githubai.request message to the extension host, which runs the same core in-process with the
//                editor's GitHub session; no message in either direction carries a token (packages/CONTRACTS.md).
//
// Neither transport ever logs, prints or persists beyond this tab a key or a token (constitution I4, I12).
import {
  API_HEADERS,
  BridgeOutboundSchema,
  type BridgePlatformRequest,
  type BridgeRequest,
} from "@bamr87/githubai-engine";
import type { Platform } from "../platform";
import { isWebUrl } from "../platform";

/** The subset of fetch the client uses: a path on the core, and the request. */
export type FetchLike = (path: string, init?: RequestInit) => Promise<Response>;

export type HostEvent = "refresh" | "session-changed";

/** The surface a transport names itself in `x-githubai-via`. */
export type Surface = "web" | "vscode";

export interface Transport {
  readonly kind: "http" | "postMessage";
  /**
   * The surface it names in `x-githubai-via`, a hint for the core's logs only: the `via` on plans and audit rows is
   * the core's own, from how the request authenticated (vscode, key, bearer or demo), never what a client says.
   */
  readonly via: Surface;
  fetch: FetchLike;
  /** What the host pushes outside a request (the webview only). */
  onEvent(handler: (event: HostEvent) => void): () => void;
}

// ---------------------------------------------------------------------------------------------------------
// http: a tab
// ---------------------------------------------------------------------------------------------------------

/** sessionStorage keys: this tab only, gone when it closes. Never localStorage. */
export const SESSION_KEYS = { key: "githubai.key", githubToken: "githubai.github_token" } as const;

type SessionStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function readSession(store: SessionStore | null, name: string): string {
  try {
    return store?.getItem(name) ?? "";
  } catch {
    return "";
  }
}

function writeSession(store: SessionStore | null, name: string, value: string | null): void {
  try {
    if (value) store?.setItem(name, value);
    else store?.removeItem(name);
  } catch {
    /* a window that refuses storage keeps the value for this page load only */
  }
}

/**
 * The launch key from a URL fragment: `#key=…` (or `#token=…`, `#access_key=…`). Returns the key and the fragment
 * with the key removed, so the address bar, the history entry and a copied link never keep it.
 */
export function readFragmentKey(hash: string): { key: string | null; rest: string } {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!raw) return { key: null, rest: "" };
  const params = new URLSearchParams(raw);
  const names = ["key", "token", "access_key"];
  // A fragment that carries no key (#main, a heading) is left exactly as it is.
  if (!names.some((name) => params.has(name))) return { key: null, rest: `#${raw}` };
  let key: string | null = null;
  for (const name of names) {
    const value = params.get(name);
    if (value && !key) key = value.trim();
    params.delete(name);
  }
  const rest = params.toString();
  return { key: key || null, rest: rest ? `#${rest}` : "" };
}

export interface HttpOptions {
  /** Where the core answers: '' for the page's own origin (the default). */
  base?: string;
  fetch?: typeof fetch;
  session?: SessionStore | null;
  /** The page's address, read once for the launch key; and the history to take it off the address bar. */
  location?: Pick<Location, "hash" | "pathname" | "search"> | null;
  history?: Pick<History, "replaceState" | "state"> | null;
}

export interface HttpTransport extends Transport {
  readonly kind: "http";
  /** The per-launch key or the operator's access key, typed by hand when the link did not carry it. */
  setAccessKey(value: string | null): void;
  hasAccessKey(): boolean;
  /** Bring-your-own-token mode: this tab's GitHub token, sent as a bearer and kept in this tab only. */
  setGithubToken(value: string | null): void;
  hasGithubToken(): boolean;
}

export function httpTransport(opts: HttpOptions = {}): HttpTransport {
  const g = globalThis as { sessionStorage?: SessionStore; location?: Location; history?: History };
  const base = (opts.base ?? "").replace(/\/+$/, "");
  const session = opts.session === undefined ? (g.sessionStorage ?? null) : opts.session;
  const loc = opts.location === undefined ? (g.location ?? null) : opts.location;
  const hist = opts.history === undefined ? (g.history ?? null) : opts.history;
  const doFetch = opts.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));

  if (loc?.hash) {
    const { key, rest } = readFragmentKey(loc.hash);
    if (key) {
      writeSession(session, SESSION_KEYS.key, key);
      try {
        hist?.replaceState(hist.state, "", `${loc.pathname}${loc.search}${rest}`);
      } catch {
        /* an address bar that cannot be rewritten still loses the key on the next navigation */
      }
    }
  }

  return {
    kind: "http",
    via: "web",
    async fetch(path, init = {}) {
      const headers = new Headers(init.headers);
      headers.set(API_HEADERS.via, "web");
      const key = readSession(session, SESSION_KEYS.key);
      if (key) headers.set(API_HEADERS.key, key);
      const token = readSession(session, SESSION_KEYS.githubToken);
      if (token) headers.set("Authorization", `Bearer ${token}`);
      if (init.body !== undefined && init.body !== null && !headers.has("Content-Type")) {
        headers.set("Content-Type", "application/json");
      }
      return doFetch(`${base}${path}`, { ...init, headers, credentials: "same-origin" });
    },
    onEvent: () => () => undefined,
    setAccessKey: (value) => writeSession(session, SESSION_KEYS.key, value?.trim() || null),
    hasAccessKey: () => Boolean(readSession(session, SESSION_KEYS.key)),
    setGithubToken: (value) =>
      writeSession(
        session,
        SESSION_KEYS.githubToken,
        (value ?? "")
          .trim()
          .replace(/^bearer\s+/i, "")
          .trim() || null,
      ),
    hasGithubToken: () => Boolean(readSession(session, SESSION_KEYS.githubToken)),
  };
}

// ---------------------------------------------------------------------------------------------------------
// postMessage: the VS Code webview (the zer0-CMS webview transport's pattern)
// ---------------------------------------------------------------------------------------------------------

/** Where messages go and come from: acquireVsCodeApi() and window in a webview, a fake in tests. */
export interface Port {
  post(message: unknown): void;
  listen(handler: (message: unknown) => void): () => void;
}

/** acquireVsCodeApi() may be called once per webview; the entry calls it and hands the result here. */
export function vscodePort(vscode: { postMessage(message: unknown): void }, win: Window = window): Port {
  return {
    post: (message) => vscode.postMessage(message),
    listen(handler) {
      const fn = (e: MessageEvent) => handler(e.data);
      win.addEventListener("message", fn);
      return () => win.removeEventListener("message", fn);
    },
  };
}

const BODILESS = new Set([101, 204, 205, 304]);
/** The request headers the host forwards to the core; it adds x-githubai-via itself and never a credential. */
const FORWARDED = ["Content-Type", "Accept", "If-None-Match"];

interface Reply {
  status: number;
  headers: Record<string, string>;
  body: string;
}

function unavailable(message: string, status = 504): Reply {
  return {
    status,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ error: { code: "unavailable", message, status } }),
  };
}

export interface PostMessageTransport extends Transport {
  readonly kind: "postMessage";
  /** openExternal and copy through the host (platform.ts). */
  readonly platform: Platform;
  close(): void;
}

export function postMessageTransport(port: Port, opts: { timeoutMs?: number } = {}): PostMessageTransport {
  const timeoutMs = opts.timeoutMs ?? 120_000;
  let next = 0;
  const replies = new Map<string, (reply: Reply) => void>();
  const results = new Map<string, (ok: boolean) => void>();
  const events = new Set<(event: HostEvent) => void>();

  const stop = port.listen((message) => {
    const parsed = BridgeOutboundSchema.safeParse(message);
    if (!parsed.success) return; // not ours (the feedback widget's, another extension's): ignored
    const m = parsed.data;
    if (m.type === "githubai.response") {
      replies.get(m.id)?.({ status: m.status, headers: m.headers, body: m.body });
      replies.delete(m.id);
    } else if (m.type === "githubai.platform.result") {
      results.get(m.id)?.(m.ok);
      results.delete(m.id);
    } else {
      for (const fn of events) fn(m.event);
    }
  });

  const id = (prefix: string) => `${prefix}${++next}`;

  const send = (message: BridgeRequest): Promise<Reply> =>
    new Promise<Reply>((resolve) => {
      const timer = setTimeout(() => {
        if (replies.delete(message.id)) resolve(unavailable("The editor did not answer in time."));
      }, timeoutMs);
      replies.set(message.id, (reply) => {
        clearTimeout(timer);
        resolve(reply);
      });
      port.post(message);
    });

  const platformCall = (request: BridgePlatformRequest): Promise<boolean> =>
    new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        if (results.delete(request.id)) resolve(false);
      }, timeoutMs);
      results.set(request.id, (ok) => {
        clearTimeout(timer);
        resolve(ok);
      });
      port.post(request);
    });

  return {
    kind: "postMessage",
    via: "vscode",
    async fetch(path, init = {}) {
      const method = (init.method ?? "GET").toUpperCase();
      if (method !== "GET" && method !== "POST") {
        const r = unavailable(`The editor bridge carries GET and POST only, not ${method}.`, 405);
        return new Response(r.body, { status: r.status, headers: r.headers });
      }
      const given = new Headers(init.headers);
      const headers: Record<string, string> = {};
      for (const name of FORWARDED) {
        const value = given.get(name);
        if (value !== null) headers[name] = value;
      }
      const body = typeof init.body === "string" ? init.body : undefined;
      if (body !== undefined && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
      const reply = await send({
        type: "githubai.request",
        id: id("r"),
        method,
        path,
        ...(Object.keys(headers).length ? { headers } : {}),
        ...(body !== undefined ? { body } : {}),
      });
      const status = reply.status >= 200 && reply.status <= 599 ? reply.status : 502;
      return new Response(BODILESS.has(status) ? null : reply.body, { status, headers: reply.headers });
    },
    onEvent(handler) {
      events.add(handler);
      return () => void events.delete(handler);
    },
    platform: {
      kind: "vscode",
      confirm: "host",
      openExternal: (url) =>
        isWebUrl(url)
          ? platformCall({ type: "githubai.platform", id: id("p"), op: "openExternal", url })
          : Promise.resolve(false),
      copy: (text) => platformCall({ type: "githubai.platform", id: id("p"), op: "copy", text }),
    },
    close: stop,
  };
}
