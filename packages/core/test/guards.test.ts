/**
 * The web guards (NFR3; rebuild plan P0 acceptance 5): a foreign Host gets 421, a request without the launch token
 * 401, a cross-origin write 403, and every response, refusals included, carries the CSP and the secure headers.
 * Cases ported from hub tools/console/test_console.py `test_http_refuses_a_rebound_host` and
 * `test_console_token_is_checked_leniently_on_form_strictly_on_value`.
 */
import { ErrorBodySchema } from "@bamr87/githubai-engine";
import { describe, expect, it } from "vitest";
import {
  API_CSP,
  hostAllowed,
  keyMatches,
  MAX_BODY_BYTES,
  originRefusal,
  pagePolicy,
  SECURE_HEADERS,
} from "../src/index";
import { ACCESS, HOST, LAUNCH, makeHost } from "./helpers";

describe("the Host allowlist (421)", () => {
  it("refuses a rebound hostname on every route, read or write", async () => {
    const host = makeHost();
    for (const evil of ["evil.attacker.com", "rebind.example", "127.0.0.1.evil.example:4400", "127.0.0.1:4401"]) {
      for (const [method, path] of [
        ["GET", "/health"],
        ["GET", "/api/v1/session"],
        ["POST", "/api/v1/plans"],
        ["GET", "/"],
      ] as const) {
        const res = await host.call(path, { method, host: evil });
        expect(res.status, `${method} ${path} as ${evil}`).toBe(421);
        const body = ErrorBodySchema.parse(await res.json());
        expect(body.error.code).toBe("misdirected");
      }
    }
  });

  it("names the refused host and both ways to allow it: --allowed-host and GITHUBAI_ALLOWED_HOSTS", async () => {
    const host = makeHost();
    const res = await host.call("/health", { host: "githubai.example.com" });
    expect(res.status).toBe(421);
    const { message } = ErrorBodySchema.parse(await res.json()).error;
    expect(message).toContain("githubai.example.com");
    expect(message).toContain("--allowed-host githubai.example.com");
    expect(message).toContain("GITHUBAI_ALLOWED_HOSTS=githubai.example.com");
    expect(message).not.toContain("the address it printed");
    // What the Host header held is shown as host characters only.
    const odd = await host.app.request(`http://${HOST}/health`, { headers: { host: "evil.example<script>" } });
    expect(ErrorBodySchema.parse(await odd.json()).error.message).not.toContain("<");
  });

  it("answers its own names, case and all", async () => {
    const host = makeHost();
    for (const h of ["127.0.0.1:4400", "LOCALHOST", "localhost"]) {
      expect((await host.call("/health", { host: h })).status, h).toBe(200);
    }
  });

  it("matches host:port exactly, a bare name without a port, and name:* on any port", () => {
    expect(hostAllowed("127.0.0.1:4400", ["127.0.0.1:4400"])).toBe(true);
    expect(hostAllowed("127.0.0.1:4401", ["127.0.0.1:4400"])).toBe(false);
    expect(hostAllowed("127.0.0.1", ["127.0.0.1:4400"])).toBe(false);
    expect(hostAllowed("githubai.example", ["githubai.example"])).toBe(true);
    expect(hostAllowed("githubai.example:8443", ["githubai.example"])).toBe(false);
    expect(hostAllowed("localhost:51234", ["localhost:*"])).toBe(true);
    expect(hostAllowed("[::1]:4400", ["[::1]:4400"])).toBe(true);
    expect(hostAllowed("[::1]:4400", ["[::1]:*"])).toBe(true);
    expect(hostAllowed("", ["localhost"])).toBe(false);
    expect(hostAllowed("localhost", [])).toBe(false);
  });

  it("reads the allowlist live, so a host can add its port after binding", async () => {
    const host = makeHost();
    expect((await host.call("/health", { host: "127.0.0.1:51234" })).status).toBe(421);
    host.deps.guards.allowedHosts.push("127.0.0.1:51234");
    expect((await host.call("/health", { host: "127.0.0.1:51234" })).status).toBe(200);
  });

  it("with no Host header (VS Code, no socket) reads the URL's host", async () => {
    const host = makeHost({ guards: { allowedHosts: ["githubai.vscode"] } });
    const ok = await host.app.request("http://githubai.vscode/health");
    expect(ok.status).toBe(200);
    const no = await host.app.request("http://elsewhere.example/health");
    expect(no.status).toBe(421);
  });
});

