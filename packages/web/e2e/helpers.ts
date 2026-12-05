// What every spec does to a page: open a path the way a person would (with the launch key in the fragment when the
// core asks for one), wait for the page to have read its documents, and check what constitution I13 holds: no
// serious or critical axe finding, no console error, no sideways scroll.
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

export const KEY = process.env.GITHUBAI_E2E_KEY ?? "";
export const WIDTHS = [1280, 360] as const;

/** Headers for a direct API read from a spec (the page itself carries the key from its fragment). */
export const apiHeaders = (): Record<string, string> => (KEY ? { "x-githubai-key": KEY, "x-githubai-via": "web" } : {});

/** Collects console errors and uncaught page errors from the moment it is called. */
export function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  return errors;
}

/** Open a path and wait until it has drawn its page: a level-1 heading, and no skeleton still loading. */
export async function open(page: Page, path: string): Promise<void> {
  await page.goto(KEY ? `${path}#key=${encodeURIComponent(KEY)}` : path);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  await settled(page);
}

/** Wait for running animations (a dialog fading in) to finish, so axe measures the colours a person reads. */
export async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every((a) => a.playState !== "running" || a.effect?.getComputedTiming().iterations === Number.POSITIVE_INFINITY),
  );
}

/** The axe findings a gate fails on: serious or critical, WCAG 2.1 A and AA. */
export async function seriousFindings(page: Page): Promise<string[]> {
  await settled(page);
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  return result.violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => `${v.id} (${v.impact}): ${v.help} at ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

/** How far the page scrolls sideways; 0 when it fits. */
export function sidewaysOverflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}
