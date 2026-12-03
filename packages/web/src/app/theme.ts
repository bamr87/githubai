// Light and dark: the reader's choice (githubai.theme: light, dark or system) resolved against the OS preference
// and written to <html data-theme>, which tokens.css and Tailwind's dark variant both read. In the VS Code
// webview the editor decides: the entry follows the body class VS Code sets, and the toggle is not shown.
import { useSyncExternalStore } from "react";
import { PREFS, readPref, writePref } from "../lib/prefs";

export type ThemePref = "light" | "dark" | "system";
export type Theme = "light" | "dark";

const listeners = new Set<() => void>();
let pref: ThemePref = "system";
let host: "browser" | "vscode" = "browser";

const media = (): MediaQueryList | null =>
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-color-scheme: dark)")
    : null;

/** What a preference resolves to on this machine right now. */
export function resolveTheme(p: ThemePref, prefersDark: boolean): Theme {
  if (p === "light" || p === "dark") return p;
  return prefersDark ? "dark" : "light";
}

function vscodeTheme(): Theme {
  const cls = typeof document === "undefined" ? "" : (document.body?.className ?? "");
  return /\bvscode-light\b|\bvscode-high-contrast-light\b/.test(cls) ? "light" : "dark";
}

export function currentTheme(): Theme {
  if (host === "vscode") return vscodeTheme();
  return resolveTheme(pref, Boolean(media()?.matches));
}

function apply(): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.theme = currentTheme();
  for (const fn of listeners) fn();
}

/** Called once by each entry before the first render, so the first paint is already in the right theme. */
export function initTheme(where: "browser" | "vscode" = "browser"): void {
  host = where;
  const saved = readPref<string>(PREFS.theme, "system");
  pref = saved === "light" || saved === "dark" ? saved : "system";
  media()?.addEventListener?.("change", apply);
  if (where === "vscode" && typeof MutationObserver !== "undefined" && typeof document !== "undefined") {
    new MutationObserver(apply).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  }
  apply();
}

export function themePref(): ThemePref {
  return pref;
}

export function setThemePref(next: ThemePref): void {
  pref = next;
  writePref(PREFS.theme, next);
  apply();
}

/** Light becomes dark and dark becomes light; "system" is left by the first toggle. */
export function toggleTheme(): void {
  setThemePref(currentTheme() === "dark" ? "light" : "dark");
}

export function themeHost(): "browser" | "vscode" {
  return host;
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

export function useResolvedTheme(): Theme {
  return useSyncExternalStore(subscribe, currentTheme, () => "light");
}
