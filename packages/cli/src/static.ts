/**
 * The web UI's files, served by the core (FR38): the built `packages/web/dist/web`, which build.mjs copies beside
 * the bundle as `web/`. Hashed files under `assets/` are cached for a year; everything else is revalidated; any
 * path that is not a file and has no extension answers `index.html`, so the router's own paths load the app.
 *
 * The handler is added to the app `createApp` returned, after its routes, so the guards and the page CSP apply to
 * every file and an unknown /api path still answers the core's JSON 404. A path that climbs out of the folder, or
 * names a hidden file, is not found.
 */
import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { createApp } from "@bamr87/githubai-core";

type App = ReturnType<typeof createApp>;

export const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

/** Where the web UI is: beside the bundle (`dist/web`), else the web package's build when run from source. */
export function findWebRoot(from: string = dirname(fileURLToPath(import.meta.url))): string | null {
  const candidates = [join(from, "web"), resolve(from, "../../web/dist/web")];
  for (const dir of candidates) {
    if (existsSync(join(dir, "index.html"))) return dir;
  }
  return null;
}

/** The file a URL path names inside `root`, or null when it would leave it or names something hidden. */
export function fileFor(root: string, urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes("\0") || decoded.includes("\\")) return null;
  const segments = decoded.split("/").filter(Boolean);
  if (segments.some((s) => s === "." || s === ".." || s.startsWith("."))) return null;
  const base = resolve(root);
  const file = resolve(base, ...segments);
  return file === base || file.startsWith(base + sep) ? file : null;
}

interface Loaded {
  body: Uint8Array;
  type: string;
}

const NOT_BUILT = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>githubai</title></head><body><main><h1>githubai</h1><p>The web UI is not built. In <code>packages/</code>, run <code>npm run build</code>; the API answers under <code>/api/v1</code> meanwhile.</p></main></body></html>`;

/** Serve `root` (or, with none, a page saying the UI is not built) for every GET outside /api and /health. */
export function mountStatic(app: App, root: string | null): void {
  const cache = new Map<string, Loaded | null>();
  const load = async (file: string): Promise<Loaded | null> => {
    if (cache.has(file)) return cache.get(file) ?? null;
    let loaded: Loaded | null = null;
    try {
      if (statSync(file).isFile()) {
        loaded = {
          body: new Uint8Array(await readFile(file)),
          type: CONTENT_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
        };
      }
    } catch {
      loaded = null;
    }
    // The bundle's files do not change while it runs; a miss is not kept, so a late build still shows.
    if (loaded) cache.set(file, loaded);
    return loaded;
  };

  app.get("*", async (c) => {
    const path = c.req.path;
    if (path.startsWith("/api/") || path === "/api" || path === "/health") return c.notFound();
    if (!root) return c.html(NOT_BUILT, 200, { "cache-control": "no-store" });
    const file = fileFor(root, path);
    if (file === null) return c.notFound();
    const hit = path === "/" ? null : await load(file);
    if (hit) {
      const immutable = path.startsWith("/assets/");
      return c.body(hit.body as Uint8Array<ArrayBuffer>, 200, {
        "content-type": hit.type,
        "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
      });
    }
    // A file that is not there is not found; a route of the app (no extension) is the app.
    if (extname(path) !== "") return c.notFound();
    const index = await load(join(root, "index.html"));
    if (!index) return c.html(NOT_BUILT, 200, { "cache-control": "no-store" });
    return c.body(index.body as Uint8Array<ArrayBuffer>, 200, {
      "content-type": index.type,
      "cache-control": "no-cache",
    });
  });
}
