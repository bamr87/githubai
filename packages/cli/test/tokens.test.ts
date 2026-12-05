/**
 * The operator's token in local mode (FR1, constitution I4, I12): GH_TOKEN, then GITHUB_TOKEN, then `gh auth
 * token`, the last through execFile with no shell, a time limit, stdin closed and the token variables stripped from
 * its environment; the token never in an argument list or a log line.
 */
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  envToken,
  GH_TIMEOUT_MS,
  ghArgs,
  ghEnv,
  ghHostname,
  ghToken,
  hostTokens,
  type RunGh,
  runGh,
  STRIPPED_ENV,
} from "../src/tokens";

const ENV_TOKEN = "ghp_test_EnvToken0123456789abcdefABCD";
const ALT_TOKEN = "github_pat_test_AltToken0123456789abcdef";
const GH_STORED = "gho_test_GhStoredLogin0123456789abcdef";

/** A fake `gh` runner that records each call. */
function fakeGh(answer: { code: number | null; stdout: string } | Error = { code: 0, stdout: `${GH_STORED}\n` }) {
  const calls: { args: readonly string[]; env: Record<string, string>; timeoutMs: number }[] = [];
  const run: RunGh = async (args, opts) => {
    calls.push({ args, env: opts.env, timeoutMs: opts.timeoutMs });
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { run, calls };
}

describe("the order of sources", () => {
  it("takes GH_TOKEN, then GITHUB_TOKEN", () => {
    expect(envToken({ GH_TOKEN: ENV_TOKEN, GITHUB_TOKEN: ALT_TOKEN })).toEqual({
      source: "GH_TOKEN",
      token: ENV_TOKEN,
    });
    expect(envToken({ GITHUB_TOKEN: ALT_TOKEN })).toEqual({ source: "GITHUB_TOKEN", token: ALT_TOKEN });
    expect(envToken({ GH_TOKEN: "  ", GITHUB_TOKEN: ` ${ALT_TOKEN} ` })).toEqual({
      source: "GITHUB_TOKEN",
      token: ALT_TOKEN,
    });
    expect(envToken({})).toBeNull();
  });

  it("sends GH_TOKEN and GITHUB_TOKEN to github.com only: an enterprise host takes its own variables, then gh", async () => {
    const ghes = "ghe.corp.example";
    const both = { GH_TOKEN: ENV_TOKEN, GITHUB_TOKEN: ENV_TOKEN };
    expect(envToken(both, ghes)).toBeNull();
    expect(envToken({ ...both, GH_ENTERPRISE_TOKEN: ALT_TOKEN }, ghes)).toEqual({
      source: "GH_ENTERPRISE_TOKEN",
      token: ALT_TOKEN,
    });
    expect(envToken({ GITHUB_ENTERPRISE_TOKEN: ALT_TOKEN }, ghes)?.source).toBe("GITHUB_ENTERPRISE_TOKEN");
    // An enterprise token is not github.com's either.
    expect(envToken({ GH_ENTERPRISE_TOKEN: ALT_TOKEN }, "github.com")).toBeNull();

    // The provider for a GHES --api-url never hands out the github.com token: it asks gh for that host.
    const gh = fakeGh();
    const tokens = hostTokens({ env: both, webUrl: `https://${ghes}`, run: gh.run });
    expect(await tokens.provider()).toBe(GH_STORED);
    expect(tokens.source()).toBe("gh");
    expect(gh.calls[0]?.args).toEqual(["auth", "token", "--hostname", ghes]);
    expect(Object.keys(gh.calls[0]?.env ?? {})).not.toContain("GH_TOKEN");
    const enterprise = hostTokens({ env: { ...both, GH_ENTERPRISE_TOKEN: ALT_TOKEN }, webUrl: `https://${ghes}` });
    expect([await enterprise.provider(), enterprise.source()]).toEqual([ALT_TOKEN, "GH_ENTERPRISE_TOKEN"]);
  });

  it("does not run gh when the environment has a token", async () => {
    const gh = fakeGh();
    const tokens = hostTokens({ env: { GH_TOKEN: ENV_TOKEN }, run: gh.run });
    expect(await tokens.provider()).toBe(ENV_TOKEN);
    expect(tokens.source()).toBe("GH_TOKEN");
    expect(gh.calls).toHaveLength(0);
  });

  it("falls back to gh's own login", async () => {
    const gh = fakeGh();
    const tokens = hostTokens({ env: { PATH: "/usr/bin" }, run: gh.run });
    expect(await tokens.provider()).toBe(GH_STORED);
    expect(tokens.source()).toBe("gh");
  });

  it("answers no token when gh is missing, signed out, slow or odd", async () => {
    for (const answer of [
      new Error("spawn gh ENOENT"),
      { code: 1, stdout: "" },
      { code: null, stdout: "" },
      { code: 0, stdout: "not a token at all\nsecond line" },
      { code: 0, stdout: "" },
    ]) {
      const tokens = hostTokens({ env: {}, run: fakeGh(answer).run });
      expect(await tokens.provider()).toBeNull();
      expect(tokens.source()).toBeNull();
    }
  });
});

describe("running gh", () => {
  it("passes no token in its arguments and strips the token variables from its environment", async () => {
    const gh = fakeGh();
    await ghToken({
      env: {
        PATH: "/usr/bin",
        HOME: "/home/x",
        GH_TOKEN: ENV_TOKEN,
        GITHUB_TOKEN: ALT_TOKEN,
        GH_ENTERPRISE_TOKEN: "x",
      },
      run: gh.run,
    });
    const call = gh.calls[0];
    expect(call?.args).toEqual(["auth", "token", "--hostname", "github.com"]);
    expect(call?.timeoutMs).toBe(GH_TIMEOUT_MS);
    for (const name of STRIPPED_ENV) expect(call?.env).not.toHaveProperty(name);
    expect(call?.env).toMatchObject({ PATH: "/usr/bin", HOME: "/home/x" });
    expect(JSON.stringify(call)).not.toContain(ENV_TOKEN);
    expect(JSON.stringify(call)).not.toContain(ALT_TOKEN);
  });

  it("strips the variables whatever their case (Windows)", () => {
    expect(ghEnv({ gh_token: ENV_TOKEN, Path: "C:\\bin" })).toEqual({ Path: "C:\\bin" });
  });

  it("asks gh for the GitHub Enterprise Server host when one is set", async () => {
    expect(ghHostname(undefined)).toBe("github.com");
    expect(ghHostname("https://ghe.example.com")).toBe("ghe.example.com");
    expect(ghHostname("not a url")).toBe("github.com");
    expect(ghArgs("ghe.example.com")).toEqual(["auth", "token", "--hostname", "ghe.example.com"]);
    const gh = fakeGh();
    await hostTokens({ env: {}, webUrl: "https://ghe.example.com", run: gh.run }).provider();
    expect(gh.calls[0]?.args.at(-1)).toBe("ghe.example.com");
  });

  it("keeps gh's answer for a minute, then reads it again", async () => {
    const gh = fakeGh();
    let now = 1_000_000;
    const tokens = hostTokens({ env: {}, run: gh.run, now: () => now });
    await Promise.all([tokens.provider(), tokens.provider(), tokens.provider()]);
    expect(gh.calls).toHaveLength(1);
    now += 59_000;
    await tokens.provider();
    expect(gh.calls).toHaveLength(1);
    now += 2_000;
    await tokens.provider();
    expect(gh.calls).toHaveLength(2);
    tokens.invalidate();
    await tokens.provider();
    expect(gh.calls).toHaveLength(3);
  });

  it("reads the environment live", async () => {
    const env: Record<string, string | undefined> = {};
    const tokens = hostTokens({ env, run: fakeGh({ code: 1, stdout: "" }).run });
    expect(await tokens.provider()).toBeNull();
    env.GITHUB_TOKEN = ALT_TOKEN;
    expect(await tokens.provider()).toBe(ALT_TOKEN);
    expect(tokens.source()).toBe("GITHUB_TOKEN");
  });
});

// The real runner against a stand-in `gh` on PATH: a node script that records what it was given.
describe.skipIf(process.platform === "win32")("the real execFile runner", () => {
  let dir = "";
  let report = "";
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "githubai-gh-"));
    report = join(dir, "report.json");
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function install(script: string): Record<string, string> {
    const gh = join(dir, "gh");
    writeFileSync(gh, `#!${process.execPath}\n${script}`);
    chmodSync(gh, 0o755);
    return {
      PATH: `${dir}${delimiter}${process.env.PATH ?? ""}`,
      GH_TOKEN: ENV_TOKEN,
      GITHUB_TOKEN: ALT_TOKEN,
      GITHUBAI_TEST_REPORT: report,
    };
  }

  it("runs gh without a shell, with stdin closed and no token variables, and reads its token", async () => {
    const env = install(`
const fs = require("node:fs");
let stdin = "";
try { stdin = fs.readFileSync(0, "utf8"); } catch (e) { stdin = "error:" + e.code; }
fs.writeFileSync(process.env.GITHUBAI_TEST_REPORT, JSON.stringify({
  args: process.argv.slice(2),
  ghToken: "GH_TOKEN" in process.env,
  githubToken: "GITHUB_TOKEN" in process.env,
  stdin,
}));
process.stdout.write(${JSON.stringify(`${GH_STORED}\n`)});
`);
    const token = await ghToken({ env, hostname: "github.com" });
    expect(token).toBe(GH_STORED);
    const seen = JSON.parse(readFileSync(report, "utf8"));
    expect(seen).toEqual({
      args: ["auth", "token", "--hostname", "github.com"],
      ghToken: false,
      githubToken: false,
      stdin: "",
    });
  });

  it("gives up on a gh that hangs", async () => {
    const env = install("setTimeout(() => {}, 60000);\n");
    const t0 = Date.now();
    expect(await runGh(["auth", "token"], { env, timeoutMs: 300 })).toMatchObject({ code: null });
    expect(Date.now() - t0).toBeLessThan(5_000);
  });

  it("answers null when gh is not installed", async () => {
    expect(await ghToken({ env: { PATH: join(dir, "nowhere") } })).toBeNull();
  });
});
