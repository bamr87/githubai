// Where the keyboard goes when an overlay closes (lib/focus.ts), and what makes it visible there: the opener; the
// same control found again after a re-render; the overlay's fallback; then <main>. And every Button's focus ring is
// a solid outline (Tailwind v4's outline-none and outline-hidden set the style to none, which a focus-visible
// width alone inherits).
import { afterEach, describe, expect, it } from "vitest";
import { buttonVariants } from "../components/ui/button";
import { rememberFocus, selectorFor, startsWith } from "./focus";

afterEach(() => {
  document.body.innerHTML = "";
});

const button = (label: string, attrs: Record<string, string> = {}) => {
  const b = document.createElement("button");
  b.textContent = label;
  for (const [k, v] of Object.entries(attrs)) b.setAttribute(k, v);
  document.body.appendChild(b);
  return b;
};

describe("rememberFocus", () => {
  it("returns to the control that had focus", () => {
    const opener = button("Re-run failed", { "aria-label": "Re-run failed: run 411 (CI)" });
    opener.focus();
    const back = rememberFocus();
    button("Cancel").focus();
    expect(back()).toBe(true);
    expect(document.activeElement).toBe(opener);
  });

  it("finds the same control again when React replaced it", () => {
    const opener = button("Re-run failed", { "aria-label": 'Re-run failed: run 411 ("CI")' });
    opener.focus();
    const back = rememberFocus();
    opener.remove();
    const again = button("Re-run failed", { "aria-label": 'Re-run failed: run 411 ("CI")' });
    expect(back()).toBe(true);
    expect(document.activeElement).toBe(again);
  });

  it("uses the fallback when nothing had focus, then <main>", () => {
    const row = button("feat: a thing", { "aria-label": "Open acme/web#12: feat: a thing" });
    expect(rememberFocus(startsWith("aria-label", "Open acme/web#12:"))()).toBe(true);
    expect(document.activeElement).toBe(row);
    row.remove();
    const main = document.createElement("main");
    main.id = "main";
    main.tabIndex = -1;
    document.body.appendChild(main);
    expect(rememberFocus(startsWith("aria-label", "Open acme/web#12:"))()).toBe(true);
    expect(document.activeElement).toBe(main);
  });

  it("skips a control that is disabled or hidden", () => {
    const opener = button("Apply");
    opener.focus();
    const back = rememberFocus();
    opener.setAttribute("disabled", "");
    expect(back()).toBe(false);
  });

  it("names a control by its id, its focus key or its label, quoted", () => {
    expect(selectorFor(button("x", { id: "a" }))).toBe('button[id="a"]');
    expect(selectorFor(button("x", { "data-focus-key": "k" }))).toBe('button[data-focus-key="k"]');
    expect(selectorFor(button("x", { "aria-label": 'say "hi"' }))).toBe('button[aria-label="say \\"hi\\""]');
    expect(selectorFor(button("x"))).toBeNull();
  });
});

describe("a Button's keyboard focus", () => {
  it("is a solid accent outline in every variant", () => {
    for (const variant of ["default", "destructive", "outline", "secondary", "ghost", "link"] as const) {
      const classes = buttonVariants({ variant }).split(/\s+/);
      expect(classes).toContain("focus-visible:outline-solid");
      expect(classes).toContain("focus-visible:outline-2");
      expect(classes).toContain("focus-visible:outline-accent");
      expect(classes).not.toContain("outline-none");
    }
  });
});
