// The side-by-side evidence (plan acceptance 11, NFR19): githubai's pages at 1280 px, light and dark, and the
// confirm dialog, into test/evidence/rebuild-p0/ at the repository root. With GITHUBAI_HUB_CONSOLE_URL set (a hub
// Harness Console the person runs), the console's GitHub page, a repository and its PR queue are captured beside
// them; the checklist that compares the two goes in the pull request body.
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { open, settled } from "./helpers";

const OUT = fileURLToPath(new URL("../../../test/evidence/rebuild-p0/", import.meta.url));
const HUB = process.env.GITHUBAI_HUB_CONSOLE_URL ?? "";

test.use({ viewport: { width: 1280, height: 900 } });
test.beforeAll(() => mkdirSync(OUT, { recursive: true }));

const PAGES: [string, string][] = [
  ["home", "/"],
  ["repos", "/repos?workspace=acme"],
  ["repo-acme-web", "/repos/acme/web"],
  ["repo-acme-web-runs", "/repos/acme/web?tab=runs"],
  ["prs", "/prs?workspace=acme"],
  ["prs-all", "/prs?workspace=acme&view=all"],
  ["audit", "/audit"],
];

for (const scheme of ["light", "dark"] as const) {
  test.describe(scheme, () => {
    test.use({ colorScheme: scheme });
    for (const [name, path] of PAGES) {
      test(`githubai ${name}`, async ({ page }) => {
        await open(page, path);
        await page.screenshot({
          path: `${OUT}githubai-${name}-1280-${scheme}.png`,
          fullPage: true,
          animations: "disabled",
        });
      });
    }
  });
}

test("githubai confirm dialog", async ({ page }) => {
  await open(page, "/repos/acme/web?tab=runs");
  await page.locator("[data-rerun]").first().click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await settled(page);
  await page.screenshot({ path: `${OUT}githubai-confirm-plan-1280-light.png`, animations: "disabled" });
});

test("githubai at 360 px", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  for (const [name, path] of [PAGES[0], PAGES[2], PAGES[4]] as [string, string][]) {
    await open(page, path);
    await page.screenshot({ path: `${OUT}githubai-${name}-360-light.png`, fullPage: true, animations: "disabled" });
  }
});

/**
 * A console page's address under GITHUBAI_HUB_CONSOLE_URL: the path is joined below the URL's own path (a console
 * published under a base path keeps it) and the URL's fragment is kept (a launch key the console reads from it).
 */
function hubUrl(path: string): string {
  const base = new URL(HUB);
  const url = new URL(path.replace(/^\//, ""), base.href.replace(/#.*$/, "").replace(/\/?$/, "/"));
  url.hash = base.hash;
  return url.toString();
}

// The repository the console's repo manager opens (GITHUBAI_HUB_CONSOLE_REPO); githubai's own by default.
const HUB_REPO = process.env.GITHUBAI_HUB_CONSOLE_REPO ?? "bamr87/githubai";

test.describe("the hub console, for the side-by-side", () => {
  test.skip(!HUB, "set GITHUBAI_HUB_CONSOLE_URL to capture the console's pages");
  for (const [name, path] of [
    ["github", "/github"],
    ["repo", `/github/${HUB_REPO}`],
    ["prs", "/prs"],
  ] as const) {
    test(`console ${name}`, async ({ page }) => {
      await page.goto(hubUrl(path));
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      // The console reads its snapshot after the shell paints: capture what it shows, not its loading skeleton.
      await page.waitForLoadState("networkidle");
      await page.screenshot({ path: `${OUT}console-${name}-1280-light.png`, fullPage: true, animations: "disabled" });
    });
  }
});
