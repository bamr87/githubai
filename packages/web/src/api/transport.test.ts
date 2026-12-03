// The transports carry a request to the core and nothing else: the http one takes the launch key out of the URL
// fragment into this tab's sessionStorage and off the address bar, and sends the BYOT token only once the person gave
// one; the postMessage one never carries a key or a token in any message, ignores messages that are not the bridge's,
// and answers a request the host never answers (constitution I4, packages/CONTRACTS.md "The VS Code bridge").
import { describe, expect, it, vi } from "vitest";
import { httpTransport, type Port, postMessageTransport, readFragmentKey, SESSION_KEYS } from "./transport";

function memoryStore(seed: Record<string, string> = {}) {
  const data = new Map(Object.entries(seed));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

function recorder() {
  const seen: { url: string; headers: Headers; init: RequestInit }[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    seen.push({ url: String(input), headers: new Headers(init.headers), init });
    return new Response("{}", { status: 200 });
  });
  return { seen, fetch: fetch as unknown as typeof globalThis.fetch };
}

describe("readFragmentKey", () => {
  it("takes the key and leaves the rest of the fragment", () => {
    expect(readFragmentKey("#key=abc123")).toEqual({ key: "abc123", rest: "" });
    expect(readFragmentKey("#key=abc&view=all")).toEqual({ key: "abc", rest: "#view=all" });
    expect(readFragmentKey("#token=t0k")).toEqual({ key: "t0k", rest: "" });
    expect(readFragmentKey("#access_key=k")).toEqual({ key: "k", rest: "" });
  });

  it("finds nothing in an empty or keyless fragment", () => {
    expect(readFragmentKey("")).toEqual({ key: null, rest: "" });
    expect(readFragmentKey("#main")).toEqual({ key: null, rest: "#main" });
  });
});

describe("the http transport", () => {
  it("moves the launch key from the fragment to sessionStorage and off the address bar", () => {
    const session = memoryStore();
    const history = { state: null, replaceState: vi.fn() };
    httpTransport({
      session,
      history,
      location: { hash: "#key=launch-123", pathname: "/repos", search: "?workspace=acme" },
    });
    expect(session.data.get(SESSION_KEYS.key)).toBe("launch-123");
    expect(history.replaceState).toHaveBeenCalledWith(null, "", "/repos?workspace=acme");
  });

  it("sends the key and the surface on every request, and the GitHub token only once one is given", async () => {
    const session = memoryStore({ [SESSION_KEYS.key]: "launch-123" });
    const net = recorder();
    const t = httpTransport({ session, fetch: net.fetch, location: null, history: null });
    await t.fetch("/api/v1/session");
    const first = net.seen[0];
    expect(first?.url).toBe("/api/v1/session");
    expect(first?.headers.get("x-githubai-key")).toBe("launch-123");
    expect(first?.headers.get("x-githubai-via")).toBe("web");
    expect(first?.headers.get("authorization")).toBeNull();
    expect(t.hasGithubToken()).toBe(false);

    t.setGithubToken("Bearer ghp_test_xxx ");
    expect(session.data.get(SESSION_KEYS.githubToken)).toBe("ghp_test_xxx");
    await t.fetch("/api/v1/repos?workspace=acme");
    expect(net.seen[1]?.headers.get("authorization")).toBe("Bearer ghp_test_xxx");
    expect(net.seen[1]?.url).not.toContain("ghp_test_xxx");

    t.setGithubToken(null);
    expect(t.hasGithubToken()).toBe(false);
    await t.fetch("/api/v1/session");
    expect(net.seen[2]?.headers.get("authorization")).toBeNull();
  });

  it("marks a JSON body and keeps the same origin", async () => {
    const net = recorder();
    const t = httpTransport({
      session: memoryStore(),
      fetch: net.fetch,
      location: null,
      history: null,
      base: "http://127.0.0.1:4400/",
    });
    await t.fetch("/api/v1/plans", { method: "POST", body: "{}" });
    expect(net.seen[0]?.url).toBe("http://127.0.0.1:4400/api/v1/plans");
    expect(net.seen[0]?.headers.get("content-type")).toBe("application/json");
    expect(net.seen[0]?.init.credentials).toBe("same-origin");
  });

  it("keeps working, without storage, in a window that refuses it", async () => {
    const refusing = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {
        throw new Error("SecurityError");
      },
    };
    const net = recorder();
    const t = httpTransport({
      session: refusing,
      fetch: net.fetch,
      location: { hash: "#key=x", pathname: "/", search: "" },
      history: null,
    });
    expect(() => t.setAccessKey("k")).not.toThrow();
    await t.fetch("/health");
    expect(net.seen[0]?.headers.get("x-githubai-key")).toBeNull();
  });
});

