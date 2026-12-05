/**
 * Where `githubai serve` may listen and in which mode (constitution I10, NFR3; plan P0 acceptance 5): loopback by
 * default with a per-launch token, bring-your-own-token on a network bind, a network bind in local mode refused
 * without GITHUBAI_ACCESS_KEY, and the access key never in any output.
 */
import { describe, expect, it } from "vitest";
import {
  allowedHosts,
  BindRefusal,
  connectHost,
  extraHosts,
  isLoopback,
  isWildcard,
  planBind,
  urlHost,
} from "../src/bind";
import { main } from "../src/main";

const KEY = "access-test-0a1b2c3d4e5f60718293";
const TOKEN = "ghp_test_OperatorToken0123456789abcd";

function capture(env: Record<string, string | undefined> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: { env, stdout: (t: string) => void out.push(t), stderr: (t: string) => void err.push(t) },
    out,
    err,
    all: () => [...out, ...err].join(""),
  };
}

describe("loopback and wildcard addresses", () => {
  it.each(["127.0.0.1", "127.1.2.3", "::1", "[::1]", "localhost", "LOCALHOST", " 127.0.0.1 "])(
    "%s is loopback",
    (host) => {
      expect(isLoopback(host)).toBe(true);
    },
  );
  it.each(["0.0.0.0", "::", "192.168.1.5", "10.0.0.1", "example.com", "128.0.0.1", "127.0.0.256"])(
    "%s is not loopback",
    (host) => {
      expect(isLoopback(host)).toBe(false);
    },
  );
  it("knows the wildcard addresses", () => {
    expect(isWildcard("0.0.0.0")).toBe(true);
    expect(isWildcard("::")).toBe(true);
    expect(isWildcard("[::]")).toBe(true);
    expect(isWildcard("127.0.0.1")).toBe(false);
  });
  it("brackets IPv6 in a URL", () => {
    expect(urlHost("::1")).toBe("[::1]");
    expect(urlHost("[::1]")).toBe("[::1]");
    expect(urlHost("127.0.0.1")).toBe("127.0.0.1");
  });
});

