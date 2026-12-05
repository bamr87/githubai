/**
 * The published `githubai` package (constitution I14, plan P0 acceptance 1 and 8): one bundled file that imports
 * nothing but Node's own modules, a manifest that declares no dependency, the web UI beside it, and a `--check`
 * smoke of the built file in demo mode.
 */
import { execFile } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build, manifestProblem, notices, publishedManifest, runtimeImports } from "../build.mjs";
import { fakeWebRoot, tempDir } from "./helpers";

const CLI = fileURLToPath(new URL("..", import.meta.url));
const source = JSON.parse(readFileSync(join(CLI, "package.json"), "utf8"));

function run(file: string, args: string[], env: Record<string, string> = {}) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    execFile(
      process.execPath,
      [file, ...args],
      { env: { PATH: process.env.PATH ?? "", ...env }, timeout: 30_000 },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === "number" ? error.code : null) : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });
}

describe("the manifest gate", () => {
  it("publishes githubai with its bin, Node >=22.13 and no dependencies", () => {
    const m = publishedManifest(source);
    expect(m).toMatchObject({
      name: "githubai",
      version: source.version,
      bin: { githubai: "githubai.mjs" },
      engines: { node: ">=22.13" },
      dependencies: {},
    });
    expect(m).not.toHaveProperty("devDependencies");
    expect(manifestProblem(m)).toBeNull();
  });

  it("refuses a manifest that declares a dependency of any kind", () => {
    const m = publishedManifest(source);
    expect(manifestProblem({ ...m, dependencies: { hono: "^4" } })).toMatch(/dependencies: hono/);
    expect(manifestProblem({ ...m, optionalDependencies: { fsevents: "*" } })).toMatch(/optionalDependencies/);
    expect(manifestProblem({ ...m, peerDependencies: { react: "*" } })).toMatch(/peerDependencies/);
    expect(manifestProblem({ ...m, bundleDependencies: ["zod"] })).toMatch(/bundleDependencies/);
    expect(manifestProblem({ ...m, name: "@bamr87/githubai-cli" })).toMatch(/not githubai/);
  });

  it("finds a package the bundle would still import at run time, not Node's own modules", () => {
    const outputs = {
      "dist/githubai.mjs": {
        imports: [
          { path: "node:fs", external: true },
          { path: "crypto", external: true },
          { path: "fs/promises", external: true },
          { path: "hono", external: true },
          { path: "src/core.ts", external: false },
        ],
      },
    };
    expect(runtimeImports({ outputs })).toEqual(["hono"]);
  });

  it("lists every bundled package with its licence", () => {
    const text = notices({ inputs: { "../node_modules/zod/index.js": {}, "src/main.ts": {} } }, CLI);
    expect(text).toMatch(/== zod@\S+ \(MIT\) ==/);
    expect(text).not.toMatch(/src\/main/);
  });
});

describe("the built bundle", () => {
  let out = "";
  let web = "";
  let built: Awaited<ReturnType<typeof build>>;
  beforeAll(async () => {
    out = tempDir("githubai-dist-");
    web = fakeWebRoot();
    built = await build({ out, web });
  }, 120_000);
  afterAll(() => {
    rmSync(out, { recursive: true, force: true });
    rmSync(web, { recursive: true, force: true });
  });

  it("writes the bundle, the manifest, the UI and the notices", () => {
    const manifest = JSON.parse(readFileSync(join(out, "package.json"), "utf8"));
    expect(manifest.dependencies).toEqual({});
    expect(manifestProblem(manifest)).toBeNull();
    expect(built.manifest.version).toBe(source.version);
    const bundle = readFileSync(join(out, "githubai.mjs"), "utf8");
    expect(bundle.startsWith("#!/usr/bin/env node\n")).toBe(true);
    expect(existsSync(join(out, "web", "index.html"))).toBe(true);
    expect(existsSync(join(out, "web", "assets", "app-abc123.js"))).toBe(true);
    expect(readFileSync(join(out, "THIRD_PARTY_NOTICES.txt"), "utf8")).toMatch(/== hono@/);
    // No fleet literal reached the shipped file from this package's own code.
    expect(bundle).not.toMatch(/FLEET_TOKEN|needs-amr|fleet\.yml/);
  });

  it("runs `version` with the version compiled in", async () => {
    const r = await run(join(out, "githubai.mjs"), ["version"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe(`githubai ${source.version}\n`);
  });

  it("passes `serve --demo --port 0 --check` from the built file", async () => {
    const t0 = Date.now();
    const r = await run(join(out, "githubai.mjs"), ["serve", "--demo", "--port", "0", "--check"]);
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^ok {3}GET \/health 200/m);
    expect(r.stdout).toMatch(/^ok {3}GET \/api\/v1\/repos\?workspace=acme 200/m);
    expect(r.stdout).toMatch(/^ok {3}GET \/ 200/m);
    expect(Date.now() - t0).toBeLessThan(20_000);
  });

  it("refuses to build without the web UI", async () => {
    const empty = tempDir("githubai-noweb-");
    try {
      await expect(build({ out: join(empty, "dist"), web: join(empty, "missing") })).rejects.toThrow(
        /web UI is not built/,
      );
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

// After `npm run build`, the package the release publishes.
describe.skipIf(!existsSync(join(CLI, "dist", "package.json")))("packages/cli/dist", () => {
  it("declares no dependency", () => {
    const manifest = JSON.parse(readFileSync(join(CLI, "dist", "package.json"), "utf8"));
    expect(manifestProblem(manifest)).toBeNull();
    expect(manifest.dependencies).toEqual({});
  });
});
