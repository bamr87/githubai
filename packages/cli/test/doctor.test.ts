/**
 * `githubai doctor` and `githubai version` (FR2, FR42): the runtime, mode, token source and kind, scopes, rate
 * limit and data dir, read through the core; never the token.
 */
import { describe, expect, it } from "vitest";
import { doctorCommand, doctorReport, formatDoctor } from "../src/doctor";
import { main } from "../src/main";
import { VERSION } from "../src/version";
import { capture, OTHER, TOKEN } from "./helpers";

describe("doctor", () => {
  it("reports the demo with no token and no network", async () => {
    const c = capture({}, { github: undefined });
    const report = await doctorReport({ demo: true }, c.io);
    expect(report).toMatchObject({ name: "githubai", version: VERSION, mode: "demo" });
    expect(report.session).toMatchObject({ connected: true, login: "octo-demo", token: { source: "demo" } });
  });

  it("names the token's source and kind, the scopes and the rate limit, never the token", async () => {
    const c = capture({ GH_TOKEN: TOKEN });
    const code = await doctorCommand({ data: "state" }, c.io);
    expect(code).toBe(0);
    const out = c.out.join("");
    expect(out).toMatch(/token +from GH_TOKEN \(classic\)/);
    expect(out).toMatch(/login +octo-demo/);
    expect(out).toMatch(/scopes +.*repo/);
    expect(out).toMatch(/rate +\d+ of \d+ left \(core\)/);
    expect(out).toMatch(/data dir +.*state/);
    expect(out).toMatch(/status +ok/);
    expect(out).toMatch(new RegExp(`runtime +node ${process.versions.node.replace(/\./g, "\\.")}`));
    expect(c.text()).not.toContain(TOKEN);
  });

  it("answers JSON with --json, still without the token", async () => {
    const c = capture({ GITHUB_TOKEN: OTHER });
    expect(await main(["doctor", "--json"], c.io)).toBe(0);
    const doc = JSON.parse(c.out.join(""));
    expect(doc.session.token).toEqual({ source: "GITHUB_TOKEN", kind: "fine-grained", scopes: expect.any(Array) });
    expect(c.text()).not.toContain(OTHER);
  });

  it("exits 1 and says how to connect when there is no token", async () => {
    const c = capture({});
    expect(await doctorCommand({}, c.io)).toBe(1);
    const out = c.out.join("");
    expect(out).toMatch(/token +none/);
    expect(out).toMatch(/status +not connected: .*gh auth login/);
    expect(out).toMatch(/data dir +none \(memory only\)/);
  });

  it("formats an unknown rate limit", () => {
    const text = formatDoctor({
      name: "githubai",
      version: "1.2.3",
      runtime: { node: "22.13.0", platform: "linux", arch: "x64" },
      mode: "local",
      session: {
        connected: false,
        mode: "local",
        version: "1.2.3",
        login: null,
        name: null,
        avatar_url: null,
        token: { source: null, kind: null, scopes: [] },
        rate: null,
        github: { api_url: "https://api.github.com", web_url: "https://github.com" },
        data_dir: null,
        capabilities: { apply: false, connect: false, native_confirm: false },
        error: null,
      },
    });
    expect(text).toMatch(/rate +unknown/);
    expect(text).toMatch(/status +not connected$/m);
  });

  it("refuses a malformed --api-url as a usage error", async () => {
    const c = capture({});
    expect(await main(["doctor", "--api-url", "ftp://nope"], c.io)).toBe(2);
    expect(c.err.join("")).toMatch(/--api-url/);
  });
});

describe("version and help", () => {
  it("prints the version", async () => {
    const c = capture();
    expect(await main(["version"], c.io)).toBe(0);
    expect(c.out.join("")).toBe(`githubai ${VERSION}\n`);
    const d = capture();
    expect(await main(["--version"], d.io)).toBe(0);
    const e = capture();
    expect(await main(["version", "--json"], e.io)).toBe(0);
    expect(JSON.parse(e.out.join(""))).toMatchObject({ name: "githubai", version: VERSION });
  });

  it("prints the usage, and refuses an unknown command", async () => {
    const c = capture();
    expect(await main(["--help"], c.io)).toBe(0);
    expect(c.out.join("")).toMatch(/githubai serve/);
    const d = capture();
    expect(await main([], d.io)).toBe(2);
    const e = capture();
    expect(await main(["deploy"], e.io)).toBe(2);
    expect(e.err.join("")).toMatch(/unknown command "deploy"/);
  });
});