describe("the launch token and the access key (401)", () => {
  it("every /api request needs the key; /health does not", async () => {
    const host = makeHost();
    for (const path of ["/api/v1/session", "/api/v1/repos?workspace=acme", "/api/v1/openapi.json", "/api/v1/nope"]) {
      const res = await host.call(path, { key: null });
      expect(res.status, path).toBe(401);
      expect(ErrorBodySchema.parse(await res.json()).error.code).toBe("unauthorized");
    }
    expect((await host.call("/health", { key: null })).status).toBe(200);
  });

  it("forgives surrounding whitespace, never the value", async () => {
    const host = makeHost();
    for (const good of [LAUNCH, `  ${LAUNCH}  `]) {
      expect((await host.call("/api/v1/session", { key: good })).status, JSON.stringify(good)).toBe(200);
    }
    for (const bad of ["", LAUNCH.slice(0, -1), `${LAUNCH}x`, LAUNCH.toUpperCase(), `Bearer ${LAUNCH}`]) {
      expect((await host.call("/api/v1/session", { key: bad })).status, JSON.stringify(bad)).toBe(401);
    }
  });

  it("the launch token never rides as a bearer or a query parameter", async () => {
    const host = makeHost();
    const res = await host.call(`/api/v1/session?key=${LAUNCH}`, {
      key: null,
      headers: { authorization: `Bearer ${LAUNCH}` },
    });
    expect(res.status).toBe(401);
  });

  it("an access key works where the host set one, beside the launch token", async () => {
    const host = makeHost({ guards: { launchToken: undefined, accessKey: ACCESS } });
    expect((await host.call("/api/v1/session", { key: ACCESS })).status).toBe(200);
    expect((await host.call("/api/v1/session", { key: LAUNCH })).status).toBe(401);
    expect((await host.call("/api/v1/session", { key: null })).status).toBe(401);
  });

  it("a host with neither (the in-process VS Code core) needs no key", async () => {
    const host = makeHost({ mode: "vscode", guards: { launchToken: undefined } });
    expect((await host.call("/api/v1/session", { key: null })).status).toBe(200);
  });

  it("compares in constant time over digests", async () => {
    expect(await keyMatches("abc-key-123", ["abc-key-123"])).toBe(true);
    expect(await keyMatches("abc-key-124", ["abc-key-123"])).toBe(false);
    expect(await keyMatches("", ["abc-key-123"])).toBe(false);
    expect(await keyMatches(null, ["abc-key-123"])).toBe(false);
    expect(await keyMatches("second", ["first", "second"])).toBe(true);
    expect(await keyMatches(undefined, [])).toBe(true);
  });
});

describe("the Origin check on writes (403)", () => {
  it("refuses a cross-origin POST, before the key is even read", async () => {
    const host = makeHost();
    for (const origin of ["https://evil.example", "http://127.0.0.1:4401", "null"]) {
      const res = await host.call("/api/v1/plans", {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: "{}",
      });
      expect(res.status, origin).toBe(403);
      expect(ErrorBodySchema.parse(await res.json()).error.code).toBe("forbidden");
    }
  });

  it("allows its own origin and the listed ones", async () => {
    const host = makeHost({ guards: { allowedOrigins: ["http://localhost:5173"] } });
    for (const origin of [`http://${HOST}`, "http://localhost:5173"]) {
      const res = await host.call("/api/v1/plans", {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: "{}",
      });
      // Past the guard: the body is refused for what it is, not where it came from.
      expect(res.status, origin).toBe(400);
    }
  });

  it("a cross-origin GET is a read and passes; a cross-site write with no Origin does not", async () => {
    const host = makeHost();
    expect((await host.call("/api/v1/session", { headers: { origin: "https://evil.example" } })).status).toBe(200);
    const res = await host.call("/api/v1/plans", {
      method: "POST",
      headers: { "sec-fetch-site": "cross-site", "content-type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(403);
  });

  it("the rule itself", () => {
    expect(originRefusal("GET", "https://evil.example", undefined, HOST)).toBeNull();
    expect(originRefusal("POST", undefined, undefined, HOST)).toBeNull();
    expect(originRefusal("POST", `http://${HOST}`, "same-origin", HOST)).toBeNull();
    expect(originRefusal("DELETE", "https://evil.example", undefined, HOST)).toMatch(/may not write/);
    expect(originRefusal("POST", "not a url", undefined, HOST)).toMatch(/not a URL/);
    expect(originRefusal("PUT", "https://ok.example/", undefined, HOST, ["https://ok.example"])).toBeNull();
  });
});

describe("the CSP and the secure headers", () => {
  const expectSecure = (res: Response, csp: string) => {
    for (const [k, v] of Object.entries(SECURE_HEADERS)) expect(res.headers.get(k), k).toBe(v);
    expect(res.headers.get("content-security-policy")).toBe(csp);
  };

  it("every answer carries them: success, 401, 403, 404, 421", async () => {
    const host = makeHost();
    const page = pagePolicy(["https://avatars.githubusercontent.com", "https://github.example"]);
    const ok = await host.call("/api/v1/session");
    expectSecure(ok, API_CSP);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expectSecure(await host.call("/api/v1/session", { key: null }), API_CSP);
    expectSecure(await host.call("/api/v1/nope"), API_CSP);
    expectSecure(
      await host.call("/api/v1/plans", { method: "POST", headers: { origin: "https://evil.example" } }),
      API_CSP,
    );
    expectSecure(await host.call("/health", { host: "evil.example" }), page);
    expectSecure(await host.call("/"), page);
  });

  it("names no retired feature in Permissions-Policy (Chromium warns on interest-cohort)", async () => {
    const policy = (await makeHost().call("/")).headers.get("permissions-policy") ?? "";
    expect(policy).toContain("camera=()");
    expect(policy).not.toContain("interest-cohort");
  });

  it("the page policy: scripts and connections to itself only, never framed", () => {
    const csp = pagePolicy();
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("img-src 'self' data: https://avatars.githubusercontent.com");
    expect(csp).not.toMatch(/unsafe-eval|script-src[^;]*unsafe-inline/);
    // Only plain https origins reach img-src.
    expect(pagePolicy(["https://ghe.example.com", "javascript:alert(1)", "http://plain.example"])).not.toMatch(
      /javascript|http:\/\/plain/,
    );
  });

  it("a static route the host adds after createApp gets the page policy too", async () => {
    const host = makeHost();
    host.app.get("/index.html", (c) => c.html("<!doctype html><title>githubai</title>"));
    const res = await host.call("/index.html");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toContain("script-src 'self'");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("cache-control")).toBeNull();
  });
});

describe("the body limit", () => {
  it("413 for a body over the limit", async () => {
    const host = makeHost();
    const res = await host.call("/api/v1/plans", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pad: "x".repeat(MAX_BODY_BYTES) }),
    });
    expect(res.status).toBe(413);
    expect(ErrorBodySchema.parse(await res.json()).error.code).toBe("bad_request");
  });
});
