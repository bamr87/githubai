import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createGithubClient } from "../src/client";
import { scrubTokens, sha256Hex, tokenDigest, tokenKind } from "../src/token";
import { ghPath, githubUrls, hasDotSegment } from "../src/urls";

describe("tokenKind (hub github_link.py token_kind)", () => {
  it("names each documented prefix", () => {
    expect(tokenKind("ghp_test_xxx")).toBe("classic");
    expect(tokenKind("github_pat_test_xxx")).toBe("fine-grained");
    expect(tokenKind("gho_test_xxx")).toBe("oauth");
    expect(tokenKind("ghu_test_xxx")).toBe("app-user");
    expect(tokenKind("ghs_test_xxx")).toBe("installation");
  });

  it("says unknown for another shape and null for none", () => {
    expect(tokenKind("ghr_test_xxx")).toBe("unknown");
    expect(tokenKind("v1.0123456789abcdef")).toBe("unknown");
    expect(tokenKind("")).toBeNull();
    expect(tokenKind(null)).toBeNull();
    expect(tokenKind(undefined)).toBeNull();
  });
});

describe("digests", () => {
  it("is SHA-256 in lowercase hex", async () => {
    expect(await sha256Hex("ghp_test_xxx")).toBe(createHash("sha256").update("ghp_test_xxx").digest("hex"));
    expect(await sha256Hex("é")).toBe(createHash("sha256").update("é", "utf8").digest("hex"));
  });

  it("keys no token as anonymous and never returns the token", async () => {
    expect(await tokenDigest(null)).toBe("anonymous");
    const digest = await tokenDigest("ghp_test_xxx");
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(digest).not.toContain("ghp_");
  });
});

describe("scrubTokens", () => {
  it("redacts token shapes and Authorization values", () => {
    const text = scrubTokens(
      "a ghp_0123456789abcdefghijABCDEFGHIJ012345 b github_pat_11ABCDEFG0123456789_abcdefghijklmnop c Bearer abcdefghijklmnopqrstuvwxyz",
    );
    expect(text).toBe("a [redacted] b [redacted] c Bearer [redacted]");
    expect(scrubTokens("nothing secret here")).toBe("nothing secret here");
  });
});

describe("urls", () => {
  it("knows github.com, data residency and GHES layouts", () => {
    expect(githubUrls()).toEqual({
      apiUrl: "https://api.github.com",
      graphqlUrl: "https://api.github.com/graphql",
      webUrl: "https://github.com",
    });
    expect(githubUrls("https://github.com")).toEqual(githubUrls("https://api.github.com/"));
    expect(githubUrls("https://acme.ghe.com")).toEqual({
      apiUrl: "https://api.acme.ghe.com",
      graphqlUrl: "https://api.acme.ghe.com/graphql",
      webUrl: "https://acme.ghe.com",
    });
    expect(githubUrls("https://ghe.example.com/api/v3")).toEqual({
      apiUrl: "https://ghe.example.com/api/v3",
      graphqlUrl: "https://ghe.example.com/api/graphql",
      webUrl: "https://ghe.example.com",
    });
    expect(githubUrls("http://localhost:8080/github")).toEqual({
      apiUrl: "http://localhost:8080/github/api/v3",
      graphqlUrl: "http://localhost:8080/github/api/graphql",
      webUrl: "http://localhost:8080/github",
    });
    expect(githubUrls("https://api.github.example").webUrl).toBe("https://github.example");
    expect(githubUrls("https://api.github.com", "https://web.example/").webUrl).toBe("https://web.example");
  });

  it("refuses a base with credentials, a query or another scheme", () => {
    expect(() => githubUrls("https://user:pw@ghe.example.com")).toThrow(TypeError);
    expect(() => githubUrls("https://ghe.example.com/?x=1")).toThrow(TypeError);
    expect(() => githubUrls("file:///etc")).toThrow(TypeError);
    expect(() => githubUrls("not a url")).toThrow(TypeError);
  });

  it("refuses a plain-http API base unless it is loopback: the token would travel in the clear", () => {
    for (const base of ["http://ghe.corp.example", "http://ghe.corp.example/api/v3", "http://10.0.0.5:8080"]) {
      expect(() => githubUrls(base), base).toThrow(/must be https/);
    }
    for (const base of ["http://localhost:8080", "http://127.0.0.1:4584", "http://[::1]:9000/api/v3"]) {
      expect(githubUrls(base).apiUrl, base).toMatch(/^http:\/\//);
    }
    expect(createGithubClient({ tokenProvider: async () => null, apiUrl: "http://127.0.0.1:9/api/v3" }).apiUrl).toBe(
      "http://127.0.0.1:9/api/v3",
    );
    expect(() => createGithubClient({ tokenProvider: async () => null, apiUrl: "http://ghe.corp.example" })).toThrow(
      TypeError,
    );
  });

  it("encodes every path value and refuses one that climbs", () => {
    expect(ghPath`/repos/${"acme"}/${"web"}/issues/${12}`).toBe("/repos/acme/web/issues/12");
    expect(ghPath`/repos/o/r/labels/${"good first issue"}`).toBe("/repos/o/r/labels/good%20first%20issue");
    expect(ghPath`/repos/${"a/b"}/r`).toBe("/repos/a%2Fb/r");
    expect(() => ghPath`/repos/${".."}/r`).toThrow(TypeError);
    expect(() => ghPath`/repos/${""}/r`).toThrow(TypeError);
    expect(hasDotSegment("/repos/a/./b")).toBe(true);
    expect(hasDotSegment("/repos/a/.github")).toBe(false);
    expect(hasDotSegment("/repos/a/b?x=../y")).toBe(false);
  });
});