function fakePort() {
  const posted: unknown[] = [];
  let handler: ((m: unknown) => void) | null = null;
  const port: Port = {
    post: (m) => void posted.push(m),
    listen: (h) => {
      handler = h;
      return () => {
        handler = null;
      };
    },
  };
  return { port, posted, reply: (m: unknown) => handler?.(m) };
}

describe("the postMessage transport", () => {
  it("sends a request as a bridge message and answers with the host's response", async () => {
    const { port, posted, reply } = fakePort();
    const t = postMessageTransport(port);
    const pending = t.fetch("/api/v1/plans", {
      method: "POST",
      body: '{"action":"run.cancel"}',
      headers: { Authorization: "Bearer ghp_test_xxx", "x-githubai-key": "launch-123", Accept: "application/json" },
    });
    expect(posted).toHaveLength(1);
    const msg = posted[0] as {
      type: string;
      id: string;
      method: string;
      path: string;
      headers: Record<string, string>;
      body: string;
    };
    expect(msg).toMatchObject({
      type: "githubai.request",
      method: "POST",
      path: "/api/v1/plans",
      body: '{"action":"run.cancel"}',
    });
    expect(msg.headers).toEqual({ Accept: "application/json", "Content-Type": "application/json" });
    expect(JSON.stringify(posted)).not.toMatch(/ghp_test_xxx|launch-123|authorization|x-githubai-key/i);
    reply({
      type: "githubai.response",
      id: msg.id,
      status: 201,
      headers: { "content-type": "application/json" },
      body: '{"ok":true}',
    });
    const res = await pending;
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ ok: true });
    expect(t.via).toBe("vscode");
  });

  it("ignores a message that is not the bridge's, and one for another request", async () => {
    const { port, posted, reply } = fakePort();
    const t = postMessageTransport(port, { timeoutMs: 50 });
    const pending = t.fetch("/api/v1/session");
    const { id } = posted[0] as { id: string };
    reply({ type: "fleet-feedback:file", issue: {} });
    reply({ type: "githubai.response", id: "nope", status: 200, headers: {}, body: "{}" });
    reply("not even an object");
    reply({ type: "githubai.response", id, status: 200, headers: {}, body: '{"connected":true}' });
    expect(await (await pending).json()).toEqual({ connected: true });
  });

  it("answers 504 when the host never does, and refuses a method the bridge does not carry", async () => {
    const { port } = fakePort();
    const t = postMessageTransport(port, { timeoutMs: 10 });
    const res = await t.fetch("/api/v1/session");
    expect(res.status).toBe(504);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("unavailable");
    expect((await t.fetch("/api/v1/plans", { method: "DELETE" })).status).toBe(405);
  });

  it("asks the host to open a web link or copy text, and never a link that is not http(s)", async () => {
    const { port, posted, reply } = fakePort();
    const t = postMessageTransport(port);
    const opening = t.platform.openExternal("https://github.com/acme/web");
    const msg = posted[0] as { id: string; op: string; url: string; type: string };
    expect(msg).toMatchObject({ type: "githubai.platform", op: "openExternal", url: "https://github.com/acme/web" });
    reply({ type: "githubai.platform.result", id: msg.id, ok: true });
    expect(await opening).toBe(true);
    expect(await t.platform.openExternal("javascript:alert(1)")).toBe(false);
    expect(posted).toHaveLength(1);
    const copying = t.platform.copy("acme/web#12");
    const copy = posted[1] as { id: string; op: string; text: string };
    expect(copy).toMatchObject({ op: "copy", text: "acme/web#12" });
    reply({ type: "githubai.platform.result", id: copy.id, ok: false, error: "denied" });
    expect(await copying).toBe(false);
    expect(t.platform.confirm).toBe("host");
  });

  it("passes the host's events on", () => {
    const { port, reply } = fakePort();
    const t = postMessageTransport(port);
    const seen: string[] = [];
    const off = t.onEvent((e) => seen.push(e));
    reply({ type: "githubai.event", event: "session-changed" });
    off();
    reply({ type: "githubai.event", event: "refresh" });
    expect(seen).toEqual(["session-changed"]);
  });
});
