// Where the keyboard goes back to when an overlay closes (constitution I13). Radix returns focus to a dialog's own
// Trigger, and githubai opens its dialogs from plain buttons, a key or the address bar, so without this focus fell
// to <body> and the next Tab started again at "Skip to content". The opener is remembered when the overlay opens;
// if React has replaced it by then (a list re-rendered), the same control is found again by its id, data-focus-key
// or aria-label; failing that, a fallback the overlay names, and last the page's <main>.

const quote = (s: string): string => `"${s.replace(/["\\]/g, "\\$&")}"`;

/** A selector that finds the same control again after React re-rendered it, or null when it has no stable name. */
export function selectorFor(el: Element): string | null {
  for (const attr of ["id", "data-focus-key", "aria-label"]) {
    const v = el.getAttribute(attr);
    if (v) return `${el.tagName.toLowerCase()}[${attr}=${quote(v)}]`;
  }
  return null;
}

/** `[attr^="prefix"]`, quoted safely: for a fallback that names a control by the start of its label. */
export const startsWith = (attr: string, prefix: string): string => `[${attr}^=${quote(prefix)}]`;

const focusable = (el: HTMLElement | null): el is HTMLElement =>
  Boolean(el?.isConnected && !el.hasAttribute("disabled") && !el.closest("[inert],[hidden],[aria-hidden='true']"));

/**
 * Remember what has focus now; the returned function puts focus back there (or on the fallback, or on <main>)
 * and says whether it found somewhere to go.
 */
export function rememberFocus(fallback?: string | null): () => boolean {
  const active = typeof document === "undefined" ? null : document.activeElement;
  const el = active instanceof HTMLElement && active !== document.body ? active : null;
  const again = el ? selectorFor(el) : null;
  return () => {
    const find = (selector: string | null | undefined) =>
      selector ? document.querySelector<HTMLElement>(selector) : null;
    // Each candidate in turn: one that is hidden by CSS refuses focus, and the next is tried.
    for (const target of [el, find(again), find(fallback), document.getElementById("main")]) {
      if (!focusable(target)) continue;
      target.focus({ preventScroll: true });
      if (document.activeElement === target) return true;
    }
    return false;
  };
}
