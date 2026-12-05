// Where the keyboard is, as a person sees it (constitution I13, WCAG 2.4.7 and 2.4.3): every control reached by Tab
// shows a visible outline or ring, in light and dark, and closing a dialog or the phone's menu puts focus back on
// the control that opened it instead of dropping it to <body>. axe checks neither, so this suite measures them.
import { expect, type Page, test } from "@playwright/test";
import { KEY, open, settled } from "./helpers";

/** What the focused element shows: its own outline or box-shadow, or its row's when it is a row's hidden link. */
function focusShown(page: Page): Promise<{ what: string; shown: boolean; style: string }> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return { what: "body", shown: false, style: "" };
    // A row's own link is out of sight (.row-link); the row draws the ring. The palette's field: its wrapper does.
    const host =
      (el.matches("[data-row-link]") ? el.closest("tr") : null) ??
      el.closest<HTMLElement>('[data-slot="command-input-wrapper"]') ??
      el;
    const cs = getComputedStyle(host);
    const outline = cs.outlineStyle !== "none" && Number.parseFloat(cs.outlineWidth) > 0;
    const ring = cs.boxShadow !== "none" && cs.boxShadow !== "";
    const what = `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40)}"`;
    return { what, shown: outline || ring, style: `${cs.outlineStyle} ${cs.outlineWidth} / ${cs.boxShadow}` };
  });
}

/** Tab through the page from the top, `steps` times, and list every stop that shows no focus. */
async function unseenStops(page: Page, steps: number): Promise<string[]> {
  const unseen: string[] = [];
  for (let i = 0; i < steps; i++) {
    await page.keyboard.press("Tab");
    const f = await focusShown(page);
    if (f.what === "body") break;
    if (!f.shown) unseen.push(`${f.what}: ${f.style}`);
  }
  return unseen;
}

for (const scheme of ["light", "dark"] as const) {
  test.describe(`focus is visible, ${scheme}`, () => {
    test.use({ viewport: { width: 1280, height: 900 }, colorScheme: scheme });

    for (const path of ["/", "/prs?workspace=acme", "/repos/acme/web?tab=runs"]) {
      test(`on every control Tab reaches on ${path}`, async ({ page }) => {
        await open(page, path);
        expect(await unseenStops(page, 40)).toEqual([]);
      });
    }

    test("on the confirm dialog's buttons", async ({ page }) => {
      await open(page, "/repos/acme/web?tab=runs");
      await page.locator('[data-rerun="90008"]').focus();
      await page.keyboard.press("Enter");
      const dialog = page.getByRole("alertdialog");
      await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
      await page.keyboard.press("Tab"); // past Cancel, into the dialog's other controls
      await page.keyboard.press("Shift+Tab");
      const cancel = await focusShown(page);
      expect(cancel.shown, cancel.style).toBe(true);
    });
  });
}

test.describe("focus comes back", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("to the run control after the confirm closes with Escape or Cancel", async ({ page }) => {
    await open(page, "/repos/acme/web?tab=runs");
    const rerun = page.locator('[data-rerun="90008"]');
    await rerun.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("alertdialog");
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(rerun).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    await expect(rerun).toBeFocused();
  });

  test("to the pull request after its readiness dialog closes", async ({ page }) => {
    await open(page, "/prs?workspace=acme");
    const row = page.getByRole("button", { name: /^Open acme\/web#46:/ });
    await row.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(row).toBeFocused();
  });

  test("to the pull request's row when its dialog was opened from the address bar", async ({ page }) => {
    // Not open(): the page's heading is behind the modal dialog, out of the accessibility tree, until it closes.
    await page.goto(`/prs?workspace=acme&pr=acme%2Fweb%2346${KEY ? `#key=${encodeURIComponent(KEY)}` : ""}`);
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await settled(page);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("button", { name: /^Open acme\/web#46:/ })).toBeFocused();
  });

  test("not out of a dialog the palette opened, and to the page when that dialog closes", async ({ page }) => {
    await open(page, "/repos");
    await page.locator("body").press("ControlOrMeta+k");
    await page.keyboard.type("improve this page");
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Improve this page" });
    await expect(dialog).toBeVisible();
    await settled(page);
    expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
  });

  test("to the Menu button when Escape closes the phone's menu from inside it", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await open(page, "/");
    const menu = page.getByRole("button", { name: "Menu", exact: true });
    await menu.click();
    await expect(menu).toHaveAttribute("aria-expanded", "true");
    await page.getByRole("navigation", { name: "githubai" }).getByRole("link", { name: /Audit/ }).focus();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await expect(menu).toBeFocused();
  });
});
