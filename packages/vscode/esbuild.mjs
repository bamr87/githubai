// The extension's build (FR40, constitution I14): esbuild bundles src/extension.ts with the engine, the GitHub
// client, the core, Hono and zod into dist/extension.cjs (CommonJS, `vscode` the only external), and copies the web
// UI's webview build (packages/web/dist/webview: webview.js, webview.css and the feedback widget) to dist/webview.
// The build fails when the bundle would require anything but `vscode` and Node's own modules at run time, or when
// the webview build is missing. dist/THIRD_PARTY_NOTICES.txt carries the licence of every package inlined.
//
//   node esbuild.mjs [--production] [--web DIR]
//
// Then `npx @vscode/vsce package --no-dependencies -o githubai.vsix` packs dist/, README.md and LICENSE
// (.vscodeignore leaves the sources out). Pattern: projects/zer0-cms/esbuild.js:49-117 in the bamr87 hub.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const BUILTINS = new Set(builtinModules);
/** What the webview build must contain: the panel loads these by name (src/webview.ts). */
export const WEBVIEW_FILES = ["webview.js", "webview.css", "fleet-feedback-capture.js", "fleet-feedback.js"];

/** What the bundle still requires at run time besides `vscode` and Node's own modules (from the metafile). */
export function runtimeImports(metafile) {
  const found = new Set();
  for (const output of Object.values(metafile.outputs)) {
    for (const imp of output.imports ?? []) {
      if (!imp.external) continue;
      const spec = imp.path;
      if (spec === "vscode" || spec.startsWith("node:") || BUILTINS.has(spec) || BUILTINS.has(spec.split("/")[0])) {
        continue;
      }
      found.add(spec);
    }
  }
  return [...found].sort();
}

/** Every bundled package with its licence, read from the metafile. */
function notices(metafile) {
  const packages = new Map();
  for (const input of Object.keys(metafile.inputs)) {
    const at = input.lastIndexOf("node_modules/");
    if (at < 0) continue;
    const parts = input.slice(at + "node_modules/".length).split("/");
    const name = parts[0].startsWith("@") ? `${parts[0]}/${parts[1]}` : parts[0];
    if (!packages.has(name)) packages.set(name, resolve(HERE, input.slice(0, at), "node_modules", name));
  }
  const out = ["Third-party software bundled in this extension, with its licence.", ""];
  for (const [name, dir] of [...packages].sort(([a], [b]) => a.localeCompare(b))) {
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const license = typeof pkg.license === "string" ? pkg.license : pkg.license?.type;
    if (!license) throw new Error(`${name} declares no licence: it may not be bundled until that is answered`);
    const file = readdirSync(dir).find((f) => /^(licen[cs]e|copying|notice)/i.test(f));
    out.push(`== ${name}@${pkg.version} (${license}) ==`, "");
    out.push(file ? readFileSync(join(dir, file), "utf8").trim() : `Licensed under ${license}.`, "", "");
  }
  out.push(
    "The webview build (dist/webview) is the githubai web UI; its own bundled packages are listed by packages/web.",
  );
  return out.join("\n");
}

export async function build({ production = false, web = join(ROOT, "packages/web/dist/webview") } = {}) {
  const { build: esbuild } = await import("esbuild");
  const missing = WEBVIEW_FILES.filter((f) => !existsSync(join(web, f)));
  if (missing.length) {
    throw new Error(
      `esbuild.mjs: the webview build is missing ${missing.join(", ")} in ${web}. Run \`npm run build -w web\` first, or \`npm run build\` in packages/.`,
    );
  }
  const dist = join(HERE, "dist");
  rmSync(dist, { recursive: true, force: true });
  mkdirSync(dist, { recursive: true });
  const outfile = join(dist, "extension.cjs");
  const result = await esbuild({
    absWorkingDir: HERE,
    entryPoints: [join(HERE, "src/extension.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    external: ["vscode"],
    minify: production,
    sourcemap: production ? false : "linked",
    legalComments: "none",
    metafile: true,
    logLevel: "warning",
  });
  const leftover = runtimeImports(result.metafile);
  if (leftover.length) {
    throw new Error(
      `esbuild.mjs: the extension still requires ${leftover.join(", ")} at run time; it must inline them`,
    );
  }
  cpSync(web, join(dist, "webview"), {
    recursive: true,
    // The panel writes its own page (src/webview.ts); the build's HTML is not shipped.
    filter: (src) => !src.endsWith("webview.html"),
  });
  writeFileSync(join(dist, "THIRD_PARTY_NOTICES.txt"), notices(result.metafile));
  return { outfile, bytes: statSync(outfile).size };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { production: { type: "boolean" }, web: { type: "string" } }, strict: true });
  build({ production: values.production, web: values.web ? resolve(values.web) : undefined }).then(
    (r) => console.log(`built ${r.outfile} (${Math.round(r.bytes / 1024)} KB) with the webview`),
    (error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    },
  );
}
