// Every route at 1280 and 360 px, light and dark: zero serious or critical axe findings, no console error, no
// sideways scroll (constitution I13, plan acceptance 10). The route list is the registry's (routes.ts, held equal to
// src/app/routes.tsx by routes.test.ts). The keyboard: a skip link first, the number keys and ⌘K (keyboard.spec.ts
// measures the focus ring and where focus returns). And what a page says when it cannot know: the palette's
// repositories, a queue that could not be read, and what "Improve this page" sends.
import { expect, test } from "@playwright/test";
import { open, seriousFindings, sidewaysOverflow, WIDTHS, watchErrors } from "./helpers";
import { E2E_ROUTES } from "./routes";

for (const width of WIDTHS) {
  for (const scheme of ["light", "dark"] as const) {
    test.describe(`${width} px, ${scheme}`, () => {
      test.use({ viewport: { width, height: 900 }, colorScheme: scheme });

      for (const path of E2E_ROUTES) {
        test(`${path} passes axe, logs no error and does not scroll sideways`, async ({ page }) => {
          const errors = watchErrors(page);
          await open(page, path);
          expect(await seriousFindings(page)).toEqual([]);
          expect(await sidewaysOverflow(page)).toBeLessThanOrEqual(0);
          expect(errors).toEqual([]);
        });
      }
    });
  }
}

test.describe("the keyboard", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("reaches the skip link first and lands in the page", async ({ page }) => {
    await open(page, "/");
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to content" });
    await expect(skip).toBeFocused();
    await expect(skip).toBeVisible();
  });

  test("moves between sections with keys v1 and opens the palette with ⌘K", async ({ page }) => {
    await open(page, "/");
    await page.locator("body").press("2");
    await expect(page.getByRole("heading", { level: 1, name: "Repositories" })).toBeVisible();
    await page.locator("body").press("]");
    await expect(page.getByRole("heading", { level: 1, name: "PR queue" })).toBeVisible();
    await page.locator("body").press("ControlOrMeta+k");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await expect(palette).toBeVisible();
    await page.keyboard.type("audit");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { level: 1, name: "Audit" })).toBeVisible();
    await page.locator("body").press("?");
    await expect(page.getByRole("dialog", { name: "Keys" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Keys" })).toBeHidden();
  });

  test("walks a table with j and k and opens a row with Enter", async ({ page }) => {
    await open(page, "/repos");
    await expect(page.locator("[data-dt-row]").first()).toBeVisible();
    await page.locator("body").press("j");
    await expect(page.locator('[data-dt-row="1"]')).toHaveAttribute("data-selected", "true");
    await page.locator("body").press("k");
    await expect(page.locator('[data-dt-row="0"]')).toHaveAttribute("data-selected", "true");
    await page.locator("body").press("Enter");
    await expect(page).toHaveURL(/\/repos\/[^/]+\/[^/?]+/);
  });
});

test.describe("the pages say what they can and cannot know", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("no roadmap phase, requirement id or hub term reaches what a person reads", async ({ page }) => {
    for (const path of ["/prs?workspace=acme", "/prs?workspace=acme&view=all"]) {
      await open(page, path);
      // textContent: what the page holds, the folded and screen-reader-only text included.
      const text = (await page.locator("body").textContent()) ?? "";
      expect(text).not.toMatch(/\bP\d\b|\bN?FR\d+|standing approval|review gate|false red|keys v1|\bloop\b|fan-out/i);
    }
  });

  test("the palette finds a repository before the Repositories page was opened", async ({ page }) => {
    await open(page, "/?workspace=acme");
    await page.locator("body").press("ControlOrMeta+k");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await page.keyboard.type("web");
    await expect(palette.getByRole("option", { name: /acme\/web/ })).toBeVisible();
  });

  test("a PR queue that could not be read shows the error and a retry, not an empty queue", async ({ page }) => {
    await open(page, "/prs?workspace=zzz");
    await expect(page.getByText("The queue could not be read")).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
    await expect(page.getByText("No open pull request in this workspace.")).toHaveCount(0);
    expect(await seriousFindings(page)).toEqual([]);
  });

  test("'Improve this page' warns about private repositories and files the route pattern only", async ({ page }) => {
    await open(page, "/repos/acme/mobile?tab=runs&workspace=acme");
    await page.getByRole("button", { name: "Improve this page" }).click();
    const dialog = page.getByRole("dialog", { name: "Improve this page" });
    await expect(dialog.getByText("This workspace has private repositories")).toBeVisible();
    expect(await seriousFindings(page)).toEqual([]);
    await dialog.getByLabel("What should change?").fill("the runs table needs a filter");
    // GitHub is never reached: the address the issue form would open is all this test reads.
    await page
      .context()
      .route("https://github.com/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "" }));
    const popup = page.waitForEvent("popup");
    await dialog.getByRole("button", { name: "Open a public issue on GitHub" }).click();
    const tab = await popup;
    await tab.waitForURL(/^https:\/\/github\.com\//);
    const url = new URL(tab.url());
    expect(`${url.origin}${url.pathname}`).toBe("https://github.com/bamr87/githubai/issues/new");
    const sent = [...url.searchParams.values()].join("\n");
    expect(sent).toContain("/repos/:owner/:repo");
    expect(sent).toContain("the runs table needs a filter");
    expect(sent).not.toMatch(/acme|mobile|tab=runs|127\.0\.0\.1|localhost/);
  });
});
