// The `githubai` npm package, built (ADR 0007 decision 9, constitution I14): esbuild bundles src/bin.ts with the
// engine, the GitHub client, the core, Hono and zod into one file, dist/githubai.mjs, and copies the built web UI
// (packages/web/dist/web) beside it as dist/web. dist/package.json is the published manifest: name `githubai`, the
// bin, Node >=22.13 and `dependencies: {}`, so `npx githubai@<version>` resolves nothing transitive. The build fails
// when that manifest would declare a dependency, when the bundle would import a package at run time, or when the
// web UI has not been built. dist/THIRD_PARTY_NOTICES.txt carries the licence of every package the bundle inlines.
//
//   node build.mjs [--out DIR] [--web DIR]
//
// Pattern: projects/zer0-cms/esbuild.js:49-117 in the bamr87 hub (the bare-import gate, the notices, defines).
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");

const BUILTINS = new Set(builtinModules);

/** The published manifest, from the workspace manifest: only the fields a user's npm reads. */
export function publishedManifest(source) {
  return {
    name: "githubai",
    version: source.version,
    description:
      "GitHub and AI across the SDLC: the githubai core and web UI for any repository or organization, on any OS. Every write is a plan you preview and confirm.",
    license: source.license,
    type: "module",
    bin: { githubai: "githubai.mjs" },
    files: ["githubai.mjs", "web/", "README.md", "LICENSE", "THIRD_PARTY_NOTICES.txt"],
    engines: { node: source.engines?.node ?? ">=22.13" },
    repository: { type: "git", url: "git+https://github.com/bamr87/githubai.git", directory: "packages/cli" },
    homepage: "https://github.com/bamr87/githubai#readme",
    bugs: { url: "https://github.com/bamr87/githubai/issues" },
    keywords: ["github", "pull-requests", "actions", "cli", "ai"],
    dependencies: {},
  };
}

/** Why a manifest may not be published, or null: it must declare no dependency of any kind (I14). */
export function manifestProblem(manifest) {
  for (const field of [
    "dependencies",
    "optionalDependencies",
    "peerDependencies",
    "bundleDependencies",
    "bundledDependencies",
  ]) {
    const value = manifest[field];
    if (value === undefined) continue;
    const names = Array.isArray(value) ? value : Object.keys(value ?? {});
    if (names.length) return `the published manifest declares ${field}: ${names.join(", ")}`;
  }
  if (manifest.name !== "githubai") return `the published manifest is named ${manifest.name}, not githubai`;
  if (manifest.bin?.githubai !== "githubai.mjs") return "the published manifest has no githubai bin";
  return null;
}

/** What an esbuild output still imports at run time that is not a Node built-in (from the metafile, not the text). */
export function runtimeImports(metafile) {
  const found = new Set();
  for (const output of Object.values(metafile.outputs)) {
    for (const imp of output.imports ?? []) {
      if (!imp.external) continue;
      const spec = imp.path;
      if (spec.startsWith("node:") || BUILTINS.has(spec) || BUILTINS.has(spec.split("/")[0])) continue;
      found.add(spec);
    }
  }
  return [...found].sort();
}

/** Every bundled package with its licence, from the metafile: dist/THIRD_PARTY_NOTICES.txt. */
export function notices(metafile, workingDir) {
  const packages = new Map();
  for (const input of Object.keys(metafile.inputs)) {
    const at = input.lastIndexOf("node_modules/");
    if (at < 0) continue;
    const parts = input.slice(at + "node_modules/".length).split("/");
    const name = parts[0].startsWith("@") ? `${parts[0]}/${parts[1]}` : parts[0];
    if (!packages.has(name)) packages.set(name, resolve(workingDir, input.slice(0, at), "node_modules", name));
  }
  const out = ["Third-party software bundled in this package, with its licence.", ""];
  for (const [name, dir] of [...packages].sort(([a], [b]) => a.localeCompare(b))) {
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const license = typeof pkg.license === "string" ? pkg.license : pkg.license?.type;
    if (!license) throw new Error(`${name} declares no licence: it may not be bundled until that is answered`);
    const file = readdirSync(dir).find((f) => /^(licen[cs]e|copying|notice)/i.test(f));
    out.push(`== ${name}@${pkg.version} (${license}) ==`, "");
    out.push(file ? readFileSync(join(dir, file), "utf8").trim() : `Licensed under ${license}.`, "", "");
  }
  return out.join("\n");
}

/** Build into `out`; the web UI from `web`. Answers what it wrote. */
export async function build({ out = join(HERE, "dist"), web = join(ROOT, "packages/web/dist/web") } = {}) {
  const { build: esbuild } = await import("esbuild");
  const source = JSON.parse(readFileSync(join(HERE, "package.json"), "utf8"));
  const manifest = publishedManifest(source);
  const problem = manifestProblem(manifest);
  if (problem) throw new Error(`build.mjs: ${problem}. The CLI ships bundled (constitution I14).`);
  if (!existsSync(join(web, "index.html"))) {
    throw new Error(
      `build.mjs: the web UI is not built (${join(web, "index.html")} is missing). Run \`npm run build -w web\` first, or \`npm run build\` in packages/.`,
    );
  }

  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const outfile = join(out, "githubai.mjs");
  const result = await esbuild({
    absWorkingDir: HERE,
    entryPoints: [join(HERE, "src/bin.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22.13",
    // Everything is inlined; only Node's own modules stay imports.
    packages: "bundle",
    external: [],
    minify: false,
    sourcemap: false,
    legalComments: "none",
    metafile: true,
    logLevel: "warning",
    define: { __GITHUBAI_VERSION__: JSON.stringify(source.version) },
    banner: {
      // A bundled CommonJS module may still call require() for a built-in; ESM has none, so give it Node's own.
      js: "#!/usr/bin/env node\nimport { createRequire as __githubaiRequire } from 'node:module';\nconst require = __githubaiRequire(import.meta.url);",
    },
  });

  const leftover = runtimeImports(result.metafile);
  if (leftover.length) {
    throw new Error(`build.mjs: the bundle still imports ${leftover.join(", ")} at run time; it must inline them`);
  }

  cpSync(web, join(out, "web"), { recursive: true });
  writeFileSync(join(out, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  const readme = join(HERE, "README.md");
  if (existsSync(readme)) cpSync(readme, join(out, "README.md"));
  const license = join(ROOT, "LICENSE");
  if (existsSync(license)) cpSync(license, join(out, "LICENSE"));
  writeFileSync(join(out, "THIRD_PARTY_NOTICES.txt"), notices(result.metafile, HERE));
  return { out, outfile, bytes: statSync(outfile).size, manifest };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { out: { type: "string" }, web: { type: "string" } }, strict: true });
  build({ out: values.out ? resolve(values.out) : undefined, web: values.web ? resolve(values.web) : undefined }).then(
    (r) =>
      console.log(
        `built ${r.outfile} (${Math.round(r.bytes / 1024)} KB) with the web UI, githubai ${r.manifest.version}`,
      ),
    (error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    },
  );
}
