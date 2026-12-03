// The write path as a person meets it (constitution I2, FR9, FR26, plan acceptance 4): "Re-run failed jobs" on a run
// makes a plan the server previews (the target, its observed status, the server's description, the plan id) and
// nothing is written until the confirm. A run that moved between the preview and the apply is refused with 409 and
// the dialog names the field; a person without push sees the buttons off. Runs against the demo organization
// (packages/github/fixtures/demo: acme/web run 90008 failed, 90009 is in progress; acme/mobile is read-only).
import { expect, type Page, test } from "@playwright/test";
import { apiHeaders, open, seriousFindings, watchErrors } from "./helpers";

test.use({ viewport: { width: 1280, height: 900 } });

const RUNS = "/repos/acme/web?tab=runs";
const FAILED_RUN = "90008";
const RUNNING_RUN = "90009";

async function previewRerun(page: Page) {
  await open(page, RUNS);
  const rerun = page.locator(`[data-rerun="${FAILED_RUN}"]`);
  await expect(rerun).toBeEnabled();
  await rerun.click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

test("at 360 px the preview keeps each observed value on one line and passes axe", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  const errors = watchErrors(page);
  const dialog = await previewRerun(page);
  const value = dialog.locator("[data-plan-items] dd").filter({ hasText: "completed" }).first();
  await expect(value).toBeVisible();
  const box = await value.boundingBox();
  // One line of 13 px mono text, not a column of single letters.
  expect(box?.height ?? 0).toBeLessThan(30);
  expect(await seriousFindings(page)).toEqual([]);
  expect(errors).toEqual([]);
});

test("previews a re-run: the target, its observed status, the server's description and the plan id", async ({
  page,
}) => {
  const errors = watchErrors(page);
  const dialog = await previewRerun(page);
  await expect(dialog.getByRole("heading", { name: /This writes to GitHub/ })).toBeVisible();
  await expect(dialog).toContainText(`acme/web`);
  await expect(dialog).toContainText(FAILED_RUN);
  await expect(dialog.locator("[data-plan-items]")).toContainText("status");
  await expect(dialog.locator("[data-plan-items]")).toContainText("completed");
  const planId = await dialog.getAttribute("data-confirm-plan");
  expect(planId).toBeTruthy();
  await expect(dialog).toContainText(planId ?? "");
  // Nothing is written yet, and the dialog starts on Cancel.
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  expect(await seriousFindings(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(errors).toEqual([]);
});

test("refuses an apply when the run moved, and names what moved (409)", async ({ page }) => {
  const dialog = await previewRerun(page);
  const planId = (await dialog.getAttribute("data-confirm-plan")) ?? "";
  // The run moving between the preview and the apply is staged at the network edge: the demo's recordings do not move.
  await page.route(`**/api/v1/plans/${planId}/apply`, (route) =>
    route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "plan_moved",
          message: "Run 90008 changed since the plan was made.",
          status: 409,
          moved: [
            { key: `acme/web/runs/${FAILED_RUN}`, field: "status", planned: "completed", observed: "in_progress" },
          ],
        },
      }),
    }),
  );
  await dialog.locator("[data-apply]").click();
  const moved = dialog.locator("[data-moved]");
  await expect(moved).toContainText("Something moved since this plan was made");
  await expect(moved.getByRole("table", { name: "What moved" })).toContainText("in_progress");
  await expect(dialog.locator("[data-apply]")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Make a new plan" })).toBeVisible();
  expect(await seriousFindings(page)).toEqual([]);
});

test("applies a confirmed re-run and lists it in the audit log", async ({ page }) => {
  const session = await (await page.request.get("/api/v1/session", { headers: apiHeaders() })).json();
  test.skip(!session?.capabilities?.apply, "this core does not apply plans (demo without write recordings)");
  const dialog = await previewRerun(page);
  const planId = (await dialog.getAttribute("data-confirm-plan")) ?? "";
  await dialog.locator("[data-apply]").click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(/done/).first()).toBeVisible();
  await open(page, "/audit");
  await expect(page.getByRole("region", { name: "Applied operations" })).toContainText(planId);
});

test("plans a cancel for a run in progress", async ({ page }) => {
  await open(page, RUNS);
  await page.locator(`[data-cancel="${RUNNING_RUN}"]`).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByRole("heading", { name: /This writes to GitHub/ })).toBeVisible();
  await expect(dialog.locator("[data-apply]")).toContainText("Cancel on 1 run");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toBeHidden();
});

test("turns the run controls off where the person cannot push", async ({ page }) => {
  await open(page, "/repos/acme/mobile?tab=runs");
  await expect(page.getByText(/Re-run and cancel need push access/)).toBeVisible();
  const rerun = page.locator("[data-rerun]");
  await expect(rerun.first()).toBeDisabled();
});
