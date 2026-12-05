/**
 * The redactor (constitution I12, NFR12): token shapes as the hub's core_auth.py `_scrub` and gh_projects.py `redact`
 * catch them, Authorization values written out, secrets by value, credential-named fields at any depth, and a logger
 * that redacts before anything is written.
 */
import { describe, expect, it } from "vitest";
import {
  describeError,
  isCredentialKey,
  type Logger,
  REDACTED,
  redact,
  redactingLogger,
  redactValue,
} from "../src/index";

describe("redact", () => {
  it("every documented GitHub token prefix, whatever the length (core_auth.py _SCRUB_RX)", () => {
    for (const token of [
      "ghp_0123456789abcdefghijABCDEFGHIJ012345",
      "gho_shortbutreal",
      "ghu_x1",
      "ghs_InstallationToken_with_underscores",
      "ghr_refresh0123456789",
      "github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz",
      "ghp_test_xxx",
    ]) {
      const out = redact(`before ${token} after`);
      expect(out, token).toBe(`before ${REDACTED} after`);
    }
  });

  it("API keys spelled sk-… of a key's length, and not ordinary words", () => {
    expect(redact("key sk-ant-api03-abcdefghijklmnop end")).toBe(`key ${REDACTED} end`);
    expect(redact("uses sk-learn for models")).toBe("uses sk-learn for models");
  });

  it("Authorization values written out, and nothing that merely mentions a token", () => {
    expect(redact("Authorization: Bearer abc.def-123_456")).toBe(`Authorization: Bearer ${REDACTED}`);
    expect(redact("authorization: basic dXNlcjpwYXNzd29yZA==")).toBe(`authorization: basic ${REDACTED}`);
    expect(redact("token 0123456789abcdefghij0123")).toBe(`token ${REDACTED}`);
    expect(redact("the token provider returned nothing")).toBe("the token provider returned nothing");
    expect(redact("token kind classic, token source gh")).toBe("token kind classic, token source gh");
  });

  it("secrets by value, longest first, and never a short one", () => {
    const launch = "launch-0f1e2d3c4b5a";
    expect(redact(`open http://127.0.0.1:4400/#key=${launch}`, [launch])).toBe(
      `open http://127.0.0.1:4400/#key=${REDACTED}`,
    );
    expect(redact("abc-long-secret and abc", ["abc", "abc-long-secret"])).toBe(`${REDACTED} and abc`);
    expect(redact("a.b*c(d)+e?[f]", ["a.b*c(d)+e?[f]"])).toBe(REDACTED);
    expect(redact("plain text", [null, undefined, "", "  "])).toBe("plain text");
  });

  it("leaves ordinary text alone", () => {
    const text = "Re-run the failed jobs of run 90008 in acme/web (attempt 1, concluded failure)";
    expect(redact(text)).toBe(text);
  });
});

describe("redactValue", () => {
  it("credential-named fields at any depth, strings everywhere, the rest kept", () => {
    const out = redactValue(
      {
        Authorization: "Bearer abc",
        headers: { cookie: "s=1", "x-githubai-key": "launch-xyz", accept: "application/json" },
        nested: [{ access_token: "ya29.abc", note: "uses ghp_abcdefghij0123456789" }],
        token: { kind: "classic", source: "gh" },
        count: 3,
        ok: true,
        missing: null,
      },
      ["launch-xyz"],
    );
    expect(out).toEqual({
      Authorization: REDACTED,
      headers: { cookie: REDACTED, "x-githubai-key": REDACTED, accept: "application/json" },
      nested: [{ access_token: REDACTED, note: `uses ${REDACTED}` }],
      token: { kind: "classic", source: "gh" },
      count: 3,
      ok: true,
      missing: null,
    });
  });

  it("errors become their name and redacted message; cycles stop", () => {
    const err = new Error("failed with ghp_abcdefghij0123456789");
    expect(redactValue({ err })).toEqual({ err: { name: "Error", message: `failed with ${REDACTED}` } });
    const loop: Record<string, unknown> = { a: 1 };
    loop.self = loop;
    expect(redactValue(loop)).toEqual({ a: 1, self: REDACTED });
  });

  it("names a credential field by its name", () => {
    for (const k of ["authorization", "Cookie", "token", "access_key", "apiKey", "client_secret", "refresh_token"]) {
      expect(isCredentialKey(k), k).toBe(true);
    }
    for (const k of ["key", "kind", "token_kind", "texts_sha256", "plan_id", "target"]) {
      expect(isCredentialKey(k), k).toBe(false);
    }
  });
});

describe("redactingLogger", () => {
  it("redacts the message and every field before the host's logger sees them", () => {
    const seen: unknown[] = [];
    const host: Logger = {
      debug: (m, f) => seen.push(["debug", m, f]),
      info: (m, f) => seen.push(["info", m, f]),
      warn: (m, f) => seen.push(["warn", m, f]),
      error: (m, f) => seen.push(["error", m, f]),
    };
    let secret = "first-secret-value";
    const log = redactingLogger(host, () => [secret]);
    log.info(`made with ${secret}`, { authorization: "Bearer x", path: `/a/${secret}` });
    secret = "second-secret-value";
    log.warn("later", { note: "second-secret-value" });
    log.debug("plain");
    log.error("gho_abcdef0123456789 failed");
    expect(seen).toEqual([
      ["info", `made with ${REDACTED}`, { authorization: REDACTED, path: `/a/${REDACTED}` }],
      ["warn", "later", { note: REDACTED }],
      ["debug", "plain", undefined],
      ["error", `${REDACTED} failed`, undefined],
    ]);
  });

  it("a logger that throws does not fail the caller", () => {
    const log = redactingLogger({
      debug: () => {
        throw new Error("disk full");
      },
      info: () => {},
      warn: () => {},
      error: () => {},
    });
    expect(() => log.debug("x")).not.toThrow();
  });

  it("describeError keeps the name and a redacted message, never the stack", () => {
    const err = new TypeError("bad ghp_abcdefghijklmnop0123");
    expect(describeError(err)).toBe(`TypeError: bad ${REDACTED}`);
    expect(describeError("with secret-value-1", ["secret-value-1"])).toBe(`with ${REDACTED}`);
  });
});
