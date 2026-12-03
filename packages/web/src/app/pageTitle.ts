// A page names itself once, in its PageHeader, and the shell turns that into the tab title, the route
// announcement and the palette's recent list. The path travels with the name, so a title from the page just left
// never outlives it. Ported as it is from the hub's tools/console/web/src/components/pageTitle.ts.
import { createContext, useContext, useEffect } from "react";
import { useLocation } from "react-router";

export interface PageTitle {
  path: string;
  title: string;
}

export const PageTitleContext = createContext<(t: PageTitle) => void>(() => undefined);

export function usePageTitle(title: string | undefined): void {
  const set = useContext(PageTitleContext);
  const { pathname } = useLocation();
  useEffect(() => {
    if (title) set({ path: pathname, title });
  }, [set, pathname, title]);
}

/** The tab's title: the page, then the product. */
export function documentTitle(page: string | undefined, atHome: boolean): string {
  return page && !atHome ? `${page} · githubai` : "githubai";
}
