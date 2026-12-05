// The one route registry. It generates the router's routes (App.tsx), the sidebar's sections (Sidebar.tsx), the
// palette's pages (CommandMenu.tsx), keys v1's section and next/previous order, and the e2e suite's route list
// (e2e/routes.ts, held equal by routes.test.ts). The hub keeps nav.ts and STATIC_ROUTES equal by a test; here one
// list makes the others, which ends that chore. Sections and page names follow the hub console's information
// architecture (its GitHub, PR queue and Operate pages), keyed by number like the terminal dash's tabs.
import { FolderGit2, GitPullRequest, House, type LucideIcon, ScrollText } from "lucide-react";
import type { ReactNode } from "react";
import { Audit } from "../pages/Audit";
import { Home } from "../pages/Home";
import { PrQueue } from "../pages/PrQueue";
import { Repo } from "../pages/Repo";
import { Repos } from "../pages/Repos";

export type SectionId = "home" | "github" | "operate";

export const SECTIONS: readonly { id: SectionId; label: string }[] = [
  { id: "home", label: "Home" },
  { id: "github", label: "GitHub" },
  { id: "operate", label: "Operate" },
];

export interface RouteDef {
  id: string;
  /** The router's path, absolute ("/" is the index). */
  path: string;
  label: string;
  hint: string;
  icon: LucideIcon;
  element: ReactNode;
  /** The sidebar section, or null for a drill-down, which lights up its parent instead. */
  section: SectionId | null;
  /** For a drill-down: the id of the route it belongs to. */
  parent?: string;
  /** Active only on its own path, not below it. */
  exact?: boolean;
  /** The address the e2e suite and the evidence visit for this route (the demo organization's). */
  sample: string;
  /** The file the page is rendered from, for the "Improve this page" issue. */
  source: string;
}

export const ROUTES: readonly RouteDef[] = [
  {
    id: "home",
    path: "/",
    label: "Home",
    hint: "who githubai acts as: the account, the token's source, kind and scopes, the rate limit and the mode",
    icon: House,
    element: <Home />,
    source: "packages/web/src/pages/Home.tsx",
    section: "home",
    exact: true,
    sample: "/",
  },
  {
    id: "repos",
    path: "/repos",
    label: "Repositories",
    hint: "every repository in the workspace, with your permission on each",
    icon: FolderGit2,
    element: <Repos />,
    source: "packages/web/src/pages/Repos.tsx",
    section: "github",
    sample: "/repos",
  },
  {
    id: "repo",
    path: "/repos/:owner/:repo",
    label: "Repository",
    hint: "one repository live: issues, pull requests, runs with their jobs, and workflows",
    icon: FolderGit2,
    element: <Repo />,
    source: "packages/web/src/pages/Repo.tsx",
    section: null,
    parent: "repos",
    sample: "/repos/acme/web",
  },
  {
    id: "prs",
    path: "/prs",
    label: "PR queue",
    hint: "every open pull request in the workspace, who moves it next and what is left before it merges",
    icon: GitPullRequest,
    element: <PrQueue />,
    source: "packages/web/src/pages/PrQueue.tsx",
    section: "github",
    sample: "/prs",
  },
  {
    id: "audit",
    path: "/audit",
    label: "Audit",
    hint: "every write githubai applied: who confirmed it, from where, and how it went",
    icon: ScrollText,
    element: <Audit />,
    source: "packages/web/src/pages/Audit.tsx",
    section: "operate",
    sample: "/audit",
  },
];

export interface NavSection {
  id: SectionId;
  label: string;
  items: RouteDef[];
}

/** The sidebar: each section with its pages, in registry order. */
export const NAV: readonly NavSection[] = SECTIONS.map((s) => ({
  ...s,
  items: ROUTES.filter((r) => r.section === s.id),
})).filter((s) => s.items.length > 0);

/** Every page in the order ] and [ step through. */
export const FLAT: readonly RouteDef[] = NAV.flatMap((s) => s.items);

/** The paths the e2e suite visits: every route once, a drill-down at its sample. */
export const E2E_PATHS: readonly string[] = ROUTES.map((r) => r.sample);

const pattern = (path: string): RegExp =>
  new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\/:[^/]+/g, "/[^/]+")}/?$`);

/** The route a path is, if any. */
export function routeOf(path: string): RouteDef | undefined {
  return ROUTES.find((r) => pattern(r.path).test(path));
}

export function isActive(item: RouteDef, path: string): boolean {
  if (item.exact) return path === item.path || path === `${item.path}/`;
  if (path === item.path || path.startsWith(`${item.path}/`)) return true;
  const here = routeOf(path);
  return Boolean(here?.parent && here.parent === item.id);
}

/** The sidebar item a path lights up (longest match wins), or -1. */
export function activeIndex(path: string): number {
  let best = -1;
  let len = -1;
  FLAT.forEach((it, i) => {
    if (isActive(it, path) && it.path.length > len) {
      best = i;
      len = it.path.length;
    }
  });
  return best;
}
