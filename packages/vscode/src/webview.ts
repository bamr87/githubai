/**
 * The panel's page (FR40; plan P0 acceptance 9): the web package's webview build (`dist/webview/webview.js` and
 * `webview.css`, fixed names, plus the feedback widget's capture script) under a strict Content-Security-Policy, as
 * pure text so a test reads the policy without an editor.
 *
 * - `default-src 'none'` and `connect-src 'none'`: the page cannot reach any network. Its API client posts
 *   messages to the extension host (bridge.ts), which is what keeps the GitHub token out of it.
 * - `script-src 'nonce-…'`: only the scripts this render names run, with a nonce drawn fresh for each render; a
 *   script the page adds later (the feedback widget) runs only by copying that nonce.
 * - `style-src` is the extension's own files plus `'unsafe-inline'`: the toaster (sonner), Radix's scroll lock and the
 *   feedback widget's shadow root each add a `<style>` element at run time, and none of them can carry a nonce.
 *   It admits no script (`script-src` stays nonce-only) and no network (`connect-src 'none'`, images and fonts
 *   listed), so an injected style can neither run code nor send anything anywhere new.
 * - Images are the extension's, inline `data:` and GitHub's avatar host.
 * - `<base>` points relative URLs at the build's folder, so the bundle's `./fleet-feedback.js` resolves there.
 *
 * Pattern: the bamr87 hub's projects/zer0-cms/src/core/studio/page.ts (`studioPage`).
 */

/** The image origins a page may show besides the extension's files: GitHub's avatars. */
export const IMAGE_ORIGINS: readonly string[] = ["https://avatars.githubusercontent.com"];

export interface PanelPage {
  /** The webview's own source expression (`webview.cspSource`). */
  cspSource: string;
  /** One per render, from a CSPRNG (`newNonce`). */
  nonce: string;
  /** The build folder as the webview may load it (`asWebviewUri(dist/webview)`), ending in `/`. */
  base: string;
  /** Where the app opens (`/prs`, `/repos/acme/web`); `/` when absent or not a plain app path. */
  route?: string | undefined;
  /** Image origins besides the defaults (a GitHub Enterprise Server's own host). */
  imageOrigins?: readonly string[] | undefined;
}

/** 128 random bits, base64: a CSP nonce. */
export function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let text = "";
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text);
}

/** Text safe inside a double-quoted HTML attribute. */
export function attr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** A path the app's router can open, or `/`. */
export function safeRoute(route: string | undefined): string {
  return route && /^\/[A-Za-z0-9/_.~=&?%-]{0,256}$/.test(route) && !route.includes("//") ? route : "/";
}

const ORIGIN_RX = /^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?$/;
const NONCE_RX = /^[A-Za-z0-9+/_-]{16,}={0,2}$/;

/** The panel's Content-Security-Policy. */
export function webviewCsp(cspSource: string, nonce: string, imageOrigins: readonly string[] = []): string {
  if (!NONCE_RX.test(nonce)) throw new Error("webview.ts: a CSP nonce is at least 16 base64 characters");
  const images = [cspSource, "data:", ...IMAGE_ORIGINS, ...imageOrigins.filter((o) => ORIGIN_RX.test(o))];
  return [
    "default-src 'none'",
    "connect-src 'none'",
    `script-src 'nonce-${nonce}'`,
    `style-src ${cspSource} 'unsafe-inline'`,
    `img-src ${[...new Set(images)].join(" ")}`,
    `font-src ${cspSource}`,
    "frame-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    `base-uri ${cspSource}`,
  ].join("; ");
}

/** The panel's HTML. */
export function panelHtml(page: PanelPage): string {
  const csp = webviewCsp(page.cspSource, page.nonce, page.imageOrigins);
  const nonce = attr(page.nonce);
  const base = page.base.endsWith("/") ? page.base : `${page.base}/`;
  return `<!doctype html>
<html lang="en" data-host="vscode">
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="${attr(csp)}" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <base href="${attr(base)}" />
    <title>githubai</title>
    <script nonce="${nonce}" src="fleet-feedback-capture.js"></script>
    <script type="module" nonce="${nonce}" src="webview.js"></script>
    <link rel="stylesheet" href="webview.css" />
  </head>
  <body>
    <div id="root" data-route="${attr(safeRoute(page.route))}"></div>
  </body>
</html>
`;
}
