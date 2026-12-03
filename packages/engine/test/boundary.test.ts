/**
 * The boundaries (constitution I8, I9 and the 800-line rule): packages/engine/src imports no `node:` module, calls no
 * `fetch` and holds no fleet literal, and no source module in any package is over 800 lines.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";

const PACKAGES = new URL("../../", import.meta.url);
const MAX_LINES = 800;

function files(dir: URL, exts = /\.(ts|tsx|mts|cts|js|mjs)$/): URL[] {
  let out: URL[] = [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (name === "node_modules" || name === "dist" || name.startsWith(".")) continue;
    const url = new URL(name, dir);
    if (statSync(url).isDirectory()) out = out.concat(files(new URL(`${name}/`, dir), exts));
    else if (exts.test(name)) out.push(url);
  }
  return out;
}

const rel = (url: URL) => url.pathname.slice(PACKAGES.pathname.length);
const ENGINE = files(new URL("engine/src/", PACKAGES));

/** The source with comments removed, so prose that names `fetch` or `node:` does not count. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

describe("the engine boundary (I8)", () => {
  it("has source files to check", () => {
    expect(ENGINE.length).toBeGreaterThan(10);
  });

  it("imports no node: module and no Node built-in by its bare name", () => {
    const builtin =
      /(?:from\s*|import\s*\(\s*|require\s*\(\s*)["'](?:node:|fs|path|os|crypto|child_process|http|https|net|url|util|buffer|stream|process)["'/]/;
    const offenders = ENGINE.filter((f) => builtin.test(code(readFileSync(f, "utf8")))).map(rel);
    expect(offenders).toEqual([]);
  });

  it("calls no fetch and touches no host global that does I/O", () => {
    const io = /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|localStorage|sessionStorage|indexedDB|process\.env)\b/;
    const offenders = ENGINE.filter((f) => io.test(code(readFileSync(f, "utf8")))).map(rel);
    expect(offenders).toEqual([]);
  });

  it("holds no fleet literal (I9)", () => {
    const fleet = /bamr87\/bamr87|needs-amr|fleet\.yml|FLEET_TOKEN|\bAmr\b/;
    const offenders = ENGINE.filter((f) => fleet.test(readFileSync(f, "utf8"))).map(rel);
    expect(offenders).toEqual([]);
  });

  it("declares only pure runtime dependencies", () => {
    const pkg = JSON.parse(readFileSync(new URL("engine/package.json", PACKAGES), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    expect(Object.keys(pkg.dependencies ?? {}).sort()).toEqual(["yaml", "zod"]);
  });
});

describe("module size", () => {
  it(`keeps every source module in packages/*/src at or under ${MAX_LINES} lines`, () => {
    const all = readdirSync(PACKAGES)
      .filter((name) => !name.startsWith(".") && name !== "node_modules")
      .flatMap((name) => files(new URL(`${name}/src/`, PACKAGES)));
    expect(all.length).toBeGreaterThan(0);
    const over = all
      .map((f) => [rel(f), readFileSync(f, "utf8").split("\n").length] as const)
      .filter(([, lines]) => lines > MAX_LINES)
      .map(([path, lines]) => `${path}: ${lines} lines`);
    expect(over).toEqual([]);
  });
});
