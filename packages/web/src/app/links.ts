// Every in-app address, built in one place so a page never spells a path by hand (the hub's lib/links.ts `to`).
// The workspace is not in these: the shell remembers it (app/workspace.tsx), and ?workspace= deep-links one.
const enc = encodeURIComponent;

export type RepoTab = "issues" | "pulls" | "runs" | "workflows";

export const to = {
  home: () => "/",
  repos: () => "/repos",
  repo: (nwo: string, tab?: RepoTab, more: Record<string, string> = {}) => {
    const [owner = "", name = ""] = nwo.split("/");
    const params = new URLSearchParams({ ...(tab && tab !== "issues" ? { tab } : {}), ...more });
    const q = params.toString();
    return `/repos/${enc(owner)}/${enc(name)}${q ? `?${q}` : ""}`;
  },
  prs: (more: Record<string, string> = {}) => {
    const q = new URLSearchParams(more).toString();
    return `/prs${q ? `?${q}` : ""}`;
  },
  audit: () => "/audit",
};
