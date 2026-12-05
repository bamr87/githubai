// What this browser remembers about how it uses githubai: the open sidebar sections, the recently visited pages,
// the theme and the workspace. Nothing here is GitHub state and nothing here is a credential, so a private window
// that refuses storage simply starts fresh each load. Every key is namespaced `githubai.` so a page served from a
// shared origin never reads another app's preferences.
// Ported from the hub's tools/console/web/src/lib/prefs.ts; the namespace is new.

/** The prefix every stored key carries. */
export const PREF_NS = "githubai.";

/** The namespaced storage key for a preference name (`nav_open` → `githubai.nav_open`). */
export const prefKey = (name: string): string => (name.startsWith(PREF_NS) ? name : `${PREF_NS}${name}`);

/** The preference names the UI uses, in one place. */
export const PREFS = {
  navOpen: "nav_open",
  recent: "recent",
  theme: "theme",
  workspace: "workspace",
} as const;

export function readPref<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(prefKey(key));
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

export function writePref(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(prefKey(key), JSON.stringify(value));
  } catch {
    /* private window: the preference lives for this page load only */
  }
}

export interface RecentPage {
  path: string;
  label: string;
}

const RECENT_MAX = 6;

export const recentPages = (): RecentPage[] => {
  const list = readPref<RecentPage[]>(PREFS.recent, []);
  return Array.isArray(list) ? list : [];
};

/** The newest visit first; a page visited again moves up rather than repeating. */
export function rememberPage(page: RecentPage): void {
  writePref(PREFS.recent, [page, ...recentPages().filter((r) => r.path !== page.path)].slice(0, RECENT_MAX));
}