describe("the mode", () => {
  it("defaults to local with a launch token on loopback", () => {
    const plan = planBind({ env: {} });
    expect(plan).toMatchObject({ host: "127.0.0.1", loopback: true, mode: "local", auth: "launch", launchToken: true });
  });

  it("defaults to bring-your-own-token on a network bind with no operator token", () => {
    const plan = planBind({ host: "0.0.0.0", env: {} });
    expect(plan).toMatchObject({ mode: "byot", auth: "bearer", launchToken: false, accessKey: false, wildcard: true });
  });

  it("refuses a network bind with the operator's token and no access key, naming the fix", () => {
    expect(() => planBind({ host: "0.0.0.0", env: { GH_TOKEN: TOKEN } })).toThrow(BindRefusal);
    expect(() => planBind({ host: "0.0.0.0", env: { GITHUB_TOKEN: TOKEN } })).toThrow(/GITHUBAI_ACCESS_KEY/);
    expect(() => planBind({ host: "192.168.1.5", mode: "local", env: {} })).toThrow(/--mode byot/);
  });

  it("serves local mode on a network bind behind the access key", () => {
    const plan = planBind({ host: "0.0.0.0", env: { GH_TOKEN: TOKEN, GITHUBAI_ACCESS_KEY: KEY } });
    expect(plan).toMatchObject({ mode: "local", auth: "access", launchToken: false, accessKey: true });
  });

  it("lets demo and an explicit bring-your-own-token mode bind anywhere", () => {
    expect(planBind({ host: "0.0.0.0", demo: true, env: { GH_TOKEN: TOKEN } })).toMatchObject({
      mode: "demo",
      auth: "none",
    });
    expect(planBind({ host: "0.0.0.0", mode: "byot", env: { GH_TOKEN: TOKEN } })).toMatchObject({
      mode: "byot",
      auth: "bearer",
    });
  });

  it("requires the access key in every mode when it is set", () => {
    expect(planBind({ host: "0.0.0.0", mode: "byot", env: { GITHUBAI_ACCESS_KEY: KEY } }).auth).toBe("access");
    expect(planBind({ demo: true, env: { GITHUBAI_ACCESS_KEY: KEY } }).auth).toBe("access");
    // Loopback local keeps its launch token; the key is accepted besides.
    expect(planBind({ env: { GITHUBAI_ACCESS_KEY: KEY } })).toMatchObject({ auth: "launch", accessKey: true });
  });

  it("refuses a short or spaced access key without echoing it", () => {
    for (const bad of ["short", "has a space in it here"]) {
      let message = "";
      try {
        planBind({ host: "0.0.0.0", env: { GH_TOKEN: TOKEN, GITHUBAI_ACCESS_KEY: bad } });
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toMatch(/at least 16 characters/);
      expect(message).not.toContain(bad);
    }
  });

  it("refuses an unknown mode, a mode that contradicts --demo, and a malformed host", () => {
    expect(() => planBind({ mode: "vscode", env: {} })).toThrow(/local, byot, demo/);
    expect(() => planBind({ mode: "byot", demo: true, env: {} })).toThrow(/disagree/);
    expect(() => planBind({ host: "http://x", env: {} })).toThrow(/--host/);
    expect(() => planBind({ host: "a b", env: {} })).toThrow(BindRefusal);
  });

  it("ignores an empty token variable", () => {
    expect(planBind({ host: "0.0.0.0", env: { GH_TOKEN: "  ", GITHUB_TOKEN: "" } }).mode).toBe("byot");
  });
});

describe("the Host allowlist", () => {
  it("answers the loopback names on any port", () => {
    expect(allowedHosts(planBind({ env: {} }), [])).toEqual(["127.0.0.1:*", "localhost:*", "[::1]:*"]);
  });

  it("adds a specific bound address", () => {
    const hosts = allowedHosts(planBind({ host: "192.168.1.5", mode: "byot", env: {} }), []);
    expect(hosts).toContain("192.168.1.5:*");
  });

  it("adds every external interface on a wildcard bind, never a link-local zone", () => {
    const hosts = allowedHosts(
      planBind({ host: "0.0.0.0", env: {} }),
      [],
      [
        { address: "10.1.2.3", family: "IPv4", internal: false },
        { address: "127.0.0.1", family: "IPv4", internal: true },
        { address: "fe80::1%en0", family: "IPv6", internal: false },
        { address: "2001:db8::5", family: "IPv6", internal: false },
      ],
    );
    expect(hosts).toEqual(expect.arrayContaining(["10.1.2.3:*", "[2001:db8::5]:*"]));
    expect(hosts.join(" ")).not.toContain("fe80");
  });

  it("takes extra names from --allow-host and GITHUBAI_ALLOWED_HOSTS", () => {
    const extras = extraHosts(["githubai.example.com"], { GITHUBAI_ALLOWED_HOSTS: "proxy.internal:8443, other.lan" });
    expect(extras).toEqual([
      "githubai.example.com",
      "githubai.example.com:*",
      "proxy.internal:8443",
      "other.lan",
      "other.lan:*",
    ]);
    expect(() => extraHosts(["bad host/"], {})).toThrow(BindRefusal);
  });

  it("counts only the API host's token variables as the operator's on a network bind", () => {
    const ghes = "https://ghe.corp.example";
    // A github.com token does not make a GHES core local: it never acts there.
    expect(planBind({ host: "0.0.0.0", env: { GH_TOKEN: TOKEN }, apiUrl: ghes }).mode).toBe("byot");
    expect(() => planBind({ host: "0.0.0.0", env: { GH_ENTERPRISE_TOKEN: TOKEN }, apiUrl: ghes })).toThrow(
      /GITHUBAI_ACCESS_KEY/,
    );
    expect(planBind({ host: "0.0.0.0", env: { GH_ENTERPRISE_TOKEN: TOKEN } }).mode).toBe("byot");
  });

  it("is reached on 127.0.0.1 when bound to every interface", () => {
    expect(connectHost(planBind({ host: "0.0.0.0", env: {} }))).toBe("127.0.0.1");
    expect(connectHost(planBind({ host: "::1", env: {} }))).toBe("[::1]");
  });
});

describe("serve's refusals", () => {
  it("exits non-zero with the reason, and the access key and token never reach stdout or stderr", async () => {
    const c = capture({ GH_TOKEN: TOKEN });
    const code = await main(["serve", "--host", "0.0.0.0", "--port", "0"], c.io);
    expect(code).toBe(2);
    expect(c.err.join("")).toMatch(/GITHUBAI_ACCESS_KEY/);
    expect(c.all()).not.toContain(TOKEN);

    const short = "tooshort";
    const d = capture({ GH_TOKEN: TOKEN, GITHUBAI_ACCESS_KEY: short });
    expect(await main(["serve", "--host", "0.0.0.0", "--port", "0"], d.io)).toBe(2);
    expect(d.all()).not.toContain(short);
    expect(d.all()).not.toContain(TOKEN);
  });

  it("refuses a bad port and an unknown flag as usage errors", async () => {
    const c = capture();
    expect(await main(["serve", "--port", "70000"], c.io)).toBe(2);
    expect(c.err.join("")).toMatch(/--port/);
    const d = capture();
    expect(await main(["serve", "--token", TOKEN], d.io)).toBe(2);
    expect(d.all()).not.toContain(TOKEN);
  });

  it("refuses a plain-http --api-url that is not loopback: the token would travel in the clear", async () => {
    const c = capture({ GH_ENTERPRISE_TOKEN: TOKEN });
    expect(await main(["serve", "--port", "0", "--api-url", "http://ghe.corp.example", "--check"], c.io)).toBe(2);
    expect(c.err.join("")).toMatch(/--api-url: .*must be https/);
    expect(c.all()).not.toContain(TOKEN);
  });

  it("redacts a token pasted as an argument", async () => {
    const c = capture();
    expect(await main(["serve", TOKEN], c.io)).toBe(2);
    expect(c.all()).not.toContain(TOKEN);
  });
});
