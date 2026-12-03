/**
 * The panel's page and the extension's shape (plan P0 acceptance 9): a nonce CSP with `connect-src 'none'` and no
 * unsafe source except inline styles, a fresh nonce per render on every script, the webview build loaded by name, no port opened by any
 * source file, and the manifest's commands.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { attr, newNonce, panelHtml, safeRoute, webviewCsp } from "../src/webview";
import { startExtension } from "./harness";

const PKG = fileURLToPath(new URL("..", import.meta.url));
const CSP_SOURCE = "https://mock.vscode-cdn.net";
const BASE = "https://file+.vscode-resource.vscode-cdn.net/ext/dist/webview/";

function cspOf(html: string): string {
  const m = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html);
  return (m?.[1] ?? "").replace(/&#39;|&apos;/g, "'");
}

describe("the panel's Content-Security-Policy", () => {
  it("allows no network, scripts only by nonce, styles and fonts only from the extension", () => {
    const nonce = newNonce();
    const csp = webviewCsp(CSP_SOURCE, nonce);
    const directives = Object.fromEntries(
      csp.split(";").map((d) => {
        const [name, ...values] = d.trim().split(/\s+/);
        return [name, values.join(" ")];
      }),
    );
    expect(directives).toMatchObject({
      "default-src": "'none'",
      "connect-src": "'none'",
      "script-src": `'nonce-${nonce}'`,
      "style-src": `${CSP_SOURCE} 'unsafe-inline'`,
      "font-src": CSP_SOURCE,
      "frame-src": "'none'",
      "object-src": "'none'",
      "form-action": "'none'",
    });
    expect(directives["img-src"]).toBe(`${CSP_SOURCE} data: https://avatars.githubusercontent.com`);
    // Inline styles only (the toaster, Radix's scroll lock and the feedback widget add <style> elements that cannot
    // carry a nonce); nothing else may be unsafe or a wildcard.
    const others = csp
      .split(";")
      .map((d) => d.trim())
      .filter((d) => !d.startsWith("style-src "));
    expect(others.join("; ")).not.toMatch(/unsafe-|\*/);
    expect(directives["style-src"]).not.toMatch(/unsafe-eval|unsafe-hashes|\*/);
  });

  it("refuses a weak nonce and an image origin that is not plain https", () => {
    expect(() => webviewCsp(CSP_SOURCE, "abc")).toThrow(/nonce/);
    const csp = webviewCsp(CSP_SOURCE, newNonce(), [
      "https://ghe.example.com",
      "http://plain",
      "https://x; script-src *",
    ]);
    expect(csp).toContain("https://ghe.example.com");
    expect(csp).not.toContain("http://plain");
    expect(csp).not.toContain("script-src *");
  });

  it("draws a fresh nonce for each render", () => {
    const seen = new Set(Array.from({ length: 50 }, () => newNonce()));
    expect(seen.size).toBe(50);
    for (const n of seen) expect(n).toMatch(/^[A-Za-z0-9+/]{22}==$/);
  });
});

describe("the panel's HTML", () => {
  it("loads the webview build by name, every script with this render's nonce", () => {
    const nonce = newNonce();
    const html = panelHtml({ cspSource: CSP_SOURCE, nonce, base: BASE, route: "/repos/acme/web" });
    expect(cspOf(html)).toBe(webviewCsp(CSP_SOURCE, nonce));
    expect(html).toContain(`<base href="${BASE}" />`);
    const scripts = [...html.matchAll(/<script([^>]*)>/g)].map((m) => m[1] ?? "");
    expect(scripts).toHaveLength(2);
    for (const s of scripts) expect(s).toContain(`nonce="${nonce}"`);
    expect(html).toContain('src="fleet-feedback-capture.js"');
    expect(html).toContain('type="module" nonce="');
    expect(html).toContain('src="webview.js"');
    expect(html).toContain('href="webview.css"');
    expect(html).toContain('data-route="/repos/acme/web"');
    expect(html).toContain('<div id="root"');
  });

  it("opens only a plain app path, escaped", () => {
    expect(safeRoute("/prs?group=decide")).toBe("/prs?group=decide");
    expect(safeRoute('/x"><script>')).toBe("/");
    expect(safeRoute("javascript:alert(1)")).toBe("/");
    expect(safeRoute("//evil.example")).toBe("/");
    expect(safeRoute(undefined)).toBe("/");
    expect(attr('"<&>')).toBe("&quot;&lt;&amp;&gt;");
  });

  it("is what githubai.open renders, from the extension's own dist/webview", async () => {
    const h = await startExtension();
    try {
      const html = h.panel.webview.html;
      expect(cspOf(html)).toMatch(/^default-src 'none'; connect-src 'none'; script-src 'nonce-/);
      expect(html).toMatch(/<base href="https:\/\/file\+\.vscode-resource\.vscode-cdn\.net\/.*\/dist\/webview\/"/);
      expect(h.panel.options).toMatchObject({ enableScripts: true, enableCommandUris: false });
      const roots = h.panel.options.localResourceRoots as { path: string }[];
      expect(roots.map((r) => r.path.replace(/\\/g, "/").split("/").slice(-2).join("/"))).toEqual(["dist/webview"]);
    } finally {
      h.cleanup();
    }
  });
});

describe("the extension's shape", () => {
  it("opens no port: no source file imports a server or a socket", () => {
    const dir = join(PKG, "src");
    for (const file of readdirSync(dir)) {
      const text = readFileSync(join(dir, file), "utf8");
      expect(text, file).not.toMatch(/from "(node:)?(http|https|http2|net|tls|dgram)"|@hono\/node-server|\.listen\(/);
    }
  });

  it("contributes githubai.open, githubai.signIn and githubai.refresh, on VS Code 1.101 or newer", () => {
    const manifest = JSON.parse(readFileSync(join(PKG, "package.json"), "utf8"));
    expect(manifest).toMatchObject({ name: "githubai", publisher: "bamr87", main: "./dist/extension.cjs" });
    expect(manifest.engines.vscode).toBe("^1.101.0");
    expect(manifest.contributes.commands.map((c: { command: string }) => c.command)).toEqual([
      "githubai.open",
      "githubai.signIn",
      "githubai.refresh",
    ]);
    expect(manifest.dependencies ?? {}).toEqual({});
  });
});
