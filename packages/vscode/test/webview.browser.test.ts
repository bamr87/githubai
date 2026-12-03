/**
 * The panel in a real browser (plan P0 acceptance 9, until P1's Extension Development Host): the extension activated
 * against the `vscode` mock with its in-process core on the demo recordings, and the web UI's webview build loaded
 * in Chromium from the HTML the extension wrote, under that HTML's own Content-Security-Policy. The page talks to the
 * extension only through a stand-in for `acquireVsCodeApi()` that hands each message to the panel, as VS Code does.
 *
 * It checks what the unit tests cannot: the pages render over the bridge under the real CSP with no console error or
 * warning, no message the page posts carries a credential, an apply waits on the native modal (a dismissed modal
 * writes nothing and the page says so), and a confirmed apply writes once.
 *
 * Needs the built extension (`npm run build -w vscode`, which copies packages/web/dist/webview) and Playwright's
 * Chromium (`npx playwright install chromium`). `npm run e2e -w vscode` runs it; `npm test` does not.
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, type Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Harness, SESSION_TOKEN, startExtension } from "./harness";
import { mock } from "./vscode.mock";

const DIST = fileURLToPath(new URL("../dist/webview/", import.meta.url));
const EVIDENCE = fileURLToPath(new URL("../../../test/evidence/rebuild-p0/", import.meta.url));
/** Where the page is served from in the browser; stands in for the webview's `cspSource` origin. */
const ORIGIN = "https://webview.githubai.test";
const MOCK_SOURCE = "https://mock.vscode-cdn.net";
const TYPES: Record<string, string> = { ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };

interface Panel {
  page: Page;
  h: Harness;
  /** Console errors and warnings, and uncaught errors. */
  problems: string[];
  /** Every message the page posted to the extension. */
  sent: unknown[];
  close(): Promise<void>;
}

let browser: Browser;

beforeAll(async () => {
  if (!existsSync(join(DIST, "webview.js"))) {
    throw new Error("packages/vscode/dist/webview is missing: run `npm run build -w web && npm run build -w vscode`");
  }
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

/** Open the panel at a route and load the page the extension wrote, with its CSP, in a browser tab. */
async function openPanel(route: string): Promise<Panel> {
  const h = await startExtension({ route });
  const html = h.panel.webview.html
    .replaceAll(MOCK_SOURCE, ORIGIN)
    .replace(/<base href="[^"]+"/, `<base href="${ORIGIN}/"`);
  expect(html).toContain("connect-src 'none'");
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  const problems: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") problems.push(`${m.type()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  await page.route(`${ORIGIN}/**`, async (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path === "/") return r.fulfill({ body: html, contentType: "text/html" });
    const file = join(DIST, path);
    if (!file.startsWith(DIST) || !existsSync(file)) return r.fulfill({ status: 404, body: "" });
    return r.fulfill({ body: readFileSync(file), contentType: TYPES[extname(path)] ?? "application/octet-stream" });
  });
  // Anything else the page reaches for is refused here as well as by its CSP.
  await page.route(/^(?!https:\/\/webview\.githubai\.test\/)/, (r) => r.abort());
  const sent: unknown[] = [];
  await page.exposeFunction("__githubaiToHost", (m: unknown) => {
    sent.push(m);
    h.panel.send(m);
  });
  // VS Code delivers the extension's postMessage to the page as a window message event.
  let delivered = 0;
  const pump = setInterval(() => {
    while (delivered < h.panel.posted.length) {
      const m = h.panel.posted[delivered++];
      void page.evaluate((msg) => window.postMessage(msg, "*"), m).catch(() => undefined);
    }
  }, 5);
  await page.addInitScript(() => {
    let state: unknown;
    const w = window as unknown as Record<string, unknown>;
    w.acquireVsCodeApi = () => ({
      postMessage: (m: unknown) => (w.__githubaiToHost as (m: unknown) => void)(m),
      getState: () => state,
      setState: (s: unknown) => {
        state = s;
      },
    });
  });
  await page.goto(`${ORIGIN}/`);
  return {
    page,
    h,
    problems,
    sent,
    close: async () => {
      clearInterval(pump);
      await page.close();
      h.cleanup();
    },
  };
}

describe("the panel in a browser, under its own CSP", () => {
  it("renders the Repos, Repo and PR queue pages over the bridge with no console error", {
    timeout: 60_000,
  }, async () => {
    const p = await openPanel("/repos?workspace=acme");
    try {
      const { page } = p;
      await page.getByRole("heading", { level: 1, name: "Repositories" }).waitFor();
      await page.locator("[data-dt-row]").filter({ hasText: "acme/web" }).first().click();
      await page.getByRole("heading", { level: 1, name: "acme/web" }).waitFor();
      await page.getByRole("tab", { name: /runs/i }).click();
      await page
        .getByRole("button", { name: /re-?run failed/i })
        .first()
        .waitFor();
      await page
        .getByRole("link", { name: /PR queue/ })
        .first()
        .click();
      await page.getByRole("heading", { level: 1, name: "PR queue" }).waitFor();
      await page.getByRole("button", { name: /Read GitHub now/ }).waitFor();
      expect(p.problems).toEqual([]);
      expect(p.sent.length).toBeGreaterThan(3);
      const text = JSON.stringify(p.sent);
      expect(text).not.toContain(SESSION_TOKEN);
      expect(text).not.toMatch(/authorization|x-githubai-key|cookie/i);
    } finally {
      await p.close();
    }
  });

  it("waits on the native modal: a dismissed one writes nothing, a confirmed one writes once", {
    timeout: 60_000,
  }, async () => {
    const p = await openPanel("/repos/acme/web?tab=runs");
    try {
      const { page, h } = p;
      await page.getByRole("heading", { level: 1, name: "acme/web" }).waitFor();
      await page.locator("[data-rerun]").first().click();
      const dialog = page.getByRole("alertdialog");
      await dialog.waitFor();
      await expect.poll(() => dialog.textContent()).toContain("VS Code asks you to confirm");
      const apply = dialog.locator("[data-apply]");

      mock.modalAnswer = undefined;
      await apply.click();
      await expect.poll(() => dialog.textContent()).toContain("You did not confirm in VS Code");
      expect(mock.warnings).toHaveLength(1);
      expect(mock.warnings[0]?.options).toMatchObject({ modal: true });
      expect(h.writes()).toEqual([]);

      mkdirSync(EVIDENCE, { recursive: true });
      await page.screenshot({
        path: join(EVIDENCE, "githubai-vscode-webview-confirm-1100.png"),
        animations: "disabled",
      });

      mock.modalAnswer = "Apply";
      await apply.click();
      await expect.poll(() => h.writes().length).toBe(1);
      expect(h.writes()[0]).toMatchObject({
        method: "POST",
        path: "/repos/acme/web/actions/runs/90008/rerun-failed-jobs",
      });
      expect(mock.warnings).toHaveLength(2);
      // The page sends confirm: true; the bridge strips it and only the modal's yes restores it.
      const applies = p.sent.filter((m) => String((m as { path?: unknown }).path).endsWith("/apply"));
      expect(applies).toHaveLength(2);
      expect(p.problems).toEqual([]);
    } finally {
      await p.close();
    }
  });
});
